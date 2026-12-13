#include "ledger/snapshot.hpp"

#include <shared_mutex>

namespace ledger {

SnapshotCoordinator::SnapshotCoordinator(const std::vector<std::unique_ptr<LedgerShard>>& shards,
                                         const TransferJournal& journal,
                                         EngineMetrics& metrics)
    : shards_(shards), journal_(journal), metrics_(metrics) {}

GlobalSnapshot SnapshotCoordinator::capture_global_snapshot() const {
    GlobalSnapshot snap;

    for (const auto& shard : shards_) {
        std::shared_lock<std::shared_mutex> lock(shard->mutex());
        snap.total_balance_cents += shard->total_balance_unlocked();
        snap.account_count += shard->account_count_unlocked();
    }

    snap.journal_entries = static_cast<std::uint64_t>(journal_.size());
    metrics_.record_snapshot_captured();
    return snap;
}

}  // namespace ledger
