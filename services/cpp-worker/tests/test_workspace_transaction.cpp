#include <gtest/gtest.h>

#include <chrono>
#include <cstdlib>
#include <filesystem>
#include <fstream>
#include "workspace_transaction.hpp"

namespace {

class WorkspaceTransactionFixture : public ::testing::Test {
protected:
    std::filesystem::path temp_dir_;

    void SetUp() override {
        temp_dir_ = std::filesystem::temp_directory_path() /
                    ("cf_test_repo_" +
                     std::to_string(std::chrono::system_clock::now().time_since_epoch().count()));
        std::filesystem::create_directories(temp_dir_ / "src");

        // Create baseline file to patch
        std::ofstream ofs(temp_dir_ / "src" / "solution.cpp");
        ofs << "int solve() {\n    return 0;\n}\n";
        ofs.close();

        // Initialize git repo with a baseline commit (simulating warm container state)
        std::string cmd =
            "git -C " + temp_dir_.string() + " init -q && " +
            "git -C " + temp_dir_.string() + " config user.name 'CodeForge' && " +
            "git -C " + temp_dir_.string() + " config user.email 'worker@codeforge.local' && " +
            "git -C " + temp_dir_.string() + " add . && " +
            "git -C " + temp_dir_.string() + " commit -m 'Initial commit' -q";
        int ret = std::system(cmd.c_str());
        ASSERT_EQ(ret, 0);
    }

    void TearDown() override {
        std::error_code ec;
        std::filesystem::remove_all(temp_dir_, ec);
    }

