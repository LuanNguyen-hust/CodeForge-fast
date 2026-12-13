#include "ledger/shard.hpp"

namespace ledger {

LedgerShard::LedgerShard(ShardId id) : id_(id) {}

bool LedgerShard::create_account_unlocked(const AccountId& id, MoneyCents initial_balance_cents) {
    if (initial_balance_cents < 0) {
        return false;
    }
    auto [_, inserted] = accounts_.try_emplace(id, id, initial_balance_cents);
    return inserted;
}

Account* LedgerShard::find_unlocked(const AccountId& id) noexcept {
    auto it = accounts_.find(id);
    if (it == accounts_.end()) {
        return nullptr;
    }
    return &it->second;
}

const Account* LedgerShard::find_unlocked(const AccountId& id) const noexcept {
    auto it = accounts_.find(id);
    if (it == accounts_.end()) {
        return nullptr;
    }
    return &it->second;
}

MoneyCents LedgerShard::total_balance_unlocked() const noexcept {
    MoneyCents total = 0;
    for (const auto& [_, account] : accounts_) {
        total += account.balance_cents();
    }
    return total;
}

std::size_t LedgerShard::account_count_unlocked() const noexcept {
    return accounts_.size();
}

}  // namespace ledger
