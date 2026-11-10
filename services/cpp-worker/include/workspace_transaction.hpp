#pragma once

#include <string>
#include <vector>
#include <filesystem>

namespace codeforge {

enum class PatchSecurityStatus {
    SAFE,
    PATH_TRAVERSAL_DETECTED,
    BANNED_PATH_MODIFIED,
    SYMLINK_CREATION_BLOCKED,
    MALFORMED_DIFF_HEADER
};

class WorkspaceTransaction {
public:
    WorkspaceTransaction(
        const std::filesystem::path& repo_root,
        const std::string& git_patch,
        const std::vector<std::string>& banned_paths
    );
    ~WorkspaceTransaction();

    WorkspaceTransaction(const WorkspaceTransaction&) = delete;
    WorkspaceTransaction& operator=(const WorkspaceTransaction&) = delete;

    PatchSecurityStatus get_security_status() const { return security_status_; }
    bool is_applied() const { return patch_applied_; }

private:
    std::filesystem::path repo_root_;
    PatchSecurityStatus security_status_{PatchSecurityStatus::SAFE};
    bool patch_applied_{false};

    PatchSecurityStatus validate_patch_headers(
        const std::string& patch,
        const std::vector<std::string>& banned_paths
    );
    bool apply_patch(const std::string& patch);
    void reset_workspace();
};

} // namespace codeforge
