#pragma once

#include <cstdint>
#include <nlohmann/json.hpp>
#include <optional>
#include <string>
#include <string_view>
#include <vector>

#include "ast_differ.hpp"

namespace codeforge {

enum class ExecutionStatus {
    PASSED,
    FAILED,
    COMPILE_ERROR,
    AST_VIOLATION,
    RUNTIME_ERROR,
    TIME_LIMIT_EXCEEDED,
    MEMORY_LIMIT_EXCEEDED,
    SERVER_FAILURE
};

enum class ExecutionMode {
    PUBLIC_RUN,
    HIDDEN_SUBMIT
};

struct ExecutionRequest {
    std::string challenge_id;
    std::string session_id;
    std::string git_patch;
    ExecutionMode execution_mode{ExecutionMode::PUBLIC_RUN};
    std::vector<std::string> banned_paths;
    std::vector<std::string> banned_symbols;
    std::optional<uint64_t> timeout_ms;
};

struct ExecutionResponse {
    ExecutionStatus status{ExecutionStatus::SERVER_FAILURE};
    int exit_code{-1};
    std::string stdout_data;
    std::string stderr_data;
    bool output_truncated{false};
    uint64_t peak_memory_kb{0};
    uint64_t cpu_time_us{0};
    int passed_count{0};
    int failed_count{0};
    int public_passed_count{0};
    int public_failed_count{0};
    int hidden_passed_count{0};
    int hidden_failed_count{0};
    std::optional<AstDiffSummary> ast_summary;
};

[[nodiscard]] std::string_view to_string(ExecutionStatus status) noexcept;
[[nodiscard]] std::string_view to_string(ExecutionMode mode) noexcept;
[[nodiscard]] std::optional<ExecutionMode> parse_execution_mode(std::string_view raw) noexcept;

// Safe identifier check: non-empty, <= 128 chars, strictly [a-zA-Z0-9_-].
[[nodiscard]] bool is_safe_identifier(std::string_view id) noexcept;

[[nodiscard]] bool parse_execution_request(
    const nlohmann::json& j,
    ExecutionRequest& out,
    std::string& error_out
);

[[nodiscard]] nlohmann::json serialize_execution_response(const ExecutionResponse& resp);

}  // namespace codeforge
