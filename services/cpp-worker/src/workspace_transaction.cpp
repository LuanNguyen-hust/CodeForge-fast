#include "workspace_transaction.hpp"

#include <fcntl.h>
#include <signal.h>
#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include <cerrno>
#include <chrono>
#include <cstdlib>
#include <iostream>
#include <thread>

namespace codeforge {
namespace {

constexpr auto kGitCommandTimeout = std::chrono::seconds(10);

bool write_all(int fd, const char* data, size_t size) {
    size_t written = 0;
    while (written < size) {
        ssize_t n = write(fd, data + written, size - written);
        if (n < 0) {
            if (errno == EINTR) {
                continue;
            }
            return false;
        }
        if (n == 0) {
            return false;
        }
        written += static_cast<size_t>(n);
    }
    return true;
}

void isolate_git_child_env() {
    ::signal(SIGPIPE, SIG_DFL);
    setenv("GIT_CONFIG_NOSYSTEM", "1", 1);
    setenv("GIT_CONFIG_GLOBAL", "/dev/null", 1);
    setenv("GIT_TERMINAL_PROMPT", "0", 1);
}

bool wait_with_timeout(pid_t pid, int& status_out) {
    const auto deadline = std::chrono::steady_clock::now() + kGitCommandTimeout;
    while (true) {
        pid_t r = waitpid(pid, &status_out, WNOHANG);
        if (r == pid) {
            return true;
        }
        if (r < 0) {
            if (errno == EINTR) {
                continue;
            }
            return false;
        }
        if (std::chrono::steady_clock::now() >= deadline) {
            kill(pid, SIGKILL);
            while (waitpid(pid, &status_out, 0) < 0 && errno == EINTR) {
            }
            return false;
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(1));
    }
}

bool execute_git(const std::filesystem::path& /*repo_root*/, char* const args[]) {
    pid_t pid = fork();

    if (pid < 0) {
        std::cerr << "[WorkspaceTransaction] Error: fork() failed\n";
        return false;
    } else if (pid == 0) {
        int devnull = open("/dev/null", O_RDONLY);
        if (devnull >= 0) {
            dup2(devnull, STDIN_FILENO);
            close(devnull);
        } else {
            close(STDIN_FILENO);
        }
        // Never pollute the daemon's NDJSON stdout with git diagnostic messages.
        dup2(STDERR_FILENO, STDOUT_FILENO);
        isolate_git_child_env();
        execvp("git", args);
        _exit(127);
    }

    int status = 0;
    if (!wait_with_timeout(pid, status)) {
        std::cerr << "[WorkspaceTransaction] Git command timed out or waitpid failed\n";
        return false;
    }
    if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
        std::cerr << "[WorkspaceTransaction] Git command failed with exit code "
                  << (WIFEXITED(status) ? WEXITSTATUS(status) : -1) << '\n';
        return false;
    }

    return true;
}

std::string capture_git_head(const std::filesystem::path& repo_root) {
    int pipefd[2];
    if (pipe2(pipefd, O_CLOEXEC) != 0) {
        return {};
    }

    pid_t pid = fork();
    if (pid < 0) {
        close(pipefd[0]);
        close(pipefd[1]);
        return {};
    }

    if (pid == 0) {
        int devnull = open("/dev/null", O_RDONLY);
        if (devnull >= 0) {
            dup2(devnull, STDIN_FILENO);
            close(devnull);
        }
        dup2(pipefd[1], STDOUT_FILENO);
        close(pipefd[0]);
        close(pipefd[1]);
        isolate_git_child_env();

        char* const args[] = {const_cast<char*>("git"),
                              const_cast<char*>("-c"),
                              const_cast<char*>("core.hooksPath=/dev/null"),
                              const_cast<char*>("-c"),
                              const_cast<char*>("core.fsmonitor=false"),
                              const_cast<char*>("-C"),
                              const_cast<char*>(repo_root.c_str()),
                              const_cast<char*>("rev-parse"),
                              const_cast<char*>("--verify"),
                              const_cast<char*>("HEAD"),
                              nullptr};
        execvp("git", args);
        _exit(127);
    }

    close(pipefd[1]);
    std::string out;
    char buf[128];
    ssize_t n = 0;
    while ((n = read(pipefd[0], buf, sizeof(buf))) > 0) {
        if (out.size() < 128) {
            out.append(buf, static_cast<size_t>(n));
        }
    }
    close(pipefd[0]);

    int status = 0;
    if (!wait_with_timeout(pid, status) || !WIFEXITED(status) || WEXITSTATUS(status) != 0) {
        return {};
    }
    while (!out.empty() && (out.back() == '\n' || out.back() == '\r' || out.back() == ' ')) {
        out.pop_back();
    }
    if (out.size() < 7 || out.size() > 64) {
        return {};
    }
    for (unsigned char ch : out) {
        const bool is_hex =
            (ch >= '0' && ch <= '9') || (ch >= 'a' && ch <= 'f') || (ch >= 'A' && ch <= 'F');
        if (!is_hex) {
            return {};
        }
    }
    return out;
}

}  // namespace

