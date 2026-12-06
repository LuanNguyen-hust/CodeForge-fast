#include "workspace_transaction.hpp"

#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include <cerrno>
#include <iostream>

namespace codeforge {
namespace {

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

bool execute_git(const std::filesystem::path& /*repo_root*/, char* const args[]) {
    pid_t pid = fork();

    if (pid < 0) {
        std::cerr << "[WorkspaceTransaction] Error: fork() failed\n";
        return false;
    } else if (pid == 0) {
        // Never pollute the daemon's NDJSON stdout with git diagnostic messages.
        dup2(STDERR_FILENO, STDOUT_FILENO);
        execvp("git", args);
        _exit(127);
    }

    int status = 0;
    while (waitpid(pid, &status, 0) < 0) {
        if (errno == EINTR) {
            continue;
        }
        return false;
    }
    if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
        std::cerr << "[WorkspaceTransaction] Git command failed with exit code "
                  << (WIFEXITED(status) ? WEXITSTATUS(status) : -1) << '\n';
        return false;
    }

    return true;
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
        if (analysis.is_empty) {
            // Baseline execution: no patch to apply, but keep RAII cleanup active for untracked artifacts.
            patch_applied_ = true;
        } else {
            patch_applied_ = apply_patch(git_patch);
        }
    }
}

WorkspaceTransaction::~WorkspaceTransaction() {
    if (patch_applied_) {
        reset_workspace();
    }
}

PatchSecurityStatus WorkspaceTransaction::validate_patch_headers(
    const std::string& patch, const std::vector<std::string>& banned_paths) {
    return analyze_unified_patch(patch, banned_paths).status;
}

bool WorkspaceTransaction::apply_patch(const std::string& patch) {
    int pipefd[2];
    if (pipe(pipefd) != 0) {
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
        char* const args[] = {const_cast<char*>("git"),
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
    while (waitpid(pid, &status, 0) < 0) {
        if (errno == EINTR) {
            continue;
        }
        return false;
    }

    return wrote_all && WIFEXITED(status) && WEXITSTATUS(status) == 0;
}

void WorkspaceTransaction::reset_workspace() {
    char* const reset_args[] = {const_cast<char*>("git"),
                                const_cast<char*>("-C"),
                                const_cast<char*>(repo_root_.c_str()),
                                const_cast<char*>("reset"),
                                const_cast<char*>("--hard"),
                                const_cast<char*>("HEAD"),
                                nullptr};
    execute_git(repo_root_, reset_args);

    char* const clean_args[] = {const_cast<char*>("git"),
                                const_cast<char*>("-C"),
                                const_cast<char*>(repo_root_.c_str()),
                                const_cast<char*>("clean"),
                                const_cast<char*>("-fd"),
                                nullptr};
    execute_git(repo_root_, clean_args);
}

}  // namespace codeforge
