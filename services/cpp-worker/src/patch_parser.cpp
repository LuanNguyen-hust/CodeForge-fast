#include "patch_parser.hpp"

#include <algorithm>
#include <cctype>
#include <charconv>
#include <filesystem>
#include <optional>
#include <set>
#include <sstream>
#include <string>
#include <string_view>

namespace codeforge {
namespace {

bool is_whitespace_only(std::string_view sv) {
    for (unsigned char ch : sv) {
        if (!std::isspace(ch)) {
            return false;
        }
    }
    return true;
}

std::string_view trim_cr(std::string_view sv) {
    if (!sv.empty() && sv.back() == '\r') {
        sv.remove_suffix(1);
    }
    return sv;
}

std::string_view strip_git_prefix(std::string_view path, std::string_view prefix) {
    if (path.starts_with(prefix)) {
        path.remove_prefix(prefix.size());
    }
    return path;
}

bool has_unsafe_path_chars(std::string_view raw_path) {
    for (unsigned char ch : raw_path) {
        if (ch == '"' || ch == '\\' || ch == '\0') {
            return true;
        }
    }
    return false;
}

bool contains_traversal(std::string_view raw_path) {
    if (raw_path.empty()) {
        return false;
    }
    std::filesystem::path p(raw_path);
    if (p.is_absolute()) {
        return true;
    }
    for (const auto& part : p) {
        if (part == "..") {
            return true;
        }
    }
    return false;
}

std::string normalize_rel_path(std::string_view raw_path) {
    if (raw_path.empty()) {
        return {};
    }
    std::string norm = std::filesystem::path(raw_path).lexically_normal().generic_string();
    while (norm.starts_with("./")) {
        norm.erase(0, 2);
    }
    return norm;
}

bool matches_banned_rule(std::string_view candidate, std::string_view rule) {
    if (candidate.empty() || rule.empty()) {
        return false;
    }
    std::string norm_rule = normalize_rel_path(rule);
    while (!norm_rule.empty() && norm_rule.back() == '/') {
        norm_rule.pop_back();
    }
    if (norm_rule.empty()) {
        return false;
    }
    if (candidate == norm_rule) {
        return true;
    }
    if (candidate.size() > norm_rule.size() &&
        candidate.starts_with(norm_rule) &&
        candidate[norm_rule.size()] == '/') {
        return true;
    }
    return false;
}

bool matches_banned_path(std::string_view raw_path,
                         std::string_view normalized_path,
                         const std::vector<std::string>& banned_paths) {
    if (raw_path.empty() && normalized_path.empty()) {
        return false;
    }
    for (const auto& rule : banned_paths) {
        if (matches_banned_rule(raw_path, rule) || matches_banned_rule(normalized_path, rule)) {
            return true;
        }
    }
    return false;
}

PatchSecurityStatus validate_and_record_path(std::string_view path,
                                              const std::vector<std::string>& banned_paths,
                                              std::set<std::string>& touched_set) {
    if (path.empty() || path == "/dev/null") {
        return PatchSecurityStatus::SAFE;
    }
    if (has_unsafe_path_chars(path)) {
        return PatchSecurityStatus::MALFORMED_DIFF_HEADER;
    }
    if (contains_traversal(path)) {
        return PatchSecurityStatus::PATH_TRAVERSAL_DETECTED;
    }
    std::string normalized = normalize_rel_path(path);
    if (matches_banned_path(path, normalized, banned_paths)) {
        return PatchSecurityStatus::BANNED_PATH_MODIFIED;
    }
    if (!normalized.empty() && normalized != ".") {
        touched_set.insert(std::move(normalized));
    }
    return PatchSecurityStatus::SAFE;
}

std::optional<PatchSecurityStatus> check_git_mode_line(std::string_view line) {
    static constexpr std::string_view kPrefixes[] = {
        "new file mode ",
        "new mode ",
        "old mode ",
        "deleted file mode ",
    };
    for (std::string_view prefix : kPrefixes) {
        if (!line.starts_with(prefix)) {
            continue;
        }
        std::string_view mode_sv = line.substr(prefix.size());
        while (!mode_sv.empty() && (mode_sv.front() == ' ' || mode_sv.front() == '\t')) {
            mode_sv.remove_prefix(1);
        }
        while (!mode_sv.empty() && (mode_sv.back() == ' ' || mode_sv.back() == '\t')) {
            mode_sv.remove_suffix(1);
        }
        if (mode_sv.empty()) {
            return PatchSecurityStatus::MALFORMED_DIFF_HEADER;
        }
        unsigned int mode = 0;
        auto [ptr, ec] = std::from_chars(mode_sv.data(), mode_sv.data() + mode_sv.size(), mode, 8);
        if (ec != std::errc() || ptr != mode_sv.data() + mode_sv.size()) {
            return PatchSecurityStatus::MALFORMED_DIFF_HEADER;
        }
        if ((mode & 0170000U) == 0120000U) {
            return PatchSecurityStatus::SYMLINK_CREATION_BLOCKED;
        }
        if (mode != 0100644U && mode != 0100755U) {
            return PatchSecurityStatus::MALFORMED_DIFF_HEADER;
        }
        return PatchSecurityStatus::SAFE;
    }
    return std::nullopt;
}

struct HunkRemaining {
    long old_lines{0};
    long new_lines{0};

