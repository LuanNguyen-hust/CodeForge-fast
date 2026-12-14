#include "cgroup_supervisor.hpp"

#include <fcntl.h>
#include <poll.h>
#include <signal.h>
#include <sys/resource.h>
#include <sys/wait.h>
#include <unistd.h>

#include <algorithm>
#include <cerrno>
#include <cstdlib>
#include <cstring>
#include <filesystem>
#include <fstream>
#include <thread>

namespace fs = std::filesystem;

namespace codeforge {
namespace {

bool is_valid_cgroup_session_id(const std::string& id) {
    if (id.empty() || id.size() > 128) {
        return false;
    }
    for (unsigned char ch : id) {
        const bool ok = (ch >= 'a' && ch <= 'z') || (ch >= 'A' && ch <= 'Z') ||
                        (ch >= '0' && ch <= '9') || ch == '-' || ch == '_';
        if (!ok) {
            return false;
        }
    }
    return true;
}

class HeadTailCapture {
public:
    explicit HeadTailCapture(size_t max_bytes) : max_bytes_(max_bytes) {
        if (max_bytes_ >= 1024) {
            head_cap_ = max_bytes_ / 4;
            tail_cap_ = max_bytes_ - head_cap_;
        } else {
            head_cap_ = max_bytes_;
            tail_cap_ = 0;
        }
    }

    void append(const char* data, size_t len) {
        if (len == 0 || max_bytes_ == 0) {
            return;
        }
        size_t idx = 0;
        if (head_.size() < head_cap_) {
            const size_t take = std::min(len, head_cap_ - head_.size());
            head_.append(data, take);
            idx += take;
        }
        if (idx >= len) {
            return;
        }
        truncated_ = true;
        if (tail_cap_ == 0) {
            return;
        }
        const size_t rem = len - idx;
        if (rem >= tail_cap_) {
            tail_.assign(data + idx + (rem - tail_cap_), tail_cap_);
        } else {
            if (tail_.size() + rem > tail_cap_) {
                const size_t drop = (tail_.size() + rem) - tail_cap_;
                tail_.erase(0, drop);
            }
            tail_.append(data + idx, rem);
        }
    }

    std::string str() const {
        if (!truncated_ || tail_.empty()) {
            return head_;
        }
        std::string combined;
        combined.reserve(head_.size() + tail_.size());
        combined.append(head_);
        combined.append(tail_);
        return combined;
    }

    bool truncated() const noexcept { return truncated_; }

private:
    size_t max_bytes_;
    size_t head_cap_{0};
    size_t tail_cap_{0};
    std::string head_;
    std::string tail_;
    bool truncated_{false};
};

}  // namespace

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
    if (!is_valid_cgroup_session_id(session_id_)) {
        return false;
    }
    std::error_code ec;
    fs::create_directories(cgroup_path_, ec);
    if (ec) {
        return false;
    }
    auto abort_setup = [&]() {
        ::rmdir(cgroup_path_.c_str());
        return false;
    };
    if (!write_cgroup_file("memory.max", std::to_string(limits_.max_memory_bytes))) {
        return abort_setup();
    }
    std::string cpu_val =
        std::to_string(limits_.cpu_max_quota_us) + " " + std::to_string(limits_.cpu_period_us);
    if (!write_cgroup_file("cpu.max", cpu_val)) {
        return abort_setup();
    }
    if (!write_cgroup_file("pids.max", std::to_string(limits_.max_pids))) {
        return abort_setup();
    }
    // Best-effort group OOM kill (may not exist on mock test directories).
    write_cgroup_file("memory.oom.group", "1");

    return true;
}

