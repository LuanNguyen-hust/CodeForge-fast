#include "execution_engine.hpp"

#include <algorithm>
#include <chrono>
#include <fstream>
#include <map>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <vector>

#include "ast_differ.hpp"
#include "challenge_manifest.hpp"
#include "cgroup_supervisor.hpp"
#include "patch_parser.hpp"
#include "workspace_transaction.hpp"

namespace codeforge {
namespace {

constexpr size_t kMaxSanitizedDiffOutputBytes = 64 * 1024;

std::vector<std::string> merge_unique(const std::vector<std::string>& a,
                                      const std::vector<std::string>& b,
                                      const std::vector<std::string>& c,
                                      const std::vector<std::string>& d) {
    std::set<std::string> seen;
    std::vector<std::string> out;
    auto add_all = [&](const std::vector<std::string>& src) {
        for (const auto& item : src) {
            if (!item.empty() && seen.insert(item).second) {
                out.push_back(item);
            }
        }
    };
    add_all(a);
    add_all(b);
    add_all(c);
    add_all(d);
    return out;
}

std::vector<std::string> scope_build_command_for_mode(std::vector<std::string> cmd,
                                                      ExecutionMode mode) {
    if (mode != ExecutionMode::PUBLIC_RUN || cmd.size() < 3) {
        return cmd;
    }
    const std::filesystem::path exe(cmd[0]);
    if (exe.filename() == "cmake" && cmd[1] == "--build") {
        bool has_target = false;
        for (const auto& arg : cmd) {
            if (arg == "--target" || arg == "-t" || arg.starts_with("--target=")) {
                has_target = true;
                break;
            }
        }
        if (!has_target) {
            cmd.push_back("--target");
            cmd.push_back("public_tests");
        }
    }
    return cmd;
}

std::optional<std::string> read_file_contents(const std::filesystem::path& path) {
    std::error_code ec;
    if (!std::filesystem::exists(path, ec) || !std::filesystem::is_regular_file(path, ec)) {
        return std::nullopt;
    }
    std::ifstream ifs(path, std::ios::binary);
    if (!ifs.is_open()) {
        return std::nullopt;
    }
    return std::string((std::istreambuf_iterator<char>(ifs)), std::istreambuf_iterator<char>());
}

bool is_descendant_path(const std::filesystem::path& child,
                        const std::filesystem::path& parent) {
    std::filesystem::path rel = child.lexically_relative(parent);
    if (rel.empty() || rel == ".") {
        return false;
    }
    auto first = *rel.begin();
    return first != "..";
}

std::string format_security_violation(PatchSecurityStatus status) {
    switch (status) {
        case PatchSecurityStatus::PATH_TRAVERSAL_DETECTED:
            return "PATH_TRAVERSAL_DETECTED";
        case PatchSecurityStatus::BANNED_PATH_MODIFIED:
            return "BANNED_PATH_MODIFIED";
        case PatchSecurityStatus::SYMLINK_CREATION_BLOCKED:
            return "SYMLINK_CREATION_BLOCKED";
        case PatchSecurityStatus::MALFORMED_DIFF_HEADER:
            return "MALFORMED_DIFF_HEADER";
        case PatchSecurityStatus::SAFE:
            return "SAFE";
    }
    return "SECURITY_VIOLATION";
}

void append_capped(std::string& dst,
                   std::string_view src,
                   size_t max_bytes,
                   bool& truncated) {
    if (src.empty()) {
        return;
    }
    if (dst.size() >= max_bytes) {
        truncated = true;
        return;
    }
    size_t avail = max_bytes - dst.size();
    if (src.size() > avail) {
        truncated = true;
        dst.append(src.data(), avail);
    } else {
        dst.append(src.data(), src.size());
    }
}

ExecutionStatus classify_status(int exit_code,
                                bool timed_out,
                                bool oom_killed,
                                int failed_count,
                                bool is_python_pytest,
                                bool require_parsed_tests,
                                bool pub_parsed,
                                int pub_passed,
                                bool hidden_ran,
                                bool hid_parsed,
                                int hid_passed,
                                std::string_view combined_raw_output) {
    if (oom_killed) {
        return ExecutionStatus::MEMORY_LIMIT_EXCEEDED;
    }
    if (timed_out) {
        return ExecutionStatus::TIME_LIMIT_EXCEEDED;
    }
    if (exit_code < 0 || exit_code == 127) {
        return ExecutionStatus::SERVER_FAILURE;
    }
    if (exit_code > 128) {
        return ExecutionStatus::RUNTIME_ERROR;
    }
    if (exit_code == 0) {
        if (require_parsed_tests) {
            if (!pub_parsed || pub_passed <= 0 || failed_count > 0) {
                return ExecutionStatus::FAILED;
            }
            if (hidden_ran && (!hid_parsed || hid_passed <= 0)) {
                return ExecutionStatus::FAILED;
            }
        }
        return ExecutionStatus::PASSED;
    }
    if (is_python_pytest && exit_code == 2 &&
        (failed_count == 0 ||
         combined_raw_output.find("SyntaxError") != std::string_view::npos ||
         combined_raw_output.find("IndentationError") != std::string_view::npos)) {
        return ExecutionStatus::COMPILE_ERROR;
    }
    return ExecutionStatus::FAILED;
}

}  // namespace

ExecutionEngine::ExecutionEngine(WorkerConfig config,
                                 TestOutputParserRegistry parsers,
                                 const LanguageRegistry* languages)
    : config_(std::move(config)),
      parsers_(std::move(parsers)),
      languages_(languages != nullptr ? languages : &LanguageRegistry::defaults()) {}

ExecutionResponse ExecutionEngine::execute(const ExecutionRequest& request) {
    ExecutionResponse resp;

    if (!is_safe_identifier(request.challenge_id) || !is_safe_identifier(request.session_id)) {
        resp.status = ExecutionStatus::SERVER_FAILURE;
        resp.stderr_data = "Invalid challengeId or sessionId";
        return resp;
    }

    std::error_code ec;
    const std::filesystem::path ws_canon =
        std::filesystem::weakly_canonical(config_.workspaces_root, ec);
    if (ec || !std::filesystem::exists(ws_canon, ec)) {
        resp.status = ExecutionStatus::SERVER_FAILURE;
        resp.stderr_data = "Workspaces root does not exist: " + config_.workspaces_root.string();
        return resp;
    }

    const std::filesystem::path repo_root = config_.workspaces_root / request.challenge_id;
    const std::filesystem::path repo_canon = std::filesystem::weakly_canonical(repo_root, ec);
    if (ec || !std::filesystem::exists(repo_canon, ec) ||
        !std::filesystem::is_directory(repo_canon, ec) ||
        !is_descendant_path(repo_canon, ws_canon)) {
        resp.status = ExecutionStatus::SERVER_FAILURE;
        resp.stderr_data = "Challenge workspace not found: " + request.challenge_id;
        return resp;
    }

    std::string manifest_err;
    auto manifest = ChallengeManifest::load_from_file(repo_canon / "manifest.json", manifest_err);
    if (!manifest.has_value()) {
        resp.status = ExecutionStatus::SERVER_FAILURE;
        resp.stderr_data = "Failed to load challenge manifest: " + manifest_err;
        return resp;
    }

    if (request.execution_mode == ExecutionMode::HIDDEN_SUBMIT && manifest->hidden_command.empty()) {
        resp.status = ExecutionStatus::SERVER_FAILURE;
        resp.stderr_data = "Challenge manifest has no hidden test command";
        return resp;
    }

    static const std::vector<std::string> kMandatorySecurityBannedPaths = {
        ".git/",
        ".venv/",
        "manifest.json",
        "conftest.py",
        "pytest.ini",
        "setup.cfg",
    };
    const std::vector<std::string> merged_banned_paths = merge_unique(
        kMandatorySecurityBannedPaths, config_.global_banned_paths, manifest->banned_paths, request.banned_paths);
    const std::vector<std::string> merged_banned_symbols =
        merge_unique({}, config_.global_banned_symbols, manifest->banned_symbols, request.banned_symbols);

    ResourceLimits requested_limits = config_.default_limits;
    if (manifest->timeout_ms.has_value()) {
        requested_limits.timeout_ms = std::chrono::milliseconds(*manifest->timeout_ms);
    }
    if (manifest->max_memory_bytes.has_value()) {
        requested_limits.max_memory_bytes = *manifest->max_memory_bytes;
    }
    if (manifest->max_pids.has_value()) {
        requested_limits.max_pids = *manifest->max_pids;
    }
    if (request.timeout_ms.has_value()) {
        requested_limits.timeout_ms = std::chrono::milliseconds(*request.timeout_ms);
    }
    for (const auto& kv : manifest->env) {
        requested_limits.env_overrides.push_back(kv);
    }
    const ResourceLimits limits = config_.clamp_limits(requested_limits);

    // Pre-patch security gate (fail before touching disk).
    const PatchAnalysis pre_analysis =
        analyze_unified_patch(request.git_patch, merged_banned_paths);
    if (pre_analysis.status != PatchSecurityStatus::SAFE) {
        AstDiffSummary ast;
        std::string violation = format_security_violation(pre_analysis.status);
        ast.banned_violations.push_back(violation);
        resp.status = ExecutionStatus::AST_VIOLATION;
        resp.exit_code = 1;
        resp.stderr_data = "Patch rejected by security policy: " + violation;
        resp.ast_summary = std::move(ast);
        return resp;
    }

    // Snapshot pre-patch sources for touched files of supported languages.
    std::map<std::string, std::pair<Language, std::string>> pre_sources;
    for (const auto& rel_path : pre_analysis.touched_files) {
        Language lang = languages_->detect_by_extension(rel_path);
        if (lang == Language::Unknown) {
            continue;
        }
        auto content = read_file_contents(repo_canon / rel_path);
        pre_sources.emplace(rel_path, std::make_pair(lang, content.value_or("")));
    }

    // Enter RAII WorkspaceTransaction (guarantees git reset --hard + git clean -fd on exit).
    WorkspaceTransaction tx(repo_canon, request.git_patch, merged_banned_paths);
    if (tx.get_security_status() != PatchSecurityStatus::SAFE) {
        AstDiffSummary ast;
        std::string violation = format_security_violation(tx.get_security_status());
        ast.banned_violations.push_back(violation);
        resp.status = ExecutionStatus::AST_VIOLATION;
        resp.exit_code = 1;
        resp.stderr_data = "Patch rejected by WorkspaceTransaction: " + violation;
        resp.ast_summary = std::move(ast);
        return resp;
    }
    if (!tx.is_applied()) {
        resp.status = ExecutionStatus::FAILED;
        resp.exit_code = 1;
        resp.stderr_data = "Patch failed to apply cleanly to workspace";
        return resp;
    }

    // Gate 2: Deterministic AST structural audit across modified files.
    AstDiffSummary agg_ast;
    std::set<std::string> mod_funcs;
    std::set<std::string> mod_classes;
    std::set<std::string> banned_hits;
    std::string sanitized_diff_acc;
    bool sanitized_truncated = false;

    AstDiffer differ(Language::Unknown, languages_);
    for (const auto& [rel_path, lang_and_old] : pre_sources) {
        if (differ.get_language() != lang_and_old.first) {
            differ.set_language(lang_and_old.first);
        }
        std::string new_src = read_file_contents(repo_canon / rel_path).value_or("");
        AstDiffSummary file_ast =
            differ.diff_sources(lang_and_old.second, new_src, merged_banned_symbols);

        mod_funcs.insert(file_ast.modified_functions.begin(), file_ast.modified_functions.end());
        mod_classes.insert(file_ast.modified_classes.begin(), file_ast.modified_classes.end());
        banned_hits.insert(file_ast.banned_violations.begin(), file_ast.banned_violations.end());
        agg_ast.complexity_delta += file_ast.complexity_delta;
        agg_ast.loc_delta += file_ast.loc_delta;

        if (!file_ast.sanitized_diff.empty() && !sanitized_truncated) {
            std::string header = "--- a/" + rel_path + "\n+++ b/" + rel_path + "\n";
            if (sanitized_diff_acc.size() + header.size() + file_ast.sanitized_diff.size() <=
                kMaxSanitizedDiffOutputBytes) {
                sanitized_diff_acc.append(header);
                sanitized_diff_acc.append(file_ast.sanitized_diff);
            } else {
                const size_t avail = kMaxSanitizedDiffOutputBytes > sanitized_diff_acc.size()
                                         ? (kMaxSanitizedDiffOutputBytes - sanitized_diff_acc.size())
                                         : 0;
                std::string chunk = header + file_ast.sanitized_diff;
                if (avail > 0) {
                    sanitized_diff_acc.append(chunk, 0, std::min(avail, chunk.size()));
                }
                sanitized_diff_acc.append("\n... [sanitizedDiff truncated]\n");
                sanitized_truncated = true;
            }
        }
    }

    agg_ast.modified_functions.assign(mod_funcs.begin(), mod_funcs.end());
    agg_ast.modified_classes.assign(mod_classes.begin(), mod_classes.end());
    agg_ast.banned_violations.assign(banned_hits.begin(), banned_hits.end());
    agg_ast.sanitized_diff = std::move(sanitized_diff_acc);

    if (!agg_ast.banned_violations.empty()) {
        resp.status = ExecutionStatus::AST_VIOLATION;
        resp.exit_code = 1;
        resp.stderr_data = "Banned symbol usage detected by AST audit";
        resp.ast_summary = std::move(agg_ast);
        return resp;
    }

    // Gate 1: Isolated cgroups v2 execution (optional build commands -> public -> hidden).
    const uint64_t seq = ++run_counter_;
    const std::string cgroup_leaf_base = request.session_id + "_" + std::to_string(seq);
    const auto overall_start = std::chrono::steady_clock::now();

    auto parse_counts = [&](const ExecutionResult& res) -> TestCounts {
        TestCounts counts = parsers_.parse(manifest->test_runner, res.stdout_data);
        if (!counts.parsed && !res.stderr_data.empty()) {
            counts = parsers_.parse(manifest->test_runner, res.stderr_data);
        }
        return counts;
    };

    uint64_t max_peak_bytes = 0;
    uint64_t total_cpu_us = 0;
    bool output_truncated = false;
    bool stderr_truncated = false;
    std::string combined_stdout;
    std::string combined_stderr;
    std::string combined_raw_output;

    // Optional build stage (compiled challenges): any non-zero exit aborts with COMPILE_ERROR
    // without running public or hidden test commands.
    for (size_t idx = 0; idx < manifest->build_commands.size(); ++idx) {
        auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now() - overall_start);
        if (elapsed >= limits.timeout_ms) {
            resp.status = ExecutionStatus::TIME_LIMIT_EXCEEDED;
            resp.exit_code = 137;
            resp.stdout_data = std::move(combined_stdout);
            resp.stderr_data = std::move(combined_stderr);
            resp.output_truncated = output_truncated || stderr_truncated;
            resp.peak_memory_kb = max_peak_bytes / 1024ULL;
            resp.cpu_time_us = total_cpu_us;
            resp.ast_summary = std::move(agg_ast);
            (void)tx.rollback();
            return resp;
        }

        ResourceLimits build_limits = limits;
        build_limits.timeout_ms = limits.timeout_ms - elapsed;
        const std::vector<std::string> scoped_build_cmd =
            scope_build_command_for_mode(manifest->build_commands[idx], request.execution_mode);
        ExecutionResult build_res;
        {
            CgroupSupervisor build_sup(
                cgroup_leaf_base + "_bld_" + std::to_string(idx), build_limits, config_.cgroup_root);
            build_res = build_sup.execute(scoped_build_cmd, repo_canon);
        }

        max_peak_bytes = std::max(max_peak_bytes, build_res.peak_memory_bytes);
        total_cpu_us += build_res.user_cpu_us + build_res.system_cpu_us;
        output_truncated = output_truncated || build_res.output_truncated;
        append_capped(combined_stdout, build_res.stdout_data, limits.max_output_bytes, output_truncated);
        if (!build_res.stderr_data.empty()) {
            if (!combined_stderr.empty()) {
                append_capped(combined_stderr, "\n", limits.max_output_bytes, stderr_truncated);
            }
            append_capped(combined_stderr, build_res.stderr_data, limits.max_output_bytes, stderr_truncated);
        }

        if (build_res.oom_killed || build_res.timed_out || build_res.exit_code != 0) {
            if (build_res.oom_killed) {
                resp.status = ExecutionStatus::MEMORY_LIMIT_EXCEEDED;
            } else if (build_res.timed_out) {
                resp.status = ExecutionStatus::TIME_LIMIT_EXCEEDED;
            } else if (build_res.exit_code < 0 || build_res.exit_code == 127) {
                resp.status = ExecutionStatus::SERVER_FAILURE;
            } else {
                resp.status = ExecutionStatus::COMPILE_ERROR;
            }
            resp.exit_code = build_res.exit_code;
            resp.stdout_data = std::move(combined_stdout);
            resp.stderr_data = std::move(combined_stderr);
            resp.output_truncated = output_truncated || stderr_truncated;
            resp.peak_memory_kb = max_peak_bytes / 1024ULL;
            resp.cpu_time_us = total_cpu_us;
            resp.ast_summary = std::move(agg_ast);
            if (!tx.rollback()) {
                resp.status = ExecutionStatus::SERVER_FAILURE;
            }
            return resp;
        }
    }

