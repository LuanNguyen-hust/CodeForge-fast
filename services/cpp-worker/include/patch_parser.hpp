#pragma once

#include <string>
#include <string_view>
#include <vector>

namespace codeforge {

enum class PatchSecurityStatus {
    SAFE,
    PATH_TRAVERSAL_DETECTED,
    BANNED_PATH_MODIFIED,
    SYMLINK_CREATION_BLOCKED,
    MALFORMED_DIFF_HEADER
};

struct PatchAnalysis {
    PatchSecurityStatus status{PatchSecurityStatus::SAFE};
    std::vector<std::string> touched_files;
    bool is_empty{false};
};

// Analyze a unified/git diff for path traversal, banned path edits, symlink creation,
// malformed headers, and the deduplicated sorted list of touched workspace-relative paths.
[[nodiscard]] PatchAnalysis analyze_unified_patch(
    std::string_view patch,
    const std::vector<std::string>& banned_paths
);

}  // namespace codeforge
