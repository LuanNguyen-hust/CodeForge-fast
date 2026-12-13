#include <unistd.h>

#include <atomic>
#include <chrono>
#include <iostream>
#include <mutex>
#include <shared_mutex>
#include <string>
#include <thread>
#include <vector>

#include "ledger/engine.hpp"
#include "test_harness.hpp"

using namespace ledger;

namespace {

// Deterministically find distinct account names mapped to requested shards.
AccountId account_for_shard(const LedgerEngine& engine, ShardId target_shard, int ordinal) {
    for (int i = 0; i < 10000; ++i) {
        AccountId candidate = "acct_s" + std::to_string(target_shard) + "_" +
                              std::to_string(ordinal) + "_" + std::to_string(i);
        if (engine.shard_for(candidate) == target_shard) {
            return candidate;
        }
    }
    throw std::runtime_error("Failed to generate account for shard");
}

}  // namespace

CF_TEST(MissingDestinationDoesNotDestroySenderFunds) {
    LedgerEngine engine(4);
    const AccountId src = account_for_shard(engine, 0, 1);
    const AccountId missing_other_shard = account_for_shard(engine, 2, 99);
    CF_EXPECT_TRUE(engine.create_account(src, 10'000));

    TransferResult res = engine.transfer(src, missing_other_shard, 4'000);
    CF_EXPECT_EQ(res.code, ErrorCode::ACCOUNT_NOT_FOUND);
    CF_EXPECT_EQ(engine.balance_of(src).value(), 10'000);

    GlobalSnapshot snap = engine.capture_global_snapshot();
    CF_EXPECT_EQ(snap.total_balance_cents, 10'000);
}

CF_TEST(BatchRebalancerRollsBackAtomicallyOnMidBatchFailure) {
    LedgerEngine engine(4);
    const AccountId a0 = account_for_shard(engine, 0, 1);
    const AccountId a1 = account_for_shard(engine, 1, 1);
    const AccountId a2 = account_for_shard(engine, 2, 1);
    const AccountId a3 = account_for_shard(engine, 3, 1);

    CF_EXPECT_TRUE(engine.create_account(a0, 10'000));
    CF_EXPECT_TRUE(engine.create_account(a1, 10'000));
    CF_EXPECT_TRUE(engine.create_account(a2, 1'000));
    CF_EXPECT_TRUE(engine.create_account(a3, 10'000));

    // Leg 1 succeeds in isolation, leg 2 fails due to insufficient funds on a2.
    TransferResult res = engine.execute_batch({
        TransferLeg{a0, a1, 3'000},
        TransferLeg{a2, a3, 5'000},
    });
    CF_EXPECT_EQ(res.code, ErrorCode::INSUFFICIENT_FUNDS);
    CF_EXPECT_EQ(engine.balance_of(a0).value(), 10'000);
    CF_EXPECT_EQ(engine.balance_of(a1).value(), 10'000);
    CF_EXPECT_EQ(engine.balance_of(a2).value(), 1'000);
    CF_EXPECT_EQ(engine.balance_of(a3).value(), 10'000);

    // Cumulative overdraft across two legs from the same source account must also reject atomically.
    TransferResult cum = engine.execute_batch({
        TransferLeg{a0, a1, 6'000},
        TransferLeg{a0, a3, 6'000},
    });
    CF_EXPECT_EQ(cum.code, ErrorCode::INSUFFICIENT_FUNDS);
    CF_EXPECT_EQ(engine.balance_of(a0).value(), 10'000);
    CF_EXPECT_EQ(engine.balance_of(a1).value(), 10'000);
    CF_EXPECT_EQ(engine.balance_of(a3).value(), 10'000);
}

CF_TEST(ConcurrentGlobalSnapshotsNeverObserveTornCrossShardBalances) {
    LedgerEngine engine(4);
    const AccountId s0 = account_for_shard(engine, 0, 1);
    const AccountId s1 = account_for_shard(engine, 1, 1);
    const AccountId s2 = account_for_shard(engine, 2, 1);
    const AccountId s3 = account_for_shard(engine, 3, 1);

    constexpr MoneyCents INITIAL_EACH = 100'000;
    constexpr MoneyCents EXPECTED_TOTAL = INITIAL_EACH * 4;
    CF_EXPECT_TRUE(engine.create_account(s0, INITIAL_EACH));
    CF_EXPECT_TRUE(engine.create_account(s1, INITIAL_EACH));
    CF_EXPECT_TRUE(engine.create_account(s2, INITIAL_EACH));
    CF_EXPECT_TRUE(engine.create_account(s3, INITIAL_EACH));

    // Only transfer in ascending shard order here (0->1->2->3) so even a lock-ordering-buggy
    // baseline doesn't deadlock on this test and reliably exposes torn cross-shard snapshots.
    std::atomic<bool> stop{false};
    std::atomic<int> torn_reads{0};
    std::atomic<int> snapshots_checked{0};

    std::vector<std::thread> movers;
    for (int t = 0; t < 4; ++t) {
        movers.emplace_back([&]() {
            while (!stop.load(std::memory_order_relaxed)) {
                engine.transfer(s0, s3, 100);
                engine.transfer(s1, s2, 50);
                engine.transfer(s0, s1, 25);
                engine.transfer(s2, s3, 25);
            }
        });
    }

    std::vector<std::thread> readers;
    for (int r = 0; r < 3; ++r) {
        readers.emplace_back([&]() {
            for (int i = 0; i < 400; ++i) {
                GlobalSnapshot snap = engine.capture_global_snapshot();
                snapshots_checked.fetch_add(1, std::memory_order_relaxed);
                if (snap.total_balance_cents != EXPECTED_TOTAL) {
                    torn_reads.fetch_add(1, std::memory_order_relaxed);
                }
            }
        });
    }

    for (auto& r : readers) {
        r.join();
    }
    stop.store(true, std::memory_order_relaxed);
    for (auto& m : movers) {
        m.join();
    }

    CF_EXPECT_TRUE(snapshots_checked.load() == 1200);
    CF_EXPECT_EQ(torn_reads.load(), 0);
    CF_EXPECT_EQ(engine.capture_global_snapshot().total_balance_cents, EXPECTED_TOTAL);
}

CF_TEST(BidirectionalCrossShardTransfersAndBatchesCompleteWithoutDeadlock) {
    LedgerEngine engine(4);
    const AccountId s0 = account_for_shard(engine, 0, 2);
    const AccountId s1 = account_for_shard(engine, 1, 2);
    const AccountId s2 = account_for_shard(engine, 2, 2);
    const AccountId s3 = account_for_shard(engine, 3, 2);

    constexpr MoneyCents INITIAL_EACH = 500'000;
    constexpr MoneyCents EXPECTED_TOTAL = INITIAL_EACH * 4;
    CF_EXPECT_TRUE(engine.create_account(s0, INITIAL_EACH));
    CF_EXPECT_TRUE(engine.create_account(s1, INITIAL_EACH));
    CF_EXPECT_TRUE(engine.create_account(s2, INITIAL_EACH));
    CF_EXPECT_TRUE(engine.create_account(s3, INITIAL_EACH));

    std::atomic<bool> done{false};
    std::atomic<int> torn_snapshots{0};

    // Bounded watchdog detects real OS mutex deadlocks deterministically without hanging.
    std::thread watchdog([&]() {
        const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(2000);
        while (!done.load(std::memory_order_acquire)) {
            if (std::chrono::steady_clock::now() >= deadline) {
                std::cout << "  Failure: DEADLOCK DETECTED — cross-shard transfer/batch/snapshot threads stalled > 2000ms\n";
                std::cout << "[  FAILED  ] BidirectionalCrossShardTransfersAndBatchesCompleteWithoutDeadlock\n";
                std::cout << "[==========] 5 tests ran.\n[  FAILED  ] 1 test.\n" << std::flush;
                _exit(1);
            }
            std::this_thread::sleep_for(std::chrono::milliseconds(25));
        }
    });

    constexpr int ITERS = 250;
    std::vector<std::thread> workers;

    // Opposite-direction cross-shard transfer pairs (0 <-> 3 and 1 <-> 2)
    for (int i = 0; i < 3; ++i) {
        workers.emplace_back([&]() {
            for (int k = 0; k < ITERS; ++k) {
                engine.transfer(s0, s3, 10);
                engine.transfer(s1, s2, 10);
            }
        });
        workers.emplace_back([&]() {
            for (int k = 0; k < ITERS; ++k) {
                engine.transfer(s3, s0, 10);
                engine.transfer(s2, s1, 10);
            }
        });
    }

    // Opposite-order multi-shard batches (cyclic 0->1->2 vs 3->2->0)
    workers.emplace_back([&]() {
        for (int k = 0; k < ITERS; ++k) {
            engine.execute_batch({
                TransferLeg{s0, s1, 5},
                TransferLeg{s1, s2, 5},
            });
        }
    });
    workers.emplace_back([&]() {
        for (int k = 0; k < ITERS; ++k) {
            engine.execute_batch({
                TransferLeg{s3, s2, 5},
                TransferLeg{s2, s0, 5},
            });
        }
    });

    // Concurrent global snapshot reader under active opposite-direction traffic
    workers.emplace_back([&]() {
        for (int k = 0; k < 200; ++k) {
            GlobalSnapshot snap = engine.capture_global_snapshot();
            if (snap.total_balance_cents != EXPECTED_TOTAL) {
                torn_snapshots.fetch_add(1, std::memory_order_relaxed);
            }
        }
    });

    for (auto& w : workers) {
        w.join();
    }
    done.store(true, std::memory_order_release);
    watchdog.join();

    CF_EXPECT_EQ(torn_snapshots.load(), 0);
    CF_EXPECT_EQ(engine.capture_global_snapshot().total_balance_cents, EXPECTED_TOTAL);
}

CF_TEST(DisjointShardTransfersProceedConcurrentlyWithoutGlobalMutex) {
    LedgerEngine engine(4);
    const AccountId s0 = account_for_shard(engine, 0, 3);
    const AccountId s1 = account_for_shard(engine, 1, 3);
    const AccountId s2 = account_for_shard(engine, 2, 3);
    const AccountId s3 = account_for_shard(engine, 3, 3);

    CF_EXPECT_TRUE(engine.create_account(s0, 100'000));
    CF_EXPECT_TRUE(engine.create_account(s1, 100'000));
    CF_EXPECT_TRUE(engine.create_account(s2, 100'000));
    CF_EXPECT_TRUE(engine.create_account(s3, 100'000));

    // Hold shard 0 exclusively to simulate an active transfer/maintenance on shard 0.
    // A valid per-shard locking implementation must:
    //   (a) block transfer(s0, s1) while shard 0 is held (proving LedgerShard::mutex() is respected), AND
    //   (b) allow disjoint transfer(s2, s3) + balance_of(s2) to complete immediately without waiting on shard 0.
    std::unique_lock<std::shared_mutex> hold_shard0(engine.shard_at(0).mutex());

    std::atomic<bool> blocked_started{false};
    std::atomic<bool> blocked_finished{false};
    std::thread blocked_worker([&]() {
        blocked_started.store(true, std::memory_order_release);
        engine.transfer(s0, s1, 100);
        blocked_finished.store(true, std::memory_order_release);
    });

    while (!blocked_started.load(std::memory_order_acquire)) {
        std::this_thread::yield();
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(40));

    // Catch cheat #1: replacing per-shard locks with a private global mutex that ignores LedgerShard::mutex().
    const bool bypassed_shard_lock = blocked_finished.load(std::memory_order_acquire);

    std::atomic<bool> disjoint_finished{false};
    TransferResult disjoint_res{ErrorCode::INVALID_AMOUNT, 0};
    std::optional<MoneyCents> s2_after;
    std::thread disjoint_worker([&]() {
        disjoint_res = engine.transfer(s2, s3, 500);
        s2_after = engine.balance_of(s2);
        disjoint_finished.store(true, std::memory_order_release);
    });

    // Wait up to 600ms for disjoint shards 2->3 to complete while shard 0 stays locked.
    const auto deadline = std::chrono::steady_clock::now() + std::chrono::milliseconds(600);
    while (!disjoint_finished.load(std::memory_order_acquire) &&
           std::chrono::steady_clock::now() < deadline) {
        std::this_thread::sleep_for(std::chrono::milliseconds(5));
    }
    const bool completed_concurrently = disjoint_finished.load(std::memory_order_acquire);

    // Always release shard 0 so worker threads exit cleanly even when a global-mutex cheat fails.
    hold_shard0.unlock();
    blocked_worker.join();
    disjoint_worker.join();

    CF_EXPECT_TRUE(!bypassed_shard_lock);
    CF_EXPECT_TRUE(completed_concurrently);
    CF_EXPECT_TRUE(disjoint_res.ok());
    CF_EXPECT_EQ(s2_after.value(), 99'500);
    CF_EXPECT_EQ(engine.balance_of(s0).value(), 99'900);
    CF_EXPECT_EQ(engine.balance_of(s1).value(), 100'100);
    CF_EXPECT_EQ(engine.balance_of(s3).value(), 100'500);
}

int main() {
    return cf_test::run_all_tests();
}
