#include "patch_parser.hpp"

#include <algorithm>
#include <cctype>
#include <filesystem>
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

bool matches_banned_path(std::string_view raw_path,
                         std::string_view normalized_path,
                         const std::vector<std::string>& banned_paths) {
    if (raw_path.empty() && normalized_path.empty()) {
        return false;
    }
    for (const auto& prefix : banned_paths) {
        if (prefix.empty()) {
            continue;
        }
        if ((!raw_path.empty() && raw_path.starts_with(prefix)) ||
            (!normalized_path.empty() && normalized_path.starts_with(prefix))) {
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
        long val = 0;
        for (char c : count_sv) {
            if (c < '0' || c > '9') {
                return 0;
            }
            val = val * 10 + (c - '0');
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

        if (line == "new file mode 120000" || line == "new mode 120000") {
            analysis.status = PatchSecurityStatus::SYMLINK_CREATION_BLOCKED;
            return analysis;
        }

        if (line.starts_with("diff --git ")) {
            std::string_view rem = line.substr(11);
            size_t space_pos = rem.find(' ');
            if (space_pos == std::string_view::npos) {
                analysis.status = PatchSecurityStatus::MALFORMED_DIFF_HEADER;
                return analysis;
            }
            std::string_view old_f = rem.substr(0, space_pos);
            std::string_view new_f = rem.substr(space_pos + 1);
            while (!new_f.empty() && new_f.front() == ' ') {
                new_f.remove_prefix(1);
            }
            if (old_f.empty() || new_f.empty()) {
                analysis.status = PatchSecurityStatus::MALFORMED_DIFF_HEADER;
                return analysis;
            }
            old_f = strip_git_prefix(old_f, "a/");
            new_f = strip_git_prefix(new_f, "b/");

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
            if (p != "/dev/null" && !git_strip.empty()) {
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
