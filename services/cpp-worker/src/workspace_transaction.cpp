#include <sstream>
#include <workspace_transaction.hpp>

namespace codeforge {
namespace {
bool contain_traversal(const std::string& path) {
    return path.find("../") != std::string::npos || path.starts_with("/");
}

bool touch_banned_paths(const std::string& path, const std::vector<std::string>& banned_paths) {
    for (const auto& prefix : banned_paths) {
        if (path.starts_with(prefix))
            return true;
    }
    return false;
}

struct DiffPaths {
    std::string old_f;
    std::string new_f;
};

DiffPaths extract_paths(const std::string_view line) {
    if (!line.starts_with("diff --git")) {
        return {};
    }

    std::string_view remainder = line.substr(11);

    size_t space_pos = remainder.find(' ');
    std::string_view old_f = remainder.substr(0, space_pos);
    std::string_view new_f = remainder.substr(space_pos + 1);
    if (old_f.starts_with("a/"))
        old_f.remove_prefix(2);
    if (new_f.starts_with("/b"))
        new_f.remove_prefix(2);

    return {std::string(old_f), std::string(new_f)};
}
}  // namespace
WorkspaceTransaction::WorkspaceTransaction(const std::filesystem::path& repo_root,
                                           const std::string& git_patch,
                                           const std::vector<std::string>& banned_paths)
    : repo_root_(repo_root) {
    // Stub: Zone A implementation will go here
    security_status_ = validate_patch_headers(git_patch, banned_paths);
    if (security_status_ == PatchSecurityStatus::SAFE) {
        // execute the patch
        patch_applied_ = apply_patch(git_patch);
    }
}

WorkspaceTransaction::~WorkspaceTransaction() {
    // Stub: Zone A RAII reset will go here
    if (patch_applied_) {
        reset_workspace();
    }
}

PatchSecurityStatus WorkspaceTransaction::validate_patch_headers(
    const std::string& patch, const std::vector<std::string>& banned_paths) {
    std::istringstream stream(patch);
    std::string line;
    while (std::getline(stream, line)) {
        // find the file being modified
        if (std::string_view(line).substr(0, 10) == "diff --git") {
            auto [old_f, new_f] = extract_paths(std::string_view(line));

            if (touch_banned_paths(old_f, banned_paths) ||
                touch_banned_paths(new_f, banned_paths)) {
                return PatchSecurityStatus::BANNED_PATH_MODIFIED;
            } else if (contain_traversal(old_f) || contain_traversal(new_f)) {
                return PatchSecurityStatus::PATH_TRAVERSAL_DETECTED;
            }
        } else if (line == "new file mode 120000") {
            return PatchSecurityStatus::SYMLINK_CREATION_BLOCKED;
        }
    }

    return PatchSecurityStatus::SAFE;
}
}  // namespace codeforge