void CgroupSupervisor::teardown_cgroup() noexcept {
    if (!cgroup_created_) {
        return;
    }

    write_cgroup_file("cgroup.kill", "1");
    if (::rmdir(cgroup_path_.c_str()) != 0) {
        if (errno == ENOTEMPTY || errno == EBUSY) {
            std::error_code ec;
            std::filesystem::remove_all(cgroup_path_, ec);
        }
    }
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

void CgroupSupervisor::execute_child(int stdout_pipe[2],
                                     int stderr_pipe[2],
                                     int exec_err_pipe[2],
                                     const std::vector<std::string>& command,
                                     const std::filesystem::path& working_directory) {
    auto report_setup_err = [&](int code, int err_no) {
        unsigned char payload[5];
        payload[0] = static_cast<unsigned char>(code);
        std::memcpy(payload + 1, &err_no, sizeof(int));
        ssize_t ignored = write(exec_err_pipe[1], payload, sizeof(payload));
        (void)ignored;
        _exit(code);
    };

    // Isolate child and any spawned grandchildren in a dedicated process group.
    setpgid(0, 0);
    ::signal(SIGPIPE, SIG_DFL);

    struct rlimit core_limit {};
    core_limit.rlim_cur = 0;
    core_limit.rlim_max = 0;
    setrlimit(RLIMIT_CORE, &core_limit);

    if (cgroup_created_ && !write_cgroup_file("cgroup.procs", "0")) {
        report_setup_err(126, errno != 0 ? errno : EACCES);
    }

    for (const auto& [key, val] : limits_.env_overrides) {
        if (!key.empty()) {
            setenv(key.c_str(), val.c_str(), 1);
        }
    }

    int devnull = open("/dev/null", O_RDONLY);
    if (devnull >= 0) {
        dup2(devnull, STDIN_FILENO);
        close(devnull);
    } else {
        close(STDIN_FILENO);
    }

    dup2(stdout_pipe[1], STDOUT_FILENO);
    dup2(stderr_pipe[1], STDERR_FILENO);
    close(stdout_pipe[0]);
    close(stdout_pipe[1]);
    close(stderr_pipe[0]);
    close(stderr_pipe[1]);
    close(exec_err_pipe[0]);

    if (chdir(working_directory.c_str()) != 0) {
        report_setup_err(126, errno);
    }
    std::vector<char*> argv;
    argv.reserve(command.size() + 1);
    for (const auto& part : command) {
        argv.push_back(const_cast<char*>(part.c_str()));
    }
    argv.push_back(nullptr);

    execvp(argv[0], argv.data());
    const int exec_errno = errno;
    if (exec_errno == ENOENT) {
        _exit(127);
    }
    report_setup_err(126, exec_errno);
}

void CgroupSupervisor::drain_output_and_wait(int stdout_fd,
                                             int stderr_fd,
                                             int exec_err_fd,
                                             pid_t pid,
                                             ExecutionResult& result) {
    HeadTailCapture stdout_cap(limits_.max_output_bytes);
    HeadTailCapture stderr_cap(limits_.max_output_bytes);
    char buff[4096];
    const auto start_time = std::chrono::steady_clock::now();
    const auto deadline = start_time + limits_.timeout_ms;

    auto kill_process_tree = [&]() {
        if (cgroup_created_) {
            write_cgroup_file("cgroup.kill", "1");
        }
        kill(-pid, SIGKILL);
        kill(pid, SIGKILL);
    };

    bool stdout_open = true;
    bool stderr_open = true;

    while (stdout_open || stderr_open) {
        auto now = std::chrono::steady_clock::now();
        if (now >= deadline) {
            result.timed_out = true;
            kill_process_tree();
            break;
        }
        int remaining_ms = static_cast<int>(
            std::chrono::duration_cast<std::chrono::milliseconds>(deadline - now).count());
        if (remaining_ms <= 0) {
            result.timed_out = true;
            kill_process_tree();
            break;
        }

        struct pollfd pfds[2] {};
        nfds_t nfds = 0;
        int stdout_idx = -1;
        int stderr_idx = -1;
        if (stdout_open) {
            stdout_idx = static_cast<int>(nfds);
            pfds[nfds].fd = stdout_fd;
            pfds[nfds].events = POLLIN;
            ++nfds;
        }
        if (stderr_open) {
            stderr_idx = static_cast<int>(nfds);
            pfds[nfds].fd = stderr_fd;
            pfds[nfds].events = POLLIN;
            ++nfds;
        }

        int ret = poll(pfds, nfds, remaining_ms);
        if (ret == 0) {
            result.timed_out = true;
            kill_process_tree();
            break;
        }
        if (ret < 0) {
            if (errno == EINTR) {
                continue;
            }
            kill_process_tree();
            break;
        }

        auto drain_fd = [&](int fd, HeadTailCapture& cap, bool& open_flag) {
            ssize_t n = read(fd, buff, sizeof(buff));
            if (n > 0) {
                cap.append(buff, static_cast<size_t>(n));
            } else if (n == 0) {
                open_flag = false;
            } else if (errno != EINTR && errno != EAGAIN && errno != EWOULDBLOCK) {
                open_flag = false;
            }
        };

        if (stdout_idx >= 0 && (pfds[stdout_idx].revents & (POLLIN | POLLHUP | POLLERR))) {
            drain_fd(stdout_fd, stdout_cap, stdout_open);
        }
        if (stderr_idx >= 0 && (pfds[stderr_idx].revents & (POLLIN | POLLHUP | POLLERR))) {
            drain_fd(stderr_fd, stderr_cap, stderr_open);
        }
    }

    // Pipes hit EOF, but child might have closed stdout/stderr and still be running!
    // Poll child exit against the exact same wall-clock deadline (using WNOWAIT so collect_telemetry can wait4).
    if (!result.timed_out) {
        while (true) {
            siginfo_t si {};
            int wr = waitid(P_PID, static_cast<id_t>(pid), &si, WEXITED | WNOHANG | WNOWAIT);
            if (wr == 0 && si.si_pid == pid) {
                // Child is a zombie; kill any lingering process-group background jobs safely before reaping.
                kill_process_tree();
                break;
            }
            if (wr < 0 && errno != EINTR) {
                break;
            }
            if (std::chrono::steady_clock::now() >= deadline) {
                result.timed_out = true;
                kill_process_tree();
                break;
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(1));
        }
    }

    // Check if child reported a pre-exec setup failure.
    unsigned char err_buf[5] {};
    ssize_t err_n = read(exec_err_fd, err_buf, sizeof(err_buf));
    if (err_n > 0) {
        int err_no = 0;
        if (err_n == sizeof(err_buf)) {
            std::memcpy(&err_no, err_buf + 1, sizeof(int));
        }
        result.exit_code = -1;
        std::string msg = "Subprocess setup/exec failed";
        if (err_no != 0) {
            msg += ": ";
            msg += std::strerror(err_no);
        }
        result.stderr_data = msg;
    }

    result.stdout_data = stdout_cap.str();
    if (result.stderr_data.empty()) {
        result.stderr_data = stderr_cap.str();
    } else if (!stderr_cap.str().empty()) {
        result.stderr_data.push_back('\n');
        result.stderr_data.append(stderr_cap.str());
    }
    result.output_truncated = stdout_cap.truncated() || stderr_cap.truncated();
}

void CgroupSupervisor::collect_telemetry(pid_t pid,
                                         bool /*child_already_reaped*/,
                                         ExecutionResult& result) {
    int status = 0;
    struct rusage usage {};
    pid_t waited = -1;

    while ((waited = wait4(pid, &status, 0, &usage)) < 0) {
        if (errno != EINTR) {
            break;
        }
    }

    if (waited == pid && result.exit_code != -1) {
        if (WIFEXITED(status)) {
            result.exit_code = WEXITSTATUS(status);
        } else if (WIFSIGNALED(status)) {
            result.exit_code = 128 + WTERMSIG(status);
        } else {
            result.exit_code = -1;
        }
    } else if (waited == pid && result.exit_code == -1) {
        // Keep setup-failure exit_code == -1 unless timed out or OOM'd.
    } else if (waited != pid) {
        result.exit_code = -1;
    }

    if (waited == pid) {
        result.user_cpu_us =
            static_cast<uint64_t>(usage.ru_utime.tv_sec) * 1'000'000ULL +
            static_cast<uint64_t>(usage.ru_utime.tv_usec);
        result.system_cpu_us =
            static_cast<uint64_t>(usage.ru_stime.tv_sec) * 1'000'000ULL +
            static_cast<uint64_t>(usage.ru_stime.tv_usec);
    }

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

    if (result.peak_memory_bytes == 0 && waited == pid && usage.ru_maxrss > 0) {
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

    int stdout_pipe[2];
    int stderr_pipe[2];
    int exec_err_pipe[2];
    if (pipe2(stdout_pipe, O_CLOEXEC) != 0) {
        result.stderr_data = "Failed to create stdout execution pipe";
        return result;
    }
    if (pipe2(stderr_pipe, O_CLOEXEC) != 0) {
        close(stdout_pipe[0]);
        close(stdout_pipe[1]);
        result.stderr_data = "Failed to create stderr execution pipe";
        return result;
    }
    if (pipe2(exec_err_pipe, O_CLOEXEC) != 0) {
        close(stdout_pipe[0]);
        close(stdout_pipe[1]);
        close(stderr_pipe[0]);
        close(stderr_pipe[1]);
        result.stderr_data = "Failed to create exec error pipe";
        return result;
    }

    pid_t pid = fork();
    if (pid < 0) {
        close(stdout_pipe[0]);
        close(stdout_pipe[1]);
        close(stderr_pipe[0]);
        close(stderr_pipe[1]);
        close(exec_err_pipe[0]);
        close(exec_err_pipe[1]);
        result.stderr_data = "Failed to fork child process";
        return result;
    }

    if (pid == 0) {
        execute_child(stdout_pipe, stderr_pipe, exec_err_pipe, command, working_directory);
    } else {
        // Ensure child process group is established even before child execs if needed.
        setpgid(pid, pid);
        close(stdout_pipe[1]);
        close(stderr_pipe[1]);
        close(exec_err_pipe[1]);
        result.exit_code = 0;  // Clear sentinel; collect_telemetry sets actual wait4 exit code.
        drain_output_and_wait(stdout_pipe[0], stderr_pipe[0], exec_err_pipe[0], pid, result);
        close(stdout_pipe[0]);
        close(stderr_pipe[0]);
        close(exec_err_pipe[0]);

        collect_telemetry(pid, false, result);
    }

    return result;
}

}  // namespace codeforge