WorkspaceTransaction::WorkspaceTransaction(const std::filesystem::path& repo_root,
                                           const std::string& git_patch,
                                           const std::vector<std::string>& banned_paths)
    : repo_root_(repo_root) {
    PatchAnalysis analysis = analyze_unified_patch(git_patch, banned_paths);
    security_status_ = analysis.status;
    touched_files_ = std::move(analysis.touched_files);

    if (security_status_ == PatchSecurityStatus::SAFE) {
        baseline_head_ = capture_git_head(repo_root_);
        needs_reset_ = true;
        if (analysis.is_empty) {
            // Baseline execution: no patch to apply, but keep RAII cleanup active for untracked artifacts.
            patch_applied_ = true;
        } else {
            patch_applied_ = apply_patch(git_patch);
        }
    }
}

WorkspaceTransaction::~WorkspaceTransaction() {
    rollback();
}

bool WorkspaceTransaction::rollback() noexcept {
    if (needs_reset_) {
        needs_reset_ = false;
        reset_ok_ = reset_workspace();
    }
    return reset_ok_;
}

PatchSecurityStatus WorkspaceTransaction::validate_patch_headers(
    const std::string& patch, const std::vector<std::string>& banned_paths) {
    return analyze_unified_patch(patch, banned_paths).status;
}

bool WorkspaceTransaction::apply_patch(const std::string& patch) {
    int pipefd[2];
    if (pipe2(pipefd, O_CLOEXEC) != 0) {
        return false;
    }

    pid_t pid = fork();
    if (pid < 0) {
        close(pipefd[0]);
        close(pipefd[1]);
        return false;
    }

    if (pid == 0) {
        dup2(pipefd[0], STDIN_FILENO);
        dup2(STDERR_FILENO, STDOUT_FILENO);
        close(pipefd[0]);
        close(pipefd[1]);
        isolate_git_child_env();
        char* const args[] = {const_cast<char*>("git"),
                              const_cast<char*>("-c"),
                              const_cast<char*>("core.hooksPath=/dev/null"),
                              const_cast<char*>("-c"),
                              const_cast<char*>("core.fsmonitor=false"),
                              const_cast<char*>("-C"),
                              const_cast<char*>(repo_root_.c_str()),
                              const_cast<char*>("apply"),
                              const_cast<char*>("--whitespace=nowarn"),
                              const_cast<char*>("-"),
                              nullptr};

        execvp("git", args);
        _exit(127);
    }

    close(pipefd[0]);
    const bool wrote_all = write_all(pipefd[1], patch.data(), patch.size());
    close(pipefd[1]);

    int status = 0;
    if (!wait_with_timeout(pid, status)) {
        return false;
    }

    return wrote_all && WIFEXITED(status) && WEXITSTATUS(status) == 0;
}

bool WorkspaceTransaction::reset_workspace() noexcept {
    const std::string& target = baseline_head_.empty() ? std::string("HEAD") : baseline_head_;
    char* const reset_args[] = {const_cast<char*>("git"),
                                const_cast<char*>("-c"),
                                const_cast<char*>("core.hooksPath=/dev/null"),
                                const_cast<char*>("-c"),
                                const_cast<char*>("core.fsmonitor=false"),
                                const_cast<char*>("-C"),
                                const_cast<char*>(repo_root_.c_str()),
                                const_cast<char*>("reset"),
                                const_cast<char*>("--hard"),
                                const_cast<char*>(target.c_str()),
                                nullptr};
    const bool reset_res = execute_git(repo_root_, reset_args);

    char* const clean_args[] = {const_cast<char*>("git"),
                                const_cast<char*>("-c"),
                                const_cast<char*>("core.hooksPath=/dev/null"),
                                const_cast<char*>("-c"),
                                const_cast<char*>("core.fsmonitor=false"),
                                const_cast<char*>("-C"),
                                const_cast<char*>(repo_root_.c_str()),
                                const_cast<char*>("clean"),
                                const_cast<char*>("-ffdx"),
                                const_cast<char*>("-e"),
                                const_cast<char*>(".venv/"),
                                nullptr};
    const bool clean_res = execute_git(repo_root_, clean_args);
    return reset_res && clean_res;
}

}  // namespace codeforge
