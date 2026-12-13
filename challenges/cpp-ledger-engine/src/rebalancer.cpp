#include "ledger/rebalancer.hpp"

#include <mutex>

namespace ledger {

BatchRebalancer::BatchRebalancer(const ShardRouter& router,
                                 std::vector<std::unique_ptr<LedgerShard>>& shards,
                                 TransferJournal& journal,
                                 EngineMetrics& metrics)
    : router_(router), shards_(shards), journal_(journal), metrics_(metrics) {}

TransferResult BatchRebalancer::execute_batch(const std::vector<TransferLeg>& legs) {
    if (legs.empty()) {
        metrics_.record_batch_rejected();
        return TransferResult{ErrorCode::EMPTY_BATCH, 0};
    }

    std::uint64_t last_seq = 0;
    for (const auto& leg : legs) {
        if (leg.amount_cents <= 0) {
            metrics_.record_batch_rejected();
            return TransferResult{ErrorCode::INVALID_AMOUNT, 0};
        }
        if (leg.from == leg.to) {
            metrics_.record_batch_rejected();
            return TransferResult{ErrorCode::SAME_ACCOUNT, 0};
        }

        const ShardId from_id = router_.shard_for(leg.from);
        const ShardId to_id = router_.shard_for(leg.to);

        if (from_id == to_id) {
            std::unique_lock<std::shared_mutex> lock(shards_[from_id]->mutex());
            Account* src = shards_[from_id]->find_unlocked(leg.from);
            Account* dst = shards_[from_id]->find_unlocked(leg.to);
            if (src == nullptr || dst == nullptr) {
                metrics_.record_batch_rejected();
                return TransferResult{ErrorCode::ACCOUNT_NOT_FOUND, 0};
            }
            if (src->balance_cents() < leg.amount_cents) {
                metrics_.record_batch_rejected();
                return TransferResult{ErrorCode::INSUFFICIENT_FUNDS, 0};
            }
            src->debit_unchecked(leg.amount_cents);
            dst->credit_unchecked(leg.amount_cents);
            last_seq = journal_.append(leg.from, leg.to, leg.amount_cents);
        } else {
            std::unique_lock<std::shared_mutex> from_lock(shards_[from_id]->mutex());
            std::unique_lock<std::shared_mutex> to_lock(shards_[to_id]->mutex());
            Account* src = shards_[from_id]->find_unlocked(leg.from);
            Account* dst = shards_[to_id]->find_unlocked(leg.to);
            if (src == nullptr || dst == nullptr) {
                metrics_.record_batch_rejected();
                return TransferResult{ErrorCode::ACCOUNT_NOT_FOUND, 0};
            }
            if (src->balance_cents() < leg.amount_cents) {
                metrics_.record_batch_rejected();
                return TransferResult{ErrorCode::INSUFFICIENT_FUNDS, 0};
            }
            src->debit_unchecked(leg.amount_cents);
            dst->credit_unchecked(leg.amount_cents);
            last_seq = journal_.append(leg.from, leg.to, leg.amount_cents);
        }
    }

    metrics_.record_batch_committed();
    return TransferResult{ErrorCode::OK, last_seq};
}

}  // namespace ledger
