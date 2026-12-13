#pragma once

#include <memory>
#include <vector>

#include "ledger/journal.hpp"
#include "ledger/metrics.hpp"
#include "ledger/shard.hpp"
#include "ledger/types.hpp"

namespace ledger {

class SnapshotCoordinator {
public:
    SnapshotCoordinator(const std::vector<std::unique_ptr<LedgerShard>>& shards,
                        const TransferJournal& journal,
                        EngineMetrics& metrics);

    [[nodiscard]] GlobalSnapshot capture_global_snapshot() const;

private:
    const std::vector<std::unique_ptr<LedgerShard>>& shards_;
    const TransferJournal& journal_;
    EngineMetrics& metrics_;
};

}  // namespace ledger
