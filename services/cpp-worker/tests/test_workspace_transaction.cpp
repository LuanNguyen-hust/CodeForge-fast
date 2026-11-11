#include <gtest/gtest.h>
#include "workspace_transaction.hpp"

TEST(WorkspaceTransactionTest, BlocksBannedPathModification) {
    std::filesystem::path temp_dir = std::filesystem::temp_directory_path() / "test_repo";
    std::filesystem::create_directories(temp_dir);

    std::string malicious_patch = 
        "--- a/hidden_tests/test_secret.py\n"
        "+++ b/hidden_tests/test_secret.py\n"
        "@@ -1,1 +1,1 @@\n"
        "-assert False\n"
        "+assert True\n";

    std::vector<std::string> banned = {"hidden_tests/"};

    // Instantiate your Zone A transaction
    codeforge::WorkspaceTransaction tx(temp_dir, malicious_patch, banned);

    // Expect security check to reject banned path
    EXPECT_EQ(tx.get_security_status(), codeforge::PatchSecurityStatus::BANNED_PATH_MODIFIED);
    EXPECT_FALSE(tx.is_applied());

    std::filesystem::remove_all(temp_dir);
}