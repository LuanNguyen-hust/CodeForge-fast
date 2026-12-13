#pragma once

#include <cstddef>
#include <cstdint>
#include <mutex>
#include <vector>

#include "ledger/types.hpp"

namespace ledger {

class TransferJournal {
public:
    std::uint64_t append(const AccountId& from, const AccountId& to, MoneyCents amount_cents);
    [[nodiscard]] std::size_t size() const;
    [[nodiscard]] std::vector<JournalEntry> entries() const;

private:
    mutable std::mutex mutex_;
    std::uint64_t next_seq_{1};
    std::vector<JournalEntry> entries_;
};

}  // namespace ledger
