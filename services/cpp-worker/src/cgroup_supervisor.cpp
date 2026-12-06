#include "cgroup_supervisor.hpp"

#include <poll.h>
#include <signal.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstdlib>
#include <filesystem>
#include <fstream>

namespace fs = std::filesystem;

namespace codeforge {

CgroupSupervisor::CgroupSupervisor(const std::string& session_id,
                                   const ResourceLimits& limits,
                                   const std::filesystem::path& cgroup_base_path)
    : session_id_(session_id), limits_(limits), cgroup_path_(cgroup_base_path / session_id) {
    cgroup_created_ = setup_cgroup();
}

CgroupSupervisor::~CgroupSupervisor() {
    teardown_cgroup();
}

bool CgroupSupervisor::setup_cgroup() {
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
    if (!cgroup_created_) {
        return;
    }

    std::error_code ec;
    write_cgroup_file("cgroup.kill", "1");
    std::filesystem::remove_all(cgroup_path_, ec);
    cgroup_created_ = false;
}

bool CgroupSupervisor::write_cgroup_file(const std::string& filename, const std::string& value) {
    std::ofstream ofs(cgroup_path_ / filename);
    if (ofs.is_open()) {
        ofs << value;
        ofs.flush();
        return ofs.good();
    }
    return false;
}

void CgroupSupervisor::execute_child(int pipefd[2],
                                     const std::vector<std::string>& command,
                                     const std::filesystem::path& working_directory) {
    // Isolate child and any spawned grandchildren in a dedicated process group.
    setpgid(0, 0);

    if (cgroup_created_ && !write_cgroup_file("cgroup.procs", "0")) {
        _exit(1);
    }

    for (const auto& [key, val] : limits_.env_overrides) {
        if (!key.empty()) {
            setenv(key.c_str(), val.c_str(), 1);
        }
    }

    dup2(pipefd[1], STDOUT_FILENO);
    dup2(pipefd[1], STDERR_FILENO);
    close(pipefd[0]);
    close(pipefd[1]);

    if (chdir(working_directory.c_str()) != 0) {
        _exit(1);
    }
    std::vector<char*> argv;
    argv.reserve(command.size() + 1);
    for (const auto& part : command) {
        argv.push_back(const_cast<char*>(part.c_str()));
    }
    argv.push_back(nullptr);

    execvp(argv[0], argv.data());
    _exit(127);
}

void CgroupSupervisor::drain_output(int read_fd, pid_t pid, ExecutionResult& result) {
    char buff[4096];
    auto start_time = std::chrono::steady_clock::now();
    struct pollfd pfd {};
    pfd.fd = read_fd;
    pfd.events = POLLIN;

    auto kill_process_tree = [&]() {
        if (cgroup_created_) {
            write_cgroup_file("cgroup.kill", "1");
        }
        kill(-pid, SIGKILL);
        kill(pid, SIGKILL);
    };

    while (true) {
        auto current_time = std::chrono::steady_clock::now();
        auto elapsed =
            std::chrono::duration_cast<std::chrono::milliseconds>(current_time - start_time)
                .count();

        int remaining_ms = static_cast<int>(limits_.timeout_ms.count() - elapsed);
        if (remaining_ms <= 0) {
            result.timed_out = true;
            kill_process_tree();
            break;
        }

        int ret = poll(&pfd, 1, remaining_ms);
        if (ret == 0) {
            result.timed_out = true;
            kill_process_tree();
            break;
        }

        if (ret < 0) {
            if (errno == EINTR) {
                continue;
            }
            break;
        }

        ssize_t bytes_read = read(read_fd, buff, sizeof(buff));
        if (bytes_read > 0) {
            size_t current_size = result.stdout_data.size();
            size_t available_space =
                current_size < limits_.max_output_bytes ? (limits_.max_output_bytes - current_size) : 0;
            size_t incoming = static_cast<size_t>(bytes_read);
            if (incoming > available_space) {
                result.output_truncated = true;
            }
            if (available_space > 0) {
                result.stdout_data.append(buff, std::min(incoming, available_space));
            }
        } else if (bytes_read < 0 && errno == EINTR) {
            continue;
        } else {
            break;
        }
    }
}

void CgroupSupervisor::collect_telemetry(pid_t pid, ExecutionResult& result) {
    int status = 0;
    struct rusage usage {};

    while (wait4(pid, &status, 0, &usage) < 0) {
        if (errno != EINTR) {
            break;
        }
    }

    if (WIFEXITED(status)) {
        result.exit_code = WEXITSTATUS(status);
    } else if (WIFSIGNALED(status)) {
        result.exit_code = 128 + WTERMSIG(status);
    }

    result.user_cpu_us =
        static_cast<uint64_t>(usage.ru_utime.tv_sec) * 1'000'000ULL +
        static_cast<uint64_t>(usage.ru_utime.tv_usec);
    result.system_cpu_us =
        static_cast<uint64_t>(usage.ru_stime.tv_sec) * 1'000'000ULL +
        static_cast<uint64_t>(usage.ru_stime.tv_usec);

    if (cgroup_created_) {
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

    if (result.peak_memory_bytes == 0 && usage.ru_maxrss > 0) {
        result.peak_memory_bytes = static_cast<uint64_t>(usage.ru_maxrss) * 1024ULL;
    }
}

ExecutionResult CgroupSupervisor::execute(const std::vector<std::string>& command,
                                          const std::filesystem::path& working_directory) {
    ExecutionResult result;
    if (command.empty()) {
        result.stderr_data = "Empty command provided to CgroupSupervisor";
        return result;
    }

    if (limits_.require_cgroup && !cgroup_created_) {
        result.exit_code = -1;
        result.stderr_data =
            "Cgroup initialization failed while require_cgroup=true at " + cgroup_path_.string();
        return result;
    }

    int pipefd[2];
    if (pipe(pipefd) != 0) {
        result.stderr_data = "Failed to create execution pipe";
        return result;
    }

    pid_t pid = fork();
    if (pid < 0) {
        close(pipefd[0]);
        close(pipefd[1]);
        result.stderr_data = "Failed to fork child process";
        return result;
    }

    if (pid == 0) {
        execute_child(pipefd, command, working_directory);
    } else {
        // Ensure child process group is established even before child execs if needed.
        setpgid(pid, pid);
        close(pipefd[1]);
        drain_output(pipefd[0], pid, result);
        close(pipefd[0]);

        collect_telemetry(pid, result);
    }

    return result;
}

}  // namespace codeforge
