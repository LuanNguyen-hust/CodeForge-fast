#pragma once

#include <chrono>
#include <cstdint>
#include <filesystem>
#include <string>
#include <utility>
#include <vector>

namespace codeforge {

constexpr size_t MAX_OUTPUT_CAPTURE_BYTES = 64 * 1024; // 64 KB ring-buffer truncation

struct ResourceLimits {
    uint64_t max_memory_bytes{256 * 1024 * 1024}; // 256 MB default
    uint64_t cpu_max_quota_us{100000};            // 100ms quota default
    uint64_t cpu_period_us{100000};               // 100ms period default (1 CPU core equivalent)
    uint64_t max_pids{64};                        // 64 PIDs limit default
    std::chrono::milliseconds timeout_ms{5000};   // 5s wall-clock timeout default
    size_t max_output_bytes{MAX_OUTPUT_CAPTURE_BYTES};
    bool require_cgroup{false};
    std::vector<std::pair<std::string, std::string>> env_overrides{};
};

struct ExecutionResult {
    int exit_code{-1};
    bool timed_out{false};
    bool oom_killed{false};
    bool output_truncated{false};
    std::string stdout_data;
    std::string stderr_data;
    uint64_t peak_memory_bytes{0};
    uint64_t user_cpu_us{0};
    uint64_t system_cpu_us{0};
};

class CgroupSupervisor {
public:
    explicit CgroupSupervisor(
        const std::string& session_id,
        const ResourceLimits& limits = ResourceLimits{},
        const std::filesystem::path& cgroup_base_path = "/sys/fs/cgroup/codeforge"
    );
    ~CgroupSupervisor();

    CgroupSupervisor(const CgroupSupervisor&) = delete;
    CgroupSupervisor& operator=(const CgroupSupervisor&) = delete;

    ExecutionResult execute(
        const std::vector<std::string>& command,
        const std::filesystem::path& working_directory = "."
    );

    const std::filesystem::path& get_cgroup_path() const noexcept { return cgroup_path_; }
    const ResourceLimits& get_limits() const noexcept { return limits_; }
    bool is_cgroup_ready() const noexcept { return cgroup_created_; }

private:
    std::string session_id_;
    ResourceLimits limits_;
    std::filesystem::path cgroup_path_;
    bool cgroup_created_{false};

    bool setup_cgroup();
    void teardown_cgroup() noexcept;
    bool write_cgroup_file(const std::string& filename, const std::string& value);

    void execute_child(
        int stdout_pipe[2],
        int stderr_pipe[2],
        int exec_err_pipe[2],
        const std::vector<std::string>& command,
        const std::filesystem::path& working_directory
    );
    void drain_output_and_wait(
        int stdout_fd,
        int stderr_fd,
        int exec_err_fd,
        pid_t pid,
        ExecutionResult& result
    );
    void collect_telemetry(pid_t pid, bool child_already_reaped, ExecutionResult& result);
};

} // namespace codeforge
