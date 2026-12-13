#pragma once

#include <cstdint>
#include <string_view>

namespace ledger {

enum class ErrorCode {
    OK = 0,
    INVALID_AMOUNT,
    SAME_ACCOUNT,
    ACCOUNT_NOT_FOUND,
    INSUFFICIENT_FUNDS,
    EMPTY_BATCH,
};

struct TransferResult {
    ErrorCode code{ErrorCode::OK};
    std::uint64_t journal_sequence{0};

    [[nodiscard]] bool ok() const noexcept { return code == ErrorCode::OK; }
};

[[nodiscard]] constexpr std::string_view to_string(ErrorCode code) noexcept {
    switch (code) {
        case ErrorCode::OK:
            return "OK";
        case ErrorCode::INVALID_AMOUNT:
            return "INVALID_AMOUNT";
        case ErrorCode::SAME_ACCOUNT:
            return "SAME_ACCOUNT";
        case ErrorCode::ACCOUNT_NOT_FOUND:
            return "ACCOUNT_NOT_FOUND";
        case ErrorCode::INSUFFICIENT_FUNDS:
            return "INSUFFICIENT_FUNDS";
        case ErrorCode::EMPTY_BATCH:
            return "EMPTY_BATCH";
    }
    return "UNKNOWN";
}

}  // namespace ledger