    auto elapsed_before_pub = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - overall_start);
    if (elapsed_before_pub >= limits.timeout_ms) {
        resp.status = ExecutionStatus::TIME_LIMIT_EXCEEDED;
        resp.exit_code = 137;
        resp.stdout_data = std::move(combined_stdout);
        resp.stderr_data = std::move(combined_stderr);
        resp.output_truncated = output_truncated || stderr_truncated;
        resp.peak_memory_kb = max_peak_bytes / 1024ULL;
        resp.cpu_time_us = total_cpu_us;
        resp.ast_summary = std::move(agg_ast);
        if (!tx.rollback()) {
            resp.status = ExecutionStatus::SERVER_FAILURE;
        }
        return resp;
    }

    ResourceLimits pub_limits = limits;
    pub_limits.timeout_ms = limits.timeout_ms - elapsed_before_pub;
    ExecutionResult pub_res;
    {
        CgroupSupervisor pub_sup(cgroup_leaf_base + "_pub", pub_limits, config_.cgroup_root);
        pub_res = pub_sup.execute(manifest->public_command, repo_canon);
    }

    const TestCounts pub_counts = parse_counts(pub_res);
    int public_passed = pub_counts.passed;
    int public_failed = pub_counts.failed;
    int hidden_passed = 0;
    int hidden_failed = 0;
    bool hidden_ran = false;
    TestCounts hid_counts;
    max_peak_bytes = std::max(max_peak_bytes, pub_res.peak_memory_bytes);
    total_cpu_us += pub_res.user_cpu_us + pub_res.system_cpu_us;
    bool any_oom = pub_res.oom_killed;
    bool any_timeout = pub_res.timed_out;
    output_truncated = output_truncated || pub_res.output_truncated;
    int final_exit_code = pub_res.exit_code;

    combined_raw_output.append(pub_res.stdout_data);
    append_capped(combined_stdout, pub_res.stdout_data, limits.max_output_bytes, output_truncated);
    if (!pub_res.stderr_data.empty()) {
        if (!combined_stderr.empty()) {
            append_capped(combined_stderr, "\n", limits.max_output_bytes, stderr_truncated);
        }
        append_capped(combined_stderr, pub_res.stderr_data, limits.max_output_bytes, stderr_truncated);
    }

    if (request.execution_mode == ExecutionMode::HIDDEN_SUBMIT &&
        !pub_res.timed_out &&
        !pub_res.oom_killed &&
        pub_res.exit_code >= 0 &&
        pub_res.exit_code != 127) {
        auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
            std::chrono::steady_clock::now() - overall_start);
        if (elapsed >= limits.timeout_ms) {
            any_timeout = true;
            final_exit_code = 137;
        } else {
            hidden_ran = true;
            ResourceLimits hidden_limits = limits;
            hidden_limits.timeout_ms = limits.timeout_ms - elapsed;
            ExecutionResult hid_res;
            {
                CgroupSupervisor hid_sup(
                    cgroup_leaf_base + "_hid", hidden_limits, config_.cgroup_root);
                hid_res = hid_sup.execute(manifest->hidden_command, repo_canon);
            }

            hid_counts = parse_counts(hid_res);
            hidden_passed = hid_counts.passed;
            hidden_failed = hid_counts.failed;
            max_peak_bytes = std::max(max_peak_bytes, hid_res.peak_memory_bytes);
            total_cpu_us += hid_res.user_cpu_us + hid_res.system_cpu_us;
            any_oom = any_oom || hid_res.oom_killed;
            any_timeout = any_timeout || hid_res.timed_out;
            output_truncated = output_truncated || hid_res.output_truncated;
            combined_raw_output.append(hid_res.stdout_data);

            if (config_.mask_hidden_output) {
                append_capped(combined_stdout,
                              "[hidden test output masked]\n",
                              limits.max_output_bytes,
                              output_truncated);
                if (!hid_res.stderr_data.empty()) {
                    if (!combined_stderr.empty()) {
                        append_capped(combined_stderr, "\n", limits.max_output_bytes, stderr_truncated);
                    }
                    append_capped(combined_stderr,
                                  "[hidden test stderr masked]",
                                  limits.max_output_bytes,
                                  stderr_truncated);
                }
            } else {
                append_capped(
                    combined_stdout, hid_res.stdout_data, limits.max_output_bytes, output_truncated);
                if (!hid_res.stderr_data.empty()) {
                    if (!combined_stderr.empty()) {
                        append_capped(combined_stderr, "\n", limits.max_output_bytes, stderr_truncated);
                    }
                    append_capped(combined_stderr, hid_res.stderr_data, limits.max_output_bytes, stderr_truncated);
                }
            }

            if (hid_res.oom_killed || hid_res.timed_out || hid_res.exit_code < 0 ||
                hid_res.exit_code == 127 || hid_res.exit_code > 128 || final_exit_code == 0) {
                final_exit_code = hid_res.exit_code;
            }
        }
    }

    const int total_passed = public_passed + hidden_passed;
    const int total_failed = public_failed + hidden_failed;
    const bool require_parsed_tests =
        manifest->test_runner == "pytest" || manifest->test_runner == "gtest";
    const bool is_python_pytest =
        manifest->language == "python" || manifest->test_runner == "pytest";

    resp.status = classify_status(
        final_exit_code,
        any_timeout,
        any_oom,
        total_failed,
        is_python_pytest,
        require_parsed_tests,
        pub_counts.parsed,
        public_passed,
        hidden_ran,
        hid_counts.parsed,
        hidden_passed,
        combined_raw_output);
    resp.exit_code = final_exit_code;
    resp.stdout_data = std::move(combined_stdout);
    resp.stderr_data = std::move(combined_stderr);
    resp.output_truncated = output_truncated || stderr_truncated;
    resp.peak_memory_kb = max_peak_bytes / 1024ULL;
    resp.cpu_time_us = total_cpu_us;
    resp.passed_count = total_passed;
    resp.failed_count = total_failed;
    resp.public_passed_count = public_passed;
    resp.public_failed_count = public_failed;
    resp.hidden_passed_count = hidden_passed;
    resp.hidden_failed_count = hidden_failed;
    resp.ast_summary = std::move(agg_ast);

    if (!tx.rollback()) {
        resp.status = ExecutionStatus::SERVER_FAILURE;
        if (!resp.stderr_data.empty()) {
            resp.stderr_data.push_back('\n');
        }
        resp.stderr_data.append("Workspace rollback failed");
    }
    return resp;
}

}  // namespace codeforge
