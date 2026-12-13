#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace ledger {

using AccountId = std::string;
using ShardId = std::size_t;
using MoneyCents = std::int64_t;

struct TransferLeg {
    AccountId from;
    AccountId to;
    MoneyCents amount_cents{0};
};

struct JournalEntry {
    std::uint64_t sequence{0};
    AccountId from;
    AccountId to;
    MoneyCents amount_cents{0};
};

struct GlobalSnapshot {
    MoneyCents total_balance_cents{0};
    std::size_t account_count{0};
    std::uint64_t journal_entries{0};
};

}  // namespace ledger
