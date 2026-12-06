#pragma once

#include <filesystem>
#include <functional>
#include <optional>
#include <string>
#include <vector>

#include "cgroup_supervisor.hpp"

namespace codeforge {

using EnvGetter = std::function<std::optional<std::string>(const char*)>;

struct WorkerConfig {
    std::filesystem::path workspaces_root{"/workspaces"};
    std::filesystem::path cgroup_root{"/sys/fs/cgroup/codeforge"};
    std::string worker_name{"codeforge_cpp20"};
    ResourceLimits default_limits{};
    ResourceLimits max_allowed_limits{
        512ULL * 1024 * 1024,            // 512 MB hard ceiling
        200000,                          // 200ms CPU quota ceiling
        100000,                          // 100ms CPU period
        128,                             // 128 PIDs ceiling
        std::chrono::milliseconds{30000}, // 30s timeout ceiling
        MAX_OUTPUT_CAPTURE_BYTES,
        false,
        {}};
    std::vector<std::string> global_banned_paths{".git/", ".venv/"};
    std::vector<std::string> global_banned_symbols{};
    bool mask_hidden_output{false};

    [[nodiscard]] static WorkerConfig from_env_and_args(
        int argc,
        const char* const* argv,
        const EnvGetter& env_getter = default_env_getter
    );

    [[nodiscard]] ResourceLimits clamp_limits(const ResourceLimits& requested) const noexcept;

    static std::optional<std::string> default_env_getter(const char* name);
};

}  // namespace codeforge
