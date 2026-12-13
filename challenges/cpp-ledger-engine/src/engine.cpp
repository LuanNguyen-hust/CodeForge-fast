#include "ledger/engine.hpp"

#include <mutex>
#include <shared_mutex>
#include <stdexcept>

namespace ledger {

LedgerEngine::LedgerEngine(std::size_t shard_count)
    : router_(shard_count),
      shards_(),
      journal_(),
      metrics_(),
      rebalancer_(router_, shards_, journal_, metrics_),
      snapshot_coordinator_(shards_, journal_, metrics_) {
    shards_.reserve(shard_count);
    for (ShardId i = 0; i < shard_count; ++i) {
        shards_.push_back(std::make_unique<LedgerShard>(i));
    }
}

LedgerShard& LedgerEngine::shard_at(ShardId id) {
    if (id >= shards_.size()) {
        throw std::out_of_range("ShardId out of range");
    }
    return *shards_[id];
}

const LedgerShard& LedgerEngine::shard_at(ShardId id) const {
    if (id >= shards_.size()) {
        throw std::out_of_range("ShardId out of range");
    }
    return *shards_[id];
}

bool LedgerEngine::create_account(const AccountId& id, MoneyCents initial_balance_cents) {
    const ShardId sid = router_.shard_for(id);
    std::unique_lock<std::shared_mutex> lock(shards_[sid]->mutex());
    return shards_[sid]->create_account_unlocked(id, initial_balance_cents);
}

std::optional<MoneyCents> LedgerEngine::balance_of(const AccountId& id) const {
    const ShardId sid = router_.shard_for(id);
    std::shared_lock<std::shared_mutex> lock(shards_[sid]->mutex());
    const Account* acct = shards_[sid]->find_unlocked(id);
    if (acct == nullptr) {
        return std::nullopt;
    }
    return acct->balance_cents();
}

ShardId LedgerEngine::shard_for(const AccountId& id) const noexcept {
    return router_.shard_for(id);
}

TransferResult LedgerEngine::transfer(const AccountId& from,
                                      const AccountId& to,
                                      MoneyCents amount_cents) {
    if (amount_cents <= 0) {
        metrics_.record_transfer_rejected();
        return TransferResult{ErrorCode::INVALID_AMOUNT, 0};
    }
    if (from == to) {
        metrics_.record_transfer_rejected();
        return TransferResult{ErrorCode::SAME_ACCOUNT, 0};
    }

    const ShardId from_id = router_.shard_for(from);
    const ShardId to_id = router_.shard_for(to);

    if (from_id == to_id) {
        std::unique_lock<std::shared_mutex> lock(shards_[from_id]->mutex());
        Account* src = shards_[from_id]->find_unlocked(from);
        Account* dst = shards_[from_id]->find_unlocked(to);
        if (src == nullptr || dst == nullptr) {
            metrics_.record_transfer_rejected();
            return TransferResult{ErrorCode::ACCOUNT_NOT_FOUND, 0};
        }
        if (src->balance_cents() < amount_cents) {
            metrics_.record_transfer_rejected();
            return TransferResult{ErrorCode::INSUFFICIENT_FUNDS, 0};
        }
        src->debit_unchecked(amount_cents);
        dst->credit_unchecked(amount_cents);

        const std::uint64_t seq = journal_.append(from, to, amount_cents);
        metrics_.record_transfer_committed();
        return TransferResult{ErrorCode::OK, seq};
    }

    // Lock source shard first, validate & debit sender, then lock destination shard to credit.
    std::unique_lock<std::shared_mutex> from_lock(shards_[from_id]->mutex());
    Account* src = shards_[from_id]->find_unlocked(from);
    if (src == nullptr) {
        metrics_.record_transfer_rejected();
        return TransferResult{ErrorCode::ACCOUNT_NOT_FOUND, 0};
    }
    if (src->balance_cents() < amount_cents) {
        metrics_.record_transfer_rejected();
        return TransferResult{ErrorCode::INSUFFICIENT_FUNDS, 0};
    }
    src->debit_unchecked(amount_cents);

    std::unique_lock<std::shared_mutex> to_lock(shards_[to_id]->mutex());
    Account* dst = shards_[to_id]->find_unlocked(to);
    if (dst == nullptr) {
        metrics_.record_transfer_rejected();
        return TransferResult{ErrorCode::ACCOUNT_NOT_FOUND, 0};
    }
    dst->credit_unchecked(amount_cents);

    const std::uint64_t seq = journal_.append(from, to, amount_cents);
    metrics_.record_transfer_committed();
    return TransferResult{ErrorCode::OK, seq};
}

TransferResult LedgerEngine::execute_batch(const std::vector<TransferLeg>& legs) {
    return rebalancer_.execute_batch(legs);
}

GlobalSnapshot LedgerEngine::capture_global_snapshot() const {
    return snapshot_coordinator_.capture_global_snapshot();
}

}  // namespace ledger
