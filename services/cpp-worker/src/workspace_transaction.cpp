#include <sys/types.h>
#include <sys/wait.h>
#include <unistd.h>

#include <iostream>
#include <sstream>
#include <workspace_transaction.hpp>

namespace codeforge {
namespace {
bool contain_traversal(const std::filesystem::path& path) {
    if (path.empty())
        return false;

    if (path.is_absolute())
        return true;

    for (const auto& part : path) {
        if (part == "..") {
            return true;
        }
    }

    return false;
}

bool touch_banned_paths(const std::string& path, const std::vector<std::string>& banned_paths) {
    if (path == "")
        return false;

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
    std::string_view remainder = line;
    if (remainder.starts_with("diff --git")) {
        remainder.remove_prefix(11);

        size_t space_pos = remainder.find(' ');
        std::string_view old_f = remainder.substr(0, space_pos);
        std::string_view new_f = remainder.substr(space_pos + 1);
        if (old_f.starts_with("a/"))
            old_f.remove_prefix(2);
        if (new_f.starts_with("b/"))
            new_f.remove_prefix(2);

        return {std::string(old_f), std::string(new_f)};
    } else if (remainder.starts_with("--- a/")) {
        remainder.remove_prefix(6);
        return {std::string(remainder), std::string("")};
    } else if (remainder.starts_with("+++ b/")) {
        remainder.remove_prefix(6);
        return {std::string(""), std::string(remainder)};
    }

    return {};
}

bool execute_git(const std::filesystem::path& repo_root, char* const args[]) {
    pid_t pid = fork();

    if (pid < 0) {
        std::cerr << "[WorkspaceTransaction] Error: fork() failed\n";
        return false;
    } else if (pid == 0) {
        execvp("git", args);
        _exit(127);
    }

    int status = 0;
    waitpid(pid, &status, 0);
    if (!WIFEXITED(status) || WEXITSTATUS(status) != 0) {
        std::cerr << "[WorkspaceTransaction] Git command failed with exit code "
                  << WEXITSTATUS(status) << '\n';
        return false;
    }

    return true;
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
        std::string_view sv(line);
        if (sv.starts_with("diff --git") || sv.starts_with("--- a/") || sv.starts_with("+++ b/")) {
            auto [old_f, new_f] = extract_paths(std::string_view(line));

            if (contain_traversal(old_f) || contain_traversal(new_f)) {
                return PatchSecurityStatus::PATH_TRAVERSAL_DETECTED;
            }

            if (touch_banned_paths(old_f, banned_paths) ||
                touch_banned_paths(new_f, banned_paths)) {
                return PatchSecurityStatus::BANNED_PATH_MODIFIED;
            }
        }
        // find mode of git patch
        if (line == "new file mode 120000") {
            return PatchSecurityStatus::SYMLINK_CREATION_BLOCKED;
        }
    }
    return PatchSecurityStatus::SAFE;
}

bool WorkspaceTransaction::apply_patch(const std::string& patch) {
    int pipefd[2];
    int result = pipe(pipefd);

    if (result == 0) {
        pid_t pid = fork();

        if (pid < 0) {
            close(pipefd[0]);
            close(pipefd[1]);
            return false;
        } else if (pid == 0) {
            dup2(pipefd[0], STDIN_FILENO);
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
        } else {
            write(pipefd[1], patch.data(), patch.size());
            close(pipefd[1]);
            close(pipefd[0]);

            int status = 0;
            waitpid(pid, &status, 0);

            if (WIFEXITED(status) && WEXITSTATUS(status) == 0) {
                return true;
            }
        }
    }

    return false;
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
    char* const clean_args[] = {
        const_cast<char*>("git"),   const_cast<char*>("-C"),  const_cast<char*>(repo_root_.c_str()),
        const_cast<char*>("clean"), const_cast<char*>("-fd"), nullptr};
    execute_git(repo_root_, clean_args);
}
}  // namespace codeforge
