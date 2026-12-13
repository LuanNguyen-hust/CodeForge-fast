#include <gtest/gtest.h>

#include <nlohmann/json.hpp>
#include <string>

#include "execution_protocol.hpp"

namespace {

using codeforge::AstDiffSummary;
using codeforge::ExecutionMode;
using codeforge::ExecutionRequest;
using codeforge::ExecutionResponse;
using codeforge::ExecutionStatus;
using codeforge::is_safe_identifier;
using codeforge::parse_execution_request;
using codeforge::serialize_execution_response;
using codeforge::to_string;

TEST(ExecutionProtocolTest, ValidatesSafeIdentifiers) {
    EXPECT_TRUE(is_safe_identifier("py-order-leak"));
    EXPECT_TRUE(is_safe_identifier("sess_123_ABC-xyz"));

    EXPECT_FALSE(is_safe_identifier(""));
    EXPECT_FALSE(is_safe_identifier("../escape"));
    EXPECT_FALSE(is_safe_identifier("a/b"));
    EXPECT_FALSE(is_safe_identifier("a b"));
    EXPECT_FALSE(is_safe_identifier(std::string(129, 'a')));
}

TEST(ExecutionProtocolTest, ParsesValidExecutionRequest) {
    nlohmann::json j = {
        {"challengeId", "py-order-leak"},
        {"sessionId", "sess-001"},
        {"gitPatch", "--- a/src/a.py\n+++ b/src/a.py\n"},
        {"executionMode", "HIDDEN_SUBMIT"},
        {"bannedPaths", {"hidden_tests/", ".git/"}},
        {"bannedSymbols", {"os.system"}},
        {"timeoutMs", 4500},
    };

    ExecutionRequest req;
    std::string err;
    ASSERT_TRUE(parse_execution_request(j, req, err)) << err;
    EXPECT_EQ(req.challenge_id, "py-order-leak");
    EXPECT_EQ(req.session_id, "sess-001");
    EXPECT_EQ(req.execution_mode, ExecutionMode::HIDDEN_SUBMIT);
    EXPECT_EQ(req.banned_paths, (std::vector<std::string>{"hidden_tests/", ".git/"}));
    EXPECT_EQ(req.banned_symbols, (std::vector<std::string>{"os.system"}));
    ASSERT_TRUE(req.timeout_ms.has_value());
    EXPECT_EQ(*req.timeout_ms, 4500ULL);
}

TEST(ExecutionProtocolTest, RejectsInvalidRequestsAndTraversalIds) {
    ExecutionRequest req;
    std::string err;

    EXPECT_FALSE(parse_execution_request(nlohmann::json::array(), req, err));
    EXPECT_FALSE(parse_execution_request(
        {{"challengeId", "../etc"}, {"sessionId", "s1"}, {"gitPatch", ""}, {"executionMode", "PUBLIC_RUN"}},
        req, err));
    EXPECT_FALSE(parse_execution_request(
        {{"challengeId", "py-order-leak"}, {"sessionId", "bad/id"}, {"gitPatch", ""}, {"executionMode", "PUBLIC_RUN"}},
        req, err));
    EXPECT_FALSE(parse_execution_request(
        {{"challengeId", "py-order-leak"}, {"sessionId", "s1"}, {"gitPatch", ""}, {"executionMode", "INVALID_MODE"}},
        req, err));
    EXPECT_FALSE(parse_execution_request(
        {{"challengeId", "py-order-leak"}, {"sessionId", "s1"}, {"gitPatch", 123}, {"executionMode", "PUBLIC_RUN"}},
        req, err));
}

TEST(ExecutionProtocolTest, SerializesExactCamelCaseContractMatchingSharedTypes) {
    AstDiffSummary ast;
    ast.modified_functions = {"OrderService.process_order"};
    ast.modified_classes = {"OrderService"};
    ast.complexity_delta = 1;
    ast.loc_delta = 2;
    ast.banned_violations = {};
    ast.sanitized_diff = "@@ -1 +1 @@\n";

    ExecutionResponse resp;
    resp.status = ExecutionStatus::PASSED;
    resp.exit_code = 0;
    resp.stdout_data = "1 passed";
    resp.stderr_data = "";
    resp.output_truncated = false;
    resp.peak_memory_kb = 4096;
    resp.cpu_time_us = 12345;
    resp.passed_count = 3;
    resp.failed_count = 1;
    resp.public_passed_count = 2;
    resp.public_failed_count = 0;
    resp.hidden_passed_count = 1;
    resp.hidden_failed_count = 1;
    resp.ast_summary = ast;

    nlohmann::json j = serialize_execution_response(resp);
    EXPECT_EQ(j.at("status"), "PASSED");
    EXPECT_EQ(j.at("exitCode"), 0);
    EXPECT_EQ(j.at("stdout"), "1 passed");
    EXPECT_EQ(j.at("stderr"), "");
    EXPECT_EQ(j.at("outputTruncated"), false);
    EXPECT_EQ(j.at("peakMemoryKb"), 4096);
    EXPECT_EQ(j.at("cpuTimeUs"), 12345);
    EXPECT_EQ(j.at("passedCount"), 3);
    EXPECT_EQ(j.at("failedCount"), 1);
    EXPECT_EQ(j.at("publicPassedCount"), 2);
    EXPECT_EQ(j.at("publicFailedCount"), 0);
    EXPECT_EQ(j.at("hiddenPassedCount"), 1);
    EXPECT_EQ(j.at("hiddenFailedCount"), 1);
    ASSERT_TRUE(j.contains("astSummary"));
    EXPECT_EQ(j["astSummary"].at("modifiedFunctions"), nlohmann::json::array({"OrderService.process_order"}));
    EXPECT_EQ(j["astSummary"].at("modifiedClasses"), nlohmann::json::array({"OrderService"}));
    EXPECT_EQ(j["astSummary"].at("complexityDelta"), 1);
    EXPECT_EQ(j["astSummary"].at("locDelta"), 2);
    EXPECT_EQ(j["astSummary"].at("bannedViolations"), nlohmann::json::array());
    EXPECT_EQ(j["astSummary"].at("sanitizedDiff"), "@@ -1 +1 @@\n");

    EXPECT_EQ(to_string(ExecutionStatus::AST_VIOLATION), "AST_VIOLATION");
    EXPECT_EQ(to_string(ExecutionStatus::TIME_LIMIT_EXCEEDED), "TIME_LIMIT_EXCEEDED");
    EXPECT_EQ(to_string(ExecutionStatus::MEMORY_LIMIT_EXCEEDED), "MEMORY_LIMIT_EXCEEDED");
}

}  // namespace
