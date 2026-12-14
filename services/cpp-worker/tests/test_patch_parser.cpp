#include <gtest/gtest.h>

#include <string>
#include <vector>

#include "patch_parser.hpp"

namespace {

using codeforge::PatchAnalysis;
using codeforge::PatchSecurityStatus;
using codeforge::analyze_unified_patch;

TEST(PatchParserTest, EmptyAndWhitespacePatchesAreMarkedEmptyAndSafe) {
    const std::vector<std::string> banned = {"hidden_tests/", ".git/"};

    PatchAnalysis empty_res = analyze_unified_patch("", banned);
    EXPECT_EQ(empty_res.status, PatchSecurityStatus::SAFE);
    EXPECT_TRUE(empty_res.is_empty);
    EXPECT_TRUE(empty_res.touched_files.empty());

    PatchAnalysis ws_res = analyze_unified_patch("   \n\t\r\n", banned);
    EXPECT_EQ(ws_res.status, PatchSecurityStatus::SAFE);
    EXPECT_TRUE(ws_res.is_empty);
    EXPECT_TRUE(ws_res.touched_files.empty());
}

TEST(PatchParserTest, BlocksHeaderlessPathTraversalAndAbsolutePaths) {
    const std::vector<std::string> banned = {"hidden_tests/"};

    std::string headerless_traversal =
        "--- a/src/ok.py\n"
        "+++ b/../../etc/cron.d/pwn\n"
        "@@ -1 +1 @@\n"
        "-a\n+b\n";
    EXPECT_EQ(analyze_unified_patch(headerless_traversal, banned).status,
              PatchSecurityStatus::PATH_TRAVERSAL_DETECTED);

    std::string absolute_target =
        "--- /etc/passwd\n"
        "+++ /etc/passwd\n"
        "@@ -1 +1 @@\n"
        "-root\n+pwn\n";
    EXPECT_EQ(analyze_unified_patch(absolute_target, banned).status,
              PatchSecurityStatus::PATH_TRAVERSAL_DETECTED);
}

TEST(PatchParserTest, BlocksDotSlashPrefixBypassAgainstBannedPaths) {
    const std::vector<std::string> banned = {"hidden_tests/", ".git/"};

    std::string dot_slash_patch =
        "diff --git a/./hidden_tests/test_pool.py b/./hidden_tests/test_pool.py\n"
        "--- a/./hidden_tests/test_pool.py\n"
        "+++ b/./hidden_tests/test_pool.py\n"
        "@@ -1 +1 @@\n"
        "-assert False\n+assert True\n";

    EXPECT_EQ(analyze_unified_patch(dot_slash_patch, banned).status,
              PatchSecurityStatus::BANNED_PATH_MODIFIED);

    std::string nested_dot_patch =
        "--- a/src/../hidden_tests/test_pool.py\n"
        "+++ b/src/../hidden_tests/test_pool.py\n"
        "@@ -1 +1 @@\n"
        "-assert False\n+assert True\n";
    // Contains '..' so it must be caught before/as traversal
    EXPECT_EQ(analyze_unified_patch(nested_dot_patch, banned).status,
              PatchSecurityStatus::PATH_TRAVERSAL_DETECTED);
}

TEST(PatchParserTest, BlocksRenameAndCopyIntoBannedPaths) {
    const std::vector<std::string> banned = {"hidden_tests/"};

    std::string rename_patch =
        "diff --git a/src/helper.py b/hidden_tests/test_override.py\n"
        "similarity index 100%\n"
        "rename from src/helper.py\n"
        "rename to hidden_tests/test_override.py\n";

    EXPECT_EQ(analyze_unified_patch(rename_patch, banned).status,
              PatchSecurityStatus::BANNED_PATH_MODIFIED);

    std::string copy_patch =
        "diff --git a/src/helper.py b/src/helper2.py\n"
        "copy from src/helper.py\n"
        "copy to hidden_tests/injected.py\n";

    EXPECT_EQ(analyze_unified_patch(copy_patch, banned).status,
              PatchSecurityStatus::BANNED_PATH_MODIFIED);
}

TEST(PatchParserTest, BlocksNewAndExistingSymlinkModes) {
    const std::vector<std::string> banned = {"hidden_tests/"};

    std::string new_symlink =
        "diff --git a/link b/link\n"
        "new file mode 120000\n"
        "--- /dev/null\n"
        "+++ b/link\n"
        "@@ -0,0 +1 @@\n"
        "+/etc/shadow\n";
    EXPECT_EQ(analyze_unified_patch(new_symlink, banned).status,
              PatchSecurityStatus::SYMLINK_CREATION_BLOCKED);

    std::string mode_change_symlink =
        "diff --git a/src/a.py b/src/a.py\n"
        "old mode 100644\n"
        "new mode 120000\n";
    EXPECT_EQ(analyze_unified_patch(mode_change_symlink, banned).status,
              PatchSecurityStatus::SYMLINK_CREATION_BLOCKED);
}

TEST(PatchParserTest, RejectsMalformedDiffGitHeader) {
    const std::vector<std::string> banned = {"hidden_tests/"};

    std::string malformed =
        "diff --git a/only_one_path\n"
        "--- a/only_one_path\n"
        "+++ b/only_one_path\n";

    EXPECT_EQ(analyze_unified_patch(malformed, banned).status,
              PatchSecurityStatus::MALFORMED_DIFF_HEADER);
}

TEST(PatchParserTest, AllowsDevNullForCreatedAndDeletedFilesAndStripsTimestamps) {
    const std::vector<std::string> banned = {"hidden_tests/"};

    std::string create_and_delete =
        "diff --git a/src/new_mod.py b/src/new_mod.py\n"
        "new file mode 100644\n"
        "--- /dev/null\t2026-01-01 00:00:00 +0000\n"
        "+++ b/src/new_mod.py\t2026-01-01 00:00:00 +0000\n"
        "@@ -0,0 +1 @@\n"
        "+def added(): return 1\n"
        "diff --git a/src/old_mod.py b/src/old_mod.py\n"
        "deleted file mode 100644\n"
        "--- a/src/old_mod.py\r\n"
        "+++ /dev/null\r\n"
        "@@ -1 +0,0 @@\n"
        "-def removed(): return 0\n";

    PatchAnalysis res = analyze_unified_patch(create_and_delete, banned);
    EXPECT_EQ(res.status, PatchSecurityStatus::SAFE);
    EXPECT_FALSE(res.is_empty);
    std::vector<std::string> expected = {"src/new_mod.py", "src/old_mod.py"};
    EXPECT_EQ(res.touched_files, expected);
}

TEST(PatchParserTest, DeduplicatesAndSortsMultiFileTouchedPaths) {
    const std::vector<std::string> banned = {"hidden_tests/"};

    std::string multi_patch =
        "--- a/src/zeta.py\n"
        "+++ b/src/zeta.py\n"
        "@@ -1 +1 @@\n"
        "-a\n+b\n"
        "--- a/src/alpha.py\n"
        "+++ b/src/alpha.py\n"
        "@@ -1 +1 @@\n"
        "-c\n+d\n";

    PatchAnalysis res = analyze_unified_patch(multi_patch, banned);
    EXPECT_EQ(res.status, PatchSecurityStatus::SAFE);
    std::vector<std::string> expected = {"src/alpha.py", "src/zeta.py"};
    EXPECT_EQ(res.touched_files, expected);
}

TEST(PatchParserTest, RejectsQuotedPathsArbitraryPrefixesOctalSymlinksAndBinaryPatches) {
    const std::vector<std::string> banned = {"hidden_tests/", ".git/", "CMakeLists.txt"};

    std::string quoted_bypass =
        "diff --git \"a/hidden_tests/test_pool.py\" \"b/hidden_tests/test_pool.py\"\n"
        "--- \"a/hidden_tests/test_pool.py\"\n"
        "+++ \"b/hidden_tests/test_pool.py\"\n"
        "@@ -1 +1 @@\n-a\n+b\n";
    EXPECT_EQ(analyze_unified_patch(quoted_bypass, banned).status,
              PatchSecurityStatus::MALFORMED_DIFF_HEADER);

    std::string custom_prefix =
        "diff --git x/hidden_tests/test_pool.py y/hidden_tests/test_pool.py\n"
        "--- x/hidden_tests/test_pool.py\n"
        "+++ y/hidden_tests/test_pool.py\n"
        "@@ -1 +1 @@\n-a\n+b\n";
    EXPECT_EQ(analyze_unified_patch(custom_prefix, banned).status,
              PatchSecurityStatus::MALFORMED_DIFF_HEADER);

    std::string octal_symlink =
        "diff --git a/link b/link\n"
        "new file mode 0120777\n"
        "--- /dev/null\n"
        "+++ b/link\n"
        "@@ -0,0 +1 @@\n+/etc/passwd\n";
    EXPECT_EQ(analyze_unified_patch(octal_symlink, banned).status,
              PatchSecurityStatus::SYMLINK_CREATION_BLOCKED);

    std::string gitlink_submodule =
        "diff --git a/sub b/sub\n"
        "new file mode 160000\n"
        "--- /dev/null\n"
        "+++ b/sub\n"
        "@@ -0,0 +1 @@\n+Subproject commit deadbeef\n";
    EXPECT_EQ(analyze_unified_patch(gitlink_submodule, banned).status,
              PatchSecurityStatus::MALFORMED_DIFF_HEADER);

    std::string binary_patch =
        "diff --git a/src/bin.dat b/src/bin.dat\n"
        "GIT binary patch\n"
        "literal 4\nLcmZQ%;@5-00000\n";
    EXPECT_EQ(analyze_unified_patch(binary_patch, banned).status,
              PatchSecurityStatus::MALFORMED_DIFF_HEADER);

    // Component-boundary check: banning CMakeLists.txt must not block CMakeLists.txt.bak.
    std::string sibling_file =
        "diff --git a/CMakeLists.txt.bak b/CMakeLists.txt.bak\n"
        "--- a/CMakeLists.txt.bak\n"
        "+++ b/CMakeLists.txt.bak\n"
        "@@ -1 +1 @@\n-a\n+b\n";
    EXPECT_EQ(analyze_unified_patch(sibling_file, banned).status,
              PatchSecurityStatus::SAFE);
}

}  // namespace
