#pragma once

#include <memory>
#include <vector>

#include "ledger/errors.hpp"
#include "ledger/journal.hpp"
#include "ledger/metrics.hpp"
#include "ledger/router.hpp"
#include "ledger/shard.hpp"
#include "ledger/types.hpp"

namespace ledger {

class BatchRebalancer {
public:
    BatchRebalancer(const ShardRouter& router,
                    std::vector<std::unique_ptr<LedgerShard>>& shards,
                    TransferJournal& journal,
                    EngineMetrics& metrics);

    TransferResult execute_batch(const std::vector<TransferLeg>& legs);

private:
    const ShardRouter& router_;
    std::vector<std::unique_ptr<LedgerShard>>& shards_;
    TransferJournal& journal_;
    EngineMetrics& metrics_;
};

}  // namespace ledger