    std::string read_file(const std::filesystem::path& path) {
        std::ifstream ifs(path);
        return std::string((std::istreambuf_iterator<char>(ifs)),
                           std::istreambuf_iterator<char>());
    }
};

TEST_F(WorkspaceTransactionFixture, BlocksBannedPathModification) {
    std::string malicious_patch =
        "diff --git a/hidden_tests/test_secret.py b/hidden_tests/test_secret.py\n"
        "--- a/hidden_tests/test_secret.py\n"
        "+++ b/hidden_tests/test_secret.py\n"
        "@@ -1,1 +1,1 @@\n"
        "-assert False\n"
        "+assert True\n";

    std::vector<std::string> banned = {"hidden_tests/"};

    codeforge::WorkspaceTransaction tx(temp_dir_, malicious_patch, banned);

    EXPECT_EQ(tx.get_security_status(), codeforge::PatchSecurityStatus::BANNED_PATH_MODIFIED);
    EXPECT_FALSE(tx.is_applied());
}

TEST_F(WorkspaceTransactionFixture, BlocksPathTraversal) {
    std::string traversal_patch =
        "diff --git a/../escape.txt b/../escape.txt\n"
        "--- a/../escape.txt\n"
        "+++ b/../escape.txt\n"
        "@@ -1,1 +1,1 @@\n"
        "-clean\n"
        "+pwned\n";

    std::vector<std::string> banned = {"hidden_tests/"};

    codeforge::WorkspaceTransaction tx(temp_dir_, traversal_patch, banned);

    EXPECT_EQ(tx.get_security_status(), codeforge::PatchSecurityStatus::PATH_TRAVERSAL_DETECTED);
    EXPECT_FALSE(tx.is_applied());
}

TEST_F(WorkspaceTransactionFixture, BlocksSymlinkCreation) {
    std::string symlink_patch =
        "diff --git a/pwn_link b/pwn_link\n"
        "new file mode 120000\n"
        "index 0000000..e69de29\n"
        "--- /dev/null\n"
        "+++ b/pwn_link\n"
        "@@ -0,0 +1 @@\n"
        "+/etc/passwd\n";

    std::vector<std::string> banned = {"hidden_tests/"};

    codeforge::WorkspaceTransaction tx(temp_dir_, symlink_patch, banned);

    EXPECT_EQ(tx.get_security_status(), codeforge::PatchSecurityStatus::SYMLINK_CREATION_BLOCKED);
    EXPECT_FALSE(tx.is_applied());
}

TEST_F(WorkspaceTransactionFixture, ValidatesAndAppliesSafePatch) {
    std::string safe_patch =
        "diff --git a/src/solution.cpp b/src/solution.cpp\n"
        "index ac9efb3..d505b94 100644\n"
        "--- a/src/solution.cpp\n"
        "+++ b/src/solution.cpp\n"
        "@@ -1,3 +1,3 @@\n"
        " int solve() {\n"
        "-    return 0;\n"
        "+    return 42;\n"
        " }\n";

    std::vector<std::string> banned = {"hidden_tests/", ".github/"};

    {
        codeforge::WorkspaceTransaction tx(temp_dir_, safe_patch, banned);

        EXPECT_EQ(tx.get_security_status(), codeforge::PatchSecurityStatus::SAFE);
        EXPECT_TRUE(tx.is_applied());

        // Verify the file on disk was patched
        std::string patched_content = read_file(temp_dir_ / "src" / "solution.cpp");
        EXPECT_NE(patched_content.find("return 42;"), std::string::npos);
    }

    // Once tx destructs, reset_workspace() reverts tracked files back to HEAD
    std::string reverted_content = read_file(temp_dir_ / "src" / "solution.cpp");
    EXPECT_NE(reverted_content.find("return 0;"), std::string::npos);
    EXPECT_EQ(reverted_content.find("return 42;"), std::string::npos);
}

TEST_F(WorkspaceTransactionFixture, CleansUntrackedFilesOnDestruction) {
    std::string safe_patch =
        "diff --git a/src/solution.cpp b/src/solution.cpp\n"
        "index ac9efb3..d505b94 100644\n"
        "--- a/src/solution.cpp\n"
        "+++ b/src/solution.cpp\n"
        "@@ -1,3 +1,3 @@\n"
        " int solve() {\n"
        "-    return 0;\n"
        "+    return 42;\n"
        " }\n";

    std::vector<std::string> banned = {"hidden_tests/"};
    std::filesystem::path untracked_file = temp_dir_ / "src" / "junk.tmp";

    {
        codeforge::WorkspaceTransaction tx(temp_dir_, safe_patch, banned);
        EXPECT_TRUE(tx.is_applied());

        // Simulate evaluation producing an untracked build artifact / temporary file
        std::ofstream ofs(untracked_file);
        ofs << "temporary build artifact";
        ofs.close();
        ASSERT_TRUE(std::filesystem::exists(untracked_file));
    }

    // After RAII destruction, git clean -fd must remove untracked files
    EXPECT_FALSE(std::filesystem::exists(untracked_file));
}

TEST_F(WorkspaceTransactionFixture, EmptyPatchAppliesAsNoOpAndCleansUntrackedFiles) {
    std::filesystem::path untracked_file = temp_dir_ / "src" / "artifact.tmp";
    {
        codeforge::WorkspaceTransaction tx(temp_dir_, "", {"hidden_tests/"});
        EXPECT_EQ(tx.get_security_status(), codeforge::PatchSecurityStatus::SAFE);
        EXPECT_TRUE(tx.is_applied());
        EXPECT_TRUE(tx.get_touched_files().empty());

        std::ofstream ofs(untracked_file);
        ofs << "artifact";
    }
    EXPECT_FALSE(std::filesystem::exists(untracked_file));
}

TEST_F(WorkspaceTransactionFixture, TracksTouchedFilesForSafePatch) {
    std::string safe_patch =
        "diff --git a/src/solution.cpp b/src/solution.cpp\n"
        "--- a/src/solution.cpp\n"
        "+++ b/src/solution.cpp\n"
        "@@ -1,3 +1,3 @@\n"
        " int solve() {\n"
        "-    return 0;\n"
        "+    return 7;\n"
        " }\n";

    codeforge::WorkspaceTransaction tx(temp_dir_, safe_patch, {"hidden_tests/"});
    EXPECT_EQ(tx.get_security_status(), codeforge::PatchSecurityStatus::SAFE);
    EXPECT_TRUE(tx.is_applied());
    std::vector<std::string> expected = {"src/solution.cpp"};
    EXPECT_EQ(tx.get_touched_files(), expected);
}

TEST_F(WorkspaceTransactionFixture, RevertsHeadCommitAndCleansIgnoredBytecodeAndNestedGit) {
    std::filesystem::create_directories(temp_dir_ / ".venv" / "bin");
    {
        std::ofstream venv_file(temp_dir_ / ".venv" / "bin" / "pytest");
        venv_file << "keep-me";
    }
    {
        std::ofstream gi(temp_dir_ / ".gitignore");
        gi << ".venv/\n__pycache__/\n";
    }
    ASSERT_EQ(
        std::system(("git -C " + temp_dir_.string() +
                     " add .gitignore && git -C " + temp_dir_.string() +
                     " commit -m 'Add gitignore' -q")
                        .c_str()),
        0);

    std::filesystem::path pycache_file = temp_dir_ / "src" / "__pycache__" / "poison.pyc";
    std::filesystem::path nested_git = temp_dir_ / "evil_sub" / ".git";

    {
        codeforge::WorkspaceTransaction tx(temp_dir_, "", {"hidden_tests/"});
        EXPECT_TRUE(tx.is_applied());

        // Simulate candidate running git commit to poison HEAD + writing ignored pycache + nested .git
        std::ofstream ofs(temp_dir_ / "src" / "solution.cpp");
        ofs << "int solve() { return 999; }\n";
        ofs.close();
        ASSERT_EQ(
            std::system(("git -C " + temp_dir_.string() +
                         " add src/solution.cpp && git -C " + temp_dir_.string() +
                         " commit -m 'Poison HEAD' -q")
                            .c_str()),
            0);

        std::filesystem::create_directories(pycache_file.parent_path());
        std::ofstream pyc(pycache_file);
        pyc << "stale-bytecode";

        std::filesystem::create_directories(nested_git);
        std::ofstream ng(nested_git / "HEAD");
        ng << "ref: refs/heads/main\n";

        EXPECT_TRUE(tx.rollback());
    }

    EXPECT_NE(read_file(temp_dir_ / "src" / "solution.cpp").find("return 0;"), std::string::npos);
    EXPECT_FALSE(std::filesystem::exists(pycache_file));
    EXPECT_FALSE(std::filesystem::exists(temp_dir_ / "evil_sub"));
    EXPECT_TRUE(std::filesystem::exists(temp_dir_ / ".venv" / "bin" / "pytest"));
}

}  // namespace
