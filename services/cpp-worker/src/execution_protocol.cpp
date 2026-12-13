#include "execution_protocol.hpp"

namespace codeforge {

std::string_view to_string(ExecutionStatus status) noexcept {
    switch (status) {
        case ExecutionStatus::PASSED:
            return "PASSED";
        case ExecutionStatus::FAILED:
            return "FAILED";
        case ExecutionStatus::COMPILE_ERROR:
            return "COMPILE_ERROR";
        case ExecutionStatus::AST_VIOLATION:
            return "AST_VIOLATION";
        case ExecutionStatus::RUNTIME_ERROR:
            return "RUNTIME_ERROR";
        case ExecutionStatus::TIME_LIMIT_EXCEEDED:
            return "TIME_LIMIT_EXCEEDED";
        case ExecutionStatus::MEMORY_LIMIT_EXCEEDED:
            return "MEMORY_LIMIT_EXCEEDED";
        case ExecutionStatus::SERVER_FAILURE:
            return "SERVER_FAILURE";
    }
    return "SERVER_FAILURE";
}

std::string_view to_string(ExecutionMode mode) noexcept {
    switch (mode) {
        case ExecutionMode::PUBLIC_RUN:
            return "PUBLIC_RUN";
        case ExecutionMode::HIDDEN_SUBMIT:
            return "HIDDEN_SUBMIT";
    }
    return "PUBLIC_RUN";
}

std::optional<ExecutionMode> parse_execution_mode(std::string_view raw) noexcept {
    if (raw == "PUBLIC_RUN") {
        return ExecutionMode::PUBLIC_RUN;
    }
    if (raw == "HIDDEN_SUBMIT") {
        return ExecutionMode::HIDDEN_SUBMIT;
    }
    return std::nullopt;
}

bool is_safe_identifier(std::string_view id) noexcept {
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

bool parse_execution_request(const nlohmann::json& j,
                             ExecutionRequest& out,
                             std::string& error_out) {
    if (!j.is_object()) {
        error_out = "request payload must be a JSON object";
        return false;
    }

    if (!j.contains("challengeId") || !j["challengeId"].is_string()) {
        error_out = "missing or non-string challengeId";
        return false;
    }
    if (!j.contains("sessionId") || !j["sessionId"].is_string()) {
        error_out = "missing or non-string sessionId";
        return false;
    }
    if (!j.contains("gitPatch") || !j["gitPatch"].is_string()) {
        error_out = "missing or non-string gitPatch";
        return false;
    }
    if (!j.contains("executionMode") || !j["executionMode"].is_string()) {
        error_out = "missing or non-string executionMode";
        return false;
    }

    std::string challenge_id = j["challengeId"].get<std::string>();
    std::string session_id = j["sessionId"].get<std::string>();
    if (!is_safe_identifier(challenge_id)) {
        error_out = "invalid challengeId";
        return false;
    }
    if (!is_safe_identifier(session_id)) {
        error_out = "invalid sessionId";
        return false;
    }

    auto mode = parse_execution_mode(j["executionMode"].get<std::string>());
    if (!mode.has_value()) {
        error_out = "invalid executionMode";
        return false;
    }

    ExecutionRequest parsed;
    parsed.challenge_id = std::move(challenge_id);
    parsed.session_id = std::move(session_id);
    parsed.git_patch = j["gitPatch"].get<std::string>();
    parsed.execution_mode = *mode;

    if (j.contains("bannedPaths")) {
        if (!j["bannedPaths"].is_array()) {
            error_out = "bannedPaths must be an array of strings";
            return false;
        }
        for (const auto& item : j["bannedPaths"]) {
            if (!item.is_string()) {
                error_out = "bannedPaths elements must be strings";
                return false;
            }
            parsed.banned_paths.push_back(item.get<std::string>());
        }
    }

    if (j.contains("bannedSymbols")) {
        if (!j["bannedSymbols"].is_array()) {
            error_out = "bannedSymbols must be an array of strings";
            return false;
        }
        for (const auto& item : j["bannedSymbols"]) {
            if (!item.is_string()) {
                error_out = "bannedSymbols elements must be strings";
                return false;
            }
            parsed.banned_symbols.push_back(item.get<std::string>());
        }
    }

    if (j.contains("timeoutMs")) {
        const auto& t = j["timeoutMs"];
        bool valid_pos = (t.is_number_unsigned() && t.get<uint64_t>() > 0) ||
                         (t.is_number_integer() && t.get<int64_t>() > 0);
        if (!valid_pos) {
            error_out = "timeoutMs must be a positive integer";
            return false;
        }
        parsed.timeout_ms = t.get<uint64_t>();
    }

    out = std::move(parsed);
    return true;
}

nlohmann::json serialize_execution_response(const ExecutionResponse& resp) {
    nlohmann::json j = {
        {"status", to_string(resp.status)},
        {"exitCode", resp.exit_code},
        {"stdout", resp.stdout_data},
        {"stderr", resp.stderr_data},
        {"outputTruncated", resp.output_truncated},
        {"peakMemoryKb", resp.peak_memory_kb},
        {"cpuTimeUs", resp.cpu_time_us},
        {"passedCount", resp.passed_count},
        {"failedCount", resp.failed_count},
        {"publicPassedCount", resp.public_passed_count},
        {"publicFailedCount", resp.public_failed_count},
        {"hiddenPassedCount", resp.hidden_passed_count},
        {"hiddenFailedCount", resp.hidden_failed_count},
    };

    if (resp.ast_summary.has_value()) {
        const auto& ast = *resp.ast_summary;
        j["astSummary"] = {
            {"modifiedFunctions", ast.modified_functions},
            {"modifiedClasses", ast.modified_classes},
            {"complexityDelta", ast.complexity_delta},
            {"locDelta", ast.loc_delta},
            {"bannedViolations", ast.banned_violations},
            {"sanitizedDiff", ast.sanitized_diff},
        };
    }

    return j;
}

}  // namespace codeforge
