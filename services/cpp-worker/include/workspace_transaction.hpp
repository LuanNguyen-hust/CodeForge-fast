#pragma once

#include <filesystem>
#include <string>
#include <vector>

#include "patch_parser.hpp"

namespace codeforge {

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
    bool rollback() noexcept;
    bool reset_succeeded() const noexcept { return reset_ok_; }
    const std::vector<std::string>& get_touched_files() const noexcept { return touched_files_; }

private:
    std::filesystem::path repo_root_;
    PatchSecurityStatus security_status_{PatchSecurityStatus::SAFE};
    bool patch_applied_{false};
    bool needs_reset_{false};
    bool reset_ok_{true};
    std::string baseline_head_;
    std::vector<std::string> touched_files_;

    PatchSecurityStatus validate_patch_headers(
        const std::string& patch,
        const std::vector<std::string>& banned_paths
    );
    bool apply_patch(const std::string& patch);
    bool reset_workspace() noexcept;
};

} // namespace codeforge
