#pragma once

#include <shared_mutex>
#include <unordered_map>

#include "ledger/account.hpp"
#include "ledger/types.hpp"

namespace ledger {

class LedgerShard {
public:
    explicit LedgerShard(ShardId id);

    LedgerShard(const LedgerShard&) = delete;
    LedgerShard& operator=(const LedgerShard&) = delete;

    [[nodiscard]] ShardId id() const noexcept { return id_; }
    [[nodiscard]] std::shared_mutex& mutex() noexcept { return mutex_; }
    [[nodiscard]] const std::shared_mutex& mutex() const noexcept { return mutex_; }

    // Caller must hold unique_lock on mutex() for mutating methods,
    // and shared_lock or unique_lock for const read methods.
    bool create_account_unlocked(const AccountId& id, MoneyCents initial_balance_cents);
    [[nodiscard]] Account* find_unlocked(const AccountId& id) noexcept;
    [[nodiscard]] const Account* find_unlocked(const AccountId& id) const noexcept;
    [[nodiscard]] MoneyCents total_balance_unlocked() const noexcept;
    [[nodiscard]] std::size_t account_count_unlocked() const noexcept;

private:
    ShardId id_;
    mutable std::shared_mutex mutex_;
    std::unordered_map<AccountId, Account> accounts_;
};

}  // namespace ledger
