#include "cgroup_supervisor.hpp"

#include <poll.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

#include <filesystem>
#include <fstream>

namespace fs = std::filesystem;

namespace codeforge {

CgroupSupervisor::CgroupSupervisor(const std::string& session_id, const ResourceLimits& limits,
                                   const std::filesystem::path& cgroup_base_path)
    : session_id_(session_id), limits_(limits), cgroup_path_(cgroup_base_path / session_id) {
    // TODO: [Zone A: Human Core Logic] Setup cgroup hierarchy
    cgroup_created_ = setup_cgroup();
}

CgroupSupervisor::~CgroupSupervisor() {
    // TODO: [Zone A: Human Core Logic] Teardown cgroup hierarchy
    teardown_cgroup();
}

bool CgroupSupervisor::setup_cgroup() {
    // TODO: [Zone A: Human Core Logic] Implement cgroup creation & controller limits
    std::error_code ec;
    fs::create_directories(cgroup_path_, ec);
    if (ec) {
        return false;
    }
    if (!write_cgroup_file("memory.max", std::to_string(limits_.max_memory_bytes))) {
        return false;
    }
    std::string cpu_val =
        std::to_string(limits_.cpu_max_quota_us) + " " + std::to_string(limits_.cpu_period_us);
    if (!write_cgroup_file("cpu.max", cpu_val)) {
        return false;
    }
    if (!write_cgroup_file("pids.max", std::to_string(limits_.max_pids))) {
        return false;
    }

    return true;
}

void CgroupSupervisor::teardown_cgroup() noexcept {
    // TODO: [Zone A: Human Core Logic] Clean up cgroup procs & rmdir
    if (!cgroup_created_) {
        return;
    }

    std::error_code ec;
    write_cgroup_file("cgroup.kill", "1");
    std::filesystem::remove_all(cgroup_path_, ec);
    cgroup_created_ = false;
}

bool CgroupSupervisor::write_cgroup_file(const std::string& filename, const std::string& value) {
    // TODO: [Zone A: Human Core Logic] Write value to sysfs file
    std::ofstream ofs(cgroup_path_ / filename);
    if (ofs.is_open()) {
        ofs << value;
        return ofs.good();
    }
    return false;
}

void CgroupSupervisor::execute_child(int pipefd[2], const std::vector<std::string>& command,
                                     const std::filesystem::path& working_directory) {
    if (!write_cgroup_file("cgroup.procs", "0")) {
        _exit(1);
    }

    dup2(pipefd[1], STDOUT_FILENO);
    dup2(pipefd[1], STDERR_FILENO);
    close(pipefd[0]);
    close(pipefd[1]);

    if (chdir(working_directory.c_str()) != 0) {
        _exit(1);
    }
    std::vector<char*> argv;
    for (const auto& part : command) {
        argv.push_back(const_cast<char*>(part.c_str()));
    }
    argv.push_back(nullptr);

    execvp(argv[0], argv.data());
    _exit(127);
}

void CgroupSupervisor::drain_output(int read_fd, pid_t pid, ExecutionResult& result) {
    // TODO: [Zone A: Human Core Logic] Implement poll() timeout logic here
    char buff[4096];
    ssize_t bytes_read = 0;
    auto start_time = std::chrono::steady_clock::now();
    struct pollfd pfd;
    pfd.fd = read_fd;
    pfd.events = POLLIN;
    pfd.revents = 0;

    while (true) {
        auto current_time = std::chrono::steady_clock::now();
        auto elapsed =
            std::chrono::duration_cast<std::chrono::milliseconds>(current_time - start_time)
                .count();

        int remaining_ms = static_cast<int>(limits_.timeout_ms.count() - elapsed);
        if (remaining_ms <= 0) {
            result.timed_out = true;
            kill(pid, SIGKILL);
            break;
        }

        int ret = poll(&pfd, 1, remaining_ms);
        if (ret == 0) {
            result.timed_out = true;
            kill(pid, SIGKILL);
            break;
        }

        if (ret < 0) {
            if (errno == EINTR)
                continue;
            break;
        }

        if ((bytes_read = read(read_fd, buff, sizeof(buff))) > 0) {
            if (result.stdout_data.size() < MAX_OUTPUT_CAPTURE_BYTES) {
                size_t available_space = MAX_OUTPUT_CAPTURE_BYTES - result.stdout_data.size();
                size_t to_append = std::min(static_cast<size_t>(bytes_read), available_space);
                result.stdout_data.append(buff, to_append);
            }
        } else {
            break;
        }
    }
}

void CgroupSupervisor::collect_telemetry(pid_t pid, ExecutionResult& result) {
    int status = 0;
    struct rusage usage;

    wait4(pid, &status, 0, &usage);

    if (WIFEXITED(status)) {
        result.exit_code = WEXITSTATUS(status);
    } else if (WIFSIGNALED(status)) {
        result.exit_code = 128 + WTERMSIG(status);
    }

    result.user_cpu_us = usage.ru_utime.tv_sec * 1'000'000 + usage.ru_utime.tv_usec;
    result.system_cpu_us = usage.ru_stime.tv_sec * 1'000'000 + usage.ru_stime.tv_usec;

    std::ifstream mem_peak_file(cgroup_path_ / "memory.peak");
    if (mem_peak_file.is_open()) {
        mem_peak_file >> result.peak_memory_bytes;
    }

    std::ifstream mem_events_file(cgroup_path_ / "memory.events");
    std::string key;
    uint64_t val = 0;
    while (mem_events_file >> key >> val) {
        if (key == "oom_kill" && val > 0) {
            result.oom_killed = true;
        }
    }
}

ExecutionResult CgroupSupervisor::execute(const std::vector<std::string>& command,
                                          const std::filesystem::path& working_directory) {
    ExecutionResult result;
    if (command.empty()) {
        return result;
    }

    int pipefd[2];
    if (pipe(pipefd) != 0) {
        return result;
    }

    pid_t pid = fork();
    if (pid < 0) {
        close(pipefd[0]);
        close(pipefd[1]);
        return result;
    }

    if (pid == 0) {
        execute_child(pipefd, command, working_directory);
    } else {
        close(pipefd[1]);
        drain_output(pipefd[0], pid, result);
        close(pipefd[0]);

        collect_telemetry(pid, result);
    }

    return result;
}

}  // namespace codeforge
