#pragma once

#include <atomic>
#include <cstdint>

namespace ledger {

struct EngineMetricsSnapshot {
    std::uint64_t committed_transfers{0};
    std::uint64_t rejected_transfers{0};
    std::uint64_t committed_batches{0};
    std::uint64_t rejected_batches{0};
    std::uint64_t snapshots_captured{0};
};

class EngineMetrics {
public:
    void record_transfer_committed() noexcept {
        committed_transfers_.fetch_add(1, std::memory_order_relaxed);
    }
    void record_transfer_rejected() noexcept {
        rejected_transfers_.fetch_add(1, std::memory_order_relaxed);
    }
    void record_batch_committed() noexcept {
        committed_batches_.fetch_add(1, std::memory_order_relaxed);
    }
    void record_batch_rejected() noexcept {
        rejected_batches_.fetch_add(1, std::memory_order_relaxed);
    }
    void record_snapshot_captured() noexcept {
        snapshots_captured_.fetch_add(1, std::memory_order_relaxed);
    }

    [[nodiscard]] EngineMetricsSnapshot snapshot() const noexcept {
        return EngineMetricsSnapshot{
            committed_transfers_.load(std::memory_order_relaxed),
            rejected_transfers_.load(std::memory_order_relaxed),
            committed_batches_.load(std::memory_order_relaxed),
            rejected_batches_.load(std::memory_order_relaxed),
            snapshots_captured_.load(std::memory_order_relaxed),
        };
    }

private:
    std::atomic<std::uint64_t> committed_transfers_{0};
    std::atomic<std::uint64_t> rejected_transfers_{0};
    std::atomic<std::uint64_t> committed_batches_{0};
    std::atomic<std::uint64_t> rejected_batches_{0};
    std::atomic<std::uint64_t> snapshots_captured_{0};
};

}  // namespace ledger