    bool active() const { return old_lines > 0 || new_lines > 0; }
    void reset() {
        old_lines = 0;
        new_lines = 0;
    }
};

bool parse_hunk_header(std::string_view line, HunkRemaining& hunk) {
    // Format: @@ -old_start[,old_count] +new_start[,new_count] @@...
    if (!line.starts_with("@@ -")) {
        return false;
    }
    size_t second_at = line.find(" @@", 4);
    if (second_at == std::string_view::npos) {
        return false;
    }
    std::string_view header = line.substr(4, second_at - 4);
    size_t plus_pos = header.find(" +");
    if (plus_pos == std::string_view::npos) {
        return false;
    }

    auto parse_count = [](std::string_view spec) -> long {
        size_t comma = spec.find(',');
        if (comma == std::string_view::npos) {
            return 1;
        }
        std::string_view count_sv = spec.substr(comma + 1);
        if (count_sv.empty()) {
            return 0;
        }
        long val = 0;
        auto [ptr, ec] = std::from_chars(count_sv.data(), count_sv.data() + count_sv.size(), val, 10);
        if (ec != std::errc() || ptr != count_sv.data() + count_sv.size() || val < 0) {
            return 0;
        }
        return val;
    };

    hunk.old_lines = parse_count(header.substr(0, plus_pos));
    hunk.new_lines = parse_count(header.substr(plus_pos + 2));
    return true;
}

}  // namespace

PatchAnalysis analyze_unified_patch(std::string_view patch,
                                      const std::vector<std::string>& banned_paths) {
    PatchAnalysis analysis;
    if (is_whitespace_only(patch)) {
        analysis.status = PatchSecurityStatus::SAFE;
        analysis.is_empty = true;
        return analysis;
    }

    std::set<std::string> touched_set;
    HunkRemaining hunk;
    std::istringstream stream{std::string(patch)};
    std::string raw_line;

    while (std::getline(stream, raw_line)) {
        std::string_view line = trim_cr(raw_line);

        if (hunk.active()) {
            if (line.starts_with("diff --git ")) {
                hunk.reset();
            } else if (line.starts_with("@@ -")) {
                if (parse_hunk_header(line, hunk)) {
                    continue;
                }
            } else {
                if (line.empty() || line[0] == ' ') {
                    if (hunk.old_lines > 0) --hunk.old_lines;
                    if (hunk.new_lines > 0) --hunk.new_lines;
                } else if (line[0] == '-') {
                    if (hunk.old_lines > 0) --hunk.old_lines;
                } else if (line[0] == '+') {
                    if (hunk.new_lines > 0) --hunk.new_lines;
                }
                continue;
            }
        }

        if (line.starts_with("@@ -")) {
            parse_hunk_header(line, hunk);
            continue;
        }

        if (line == "GIT binary patch" || line.starts_with("Binary files ")) {
            analysis.status = PatchSecurityStatus::MALFORMED_DIFF_HEADER;
            return analysis;
        }

        if (auto mode_status = check_git_mode_line(line); mode_status.has_value()) {
            if (*mode_status != PatchSecurityStatus::SAFE) {
                analysis.status = *mode_status;
                return analysis;
            }
            continue;
        }

        if (line.starts_with("diff --git ")) {
            std::string_view rem = line.substr(11);
            if (has_unsafe_path_chars(rem)) {
                analysis.status = PatchSecurityStatus::MALFORMED_DIFF_HEADER;
                return analysis;
            }
            if (!rem.starts_with("a/")) {
                analysis.status = PatchSecurityStatus::MALFORMED_DIFF_HEADER;
                return analysis;
            }
            size_t b_sep = rem.find(" b/", 2);
            if (b_sep == std::string_view::npos) {
                analysis.status = PatchSecurityStatus::MALFORMED_DIFF_HEADER;
                return analysis;
            }
            std::string_view old_f = rem.substr(2, b_sep - 2);
            std::string_view new_f = rem.substr(b_sep + 3);
            while (!old_f.empty() && old_f.back() == ' ') {
                old_f.remove_suffix(1);
            }
            if (old_f.empty() || new_f.empty()) {
                analysis.status = PatchSecurityStatus::MALFORMED_DIFF_HEADER;
                return analysis;
            }

            if (auto st = validate_and_record_path(old_f, banned_paths, touched_set);
                st != PatchSecurityStatus::SAFE) {
                analysis.status = st;
                return analysis;
            }
            if (auto st = validate_and_record_path(new_f, banned_paths, touched_set);
                st != PatchSecurityStatus::SAFE) {
                analysis.status = st;
                return analysis;
            }
            continue;
        }

        auto check_prefixed = [&](std::string_view prefix,
                                  std::string_view git_strip) -> PatchSecurityStatus {
            std::string_view p = line.substr(prefix.size());
            size_t tab_pos = p.find('\t');
            if (tab_pos != std::string_view::npos) {
                p = p.substr(0, tab_pos);
            }
            if (has_unsafe_path_chars(p)) {
                return PatchSecurityStatus::MALFORMED_DIFF_HEADER;
            }
            if (p != "/dev/null" && !git_strip.empty()) {
                if (!p.starts_with(git_strip)) {
                    // Reject arbitrary non-a/ non-b/ -p1 prefixes unless absolute/traversal triggers first.
                    return contains_traversal(p) ? PatchSecurityStatus::PATH_TRAVERSAL_DETECTED
                                                 : PatchSecurityStatus::MALFORMED_DIFF_HEADER;
                }
                p = strip_git_prefix(p, git_strip);
            }
            return validate_and_record_path(p, banned_paths, touched_set);
        };

        if (line.starts_with("--- ")) {
            if (auto st = check_prefixed("--- ", "a/"); st != PatchSecurityStatus::SAFE) {
                analysis.status = st;
                return analysis;
            }
        } else if (line.starts_with("+++ ")) {
            if (auto st = check_prefixed("+++ ", "b/"); st != PatchSecurityStatus::SAFE) {
                analysis.status = st;
                return analysis;
            }
        } else if (line.starts_with("rename from ")) {
            if (auto st = check_prefixed("rename from ", ""); st != PatchSecurityStatus::SAFE) {
                analysis.status = st;
                return analysis;
            }
        } else if (line.starts_with("rename to ")) {
            if (auto st = check_prefixed("rename to ", ""); st != PatchSecurityStatus::SAFE) {
                analysis.status = st;
                return analysis;
            }
        } else if (line.starts_with("copy from ")) {
            if (auto st = check_prefixed("copy from ", ""); st != PatchSecurityStatus::SAFE) {
                analysis.status = st;
                return analysis;
            }
        } else if (line.starts_with("copy to ")) {
            if (auto st = check_prefixed("copy to ", ""); st != PatchSecurityStatus::SAFE) {
                analysis.status = st;
                return analysis;
            }
        }
    }

    analysis.status = PatchSecurityStatus::SAFE;
    analysis.touched_files.assign(touched_set.begin(), touched_set.end());
    return analysis;
}

}  // namespace codeforge
