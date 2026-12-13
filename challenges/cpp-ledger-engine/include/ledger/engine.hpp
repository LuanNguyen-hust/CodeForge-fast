#pragma once

#include <cstddef>
#include <memory>
#include <optional>
#include <vector>

#include "ledger/errors.hpp"
#include "ledger/journal.hpp"
#include "ledger/metrics.hpp"
#include "ledger/rebalancer.hpp"
#include "ledger/router.hpp"
#include "ledger/shard.hpp"
#include "ledger/snapshot.hpp"
#include "ledger/types.hpp"

namespace ledger {

class LedgerEngine {
public:
    explicit LedgerEngine(std::size_t shard_count = 4);

    bool create_account(const AccountId& id, MoneyCents initial_balance_cents);
    [[nodiscard]] std::optional<MoneyCents> balance_of(const AccountId& id) const;
    [[nodiscard]] ShardId shard_for(const AccountId& id) const noexcept;

    TransferResult transfer(const AccountId& from, const AccountId& to, MoneyCents amount_cents);
    TransferResult execute_batch(const std::vector<TransferLeg>& legs);
    [[nodiscard]] GlobalSnapshot capture_global_snapshot() const;

    [[nodiscard]] std::size_t shard_count() const noexcept { return router_.shard_count(); }
    [[nodiscard]] LedgerShard& shard_at(ShardId id);
    [[nodiscard]] const LedgerShard& shard_at(ShardId id) const;
    [[nodiscard]] const TransferJournal& journal() const noexcept { return journal_; }
    [[nodiscard]] EngineMetricsSnapshot metrics() const noexcept { return metrics_.snapshot(); }

private:
    ShardRouter router_;
    std::vector<std::unique_ptr<LedgerShard>> shards_;
    TransferJournal journal_;
    mutable EngineMetrics metrics_;
    BatchRebalancer rebalancer_;
    SnapshotCoordinator snapshot_coordinator_;
};

}  // namespace ledger
