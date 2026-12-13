#include <unistd.h>

#include <atomic>
#include <chrono>
#include <future>
#include <iostream>
#include <latch>
#include <mutex>
#include <stdexcept>
#include <string>
#include <thread>
#include <utility>
#include <vector>

#include "sched/errors.hpp"
#include "sched/scheduler.hpp"
#include "test_harness.hpp"

using namespace sched;

namespace {

class ScopedWatchdog {
public:
    ScopedWatchdog(const char* test_name, const char* detail, int timeout_ms = 2000)
        : test_name_(test_name),
          detail_(detail),
          thread_([this, timeout_ms]() {
              const auto deadline =
                  std::chrono::steady_clock::now() + std::chrono::milliseconds(timeout_ms);
              while (!done_.load(std::memory_order_acquire)) {
                  if (std::chrono::steady_clock::now() >= deadline) {
                      std::cout << "  Failure: DEADLOCK DETECTED — " << detail_ << "\n";
                      std::cout << "[  FAILED  ] " << test_name_ << "\n";
                      std::cout << "[==========] 4 tests ran.\n[  FAILED  ] 1 test.\n"
                                << std::flush;
                      _exit(1);
                  }
                  std::this_thread::sleep_for(std::chrono::milliseconds(20));
              }
          }) {}

    ~ScopedWatchdog() {
        done_.store(true, std::memory_order_release);
        if (thread_.joinable()) {
            thread_.join();
        }
    }

    ScopedWatchdog(const ScopedWatchdog&) = delete;
    ScopedWatchdog& operator=(const ScopedWatchdog&) = delete;

private:
    const char* test_name_;
    const char* detail_;
    std::atomic<bool> done_{false};
    std::thread thread_;
};

class GateReleaseGuard {
public:
    explicit GateReleaseGuard(std::promise<void>& gate) : gate_(gate) {}

    void release() {
        if (!released_) {
            released_ = true;
            gate_.set_value();
        }
    }

    ~GateReleaseGuard() { release(); }

    GateReleaseGuard(const GateReleaseGuard&) = delete;
    GateReleaseGuard& operator=(const GateReleaseGuard&) = delete;

private:
    std::promise<void>& gate_;
    bool released_{false};
};

}  // namespace

CF_TEST(TrueMultiWorkerParallelismAndExceptionSurvival) {
    ScopedWatchdog watchdog(
        "TrueMultiWorkerParallelismAndExceptionSurvival",
        "worker threads stalled after exceptions or failed 4-worker parallel latch", 2000);

    std::latch parallel_latch(4);
    TaskScheduler scheduler(4, 16);

    // Phase 1: Submit 2 * worker_count throwing tasks. Every future must rethrow the exact
    // runtime_error and all 4 worker threads must remain alive.
    std::vector<std::future<int>> failing_futures;
    failing_futures.reserve(8);
    for (int i = 0; i < 8; ++i) {
        failing_futures.push_back(scheduler.submit(Priority::NORMAL, [i]() -> int {
            throw std::runtime_error("worker_fault_" + std::to_string(i));
        }));
    }

    for (int i = 0; i < 8; ++i) {
        bool caught_exact = false;
        try {
            (void)failing_futures[static_cast<std::size_t>(i)].get();
        } catch (const std::runtime_error& ex) {
            caught_exact = (std::string(ex.what()) == "worker_fault_" + std::to_string(i));
        }
        CF_EXPECT_TRUE(caught_exact);
    }

    // Phase 2: All 4 worker threads must arrive concurrently at a 4-party latch.
    // Fails deterministically if any worker died on exception OR if tasks execute inline/serially.
    std::vector<std::future<int>> parallel_futures;
    parallel_futures.reserve(4);
    for (int i = 0; i < 4; ++i) {
        parallel_futures.push_back(
            scheduler.submit(Priority::HIGH, [&parallel_latch, i]() -> int {
                parallel_latch.arrive_and_wait();
                return 100 + i;
            }));
    }

    for (int i = 0; i < 4; ++i) {
        CF_EXPECT_EQ(parallel_futures[static_cast<std::size_t>(i)].get(), 100 + i);
    }

    scheduler.shutdown_graceful();
    const TaskMetrics m = scheduler.metrics();
    CF_EXPECT_EQ(m.failed, 8U);
    CF_EXPECT_EQ(m.completed, 4U);
    CF_EXPECT_EQ(m.cancelled, 0U);
}

CF_TEST(PriorityOrderingWithFifoTieBreaking) {
    ScopedWatchdog watchdog("PriorityOrderingWithFifoTieBreaking",
                            "single-worker priority dispatch stalled", 2000);

    std::promise<void> worker_entered;
    std::promise<void> release_gate;
    std::shared_future<void> gate = release_gate.get_future().share();
    std::mutex order_mutex;
    std::vector<int> execution_order;

    TaskScheduler scheduler(1, 32);
    GateReleaseGuard gate_guard(release_gate);

    auto gate_future = scheduler.submit(Priority::HIGH, [&]() -> int {
        worker_entered.set_value();
        gate.wait();
        return 0;
    });
    worker_entered.get_future().wait();

    const std::vector<std::pair<Priority, int>> submissions = {
        {Priority::LOW, 1},      {Priority::NORMAL, 101}, {Priority::HIGH, 201},
        {Priority::LOW, 2},      {Priority::HIGH, 202},   {Priority::NORMAL, 102},
        {Priority::HIGH, 203},   {Priority::LOW, 3},      {Priority::NORMAL, 103},
        {Priority::NORMAL, 104}, {Priority::HIGH, 204},   {Priority::LOW, 4},
    };

    std::vector<std::future<int>> futures;
    futures.reserve(submissions.size());
    for (const auto& [prio, id] : submissions) {
        futures.push_back(scheduler.submit(prio, [&order_mutex, &execution_order, id]() -> int {
            std::lock_guard<std::mutex> lock(order_mutex);
            execution_order.push_back(id);
            return id;
        }));
    }

    CF_EXPECT_EQ(scheduler.pending_tasks(), submissions.size());
    gate_guard.release();

    CF_EXPECT_EQ(gate_future.get(), 0);
    for (std::size_t i = 0; i < submissions.size(); ++i) {
        CF_EXPECT_EQ(futures[i].get(), submissions[i].second);
    }

    scheduler.shutdown_graceful();

    const std::vector<int> expected_order = {
        201, 202, 203, 204, 101, 102, 103, 104, 1, 2, 3, 4,
    };
    CF_EXPECT_TRUE(execution_order == expected_order);
    CF_EXPECT_EQ(scheduler.metrics().completed, submissions.size() + 1U);
}

CF_TEST(BoundedBackpressureUnblocksProducersAndRejectsTrySubmit) {
    ScopedWatchdog watchdog("BoundedBackpressureUnblocksProducersAndRejectsTrySubmit",
                            "blocked producers stalled waiting for bounded queue space", 2000);

    std::latch workers_busy(2);
    std::promise<void> release_gate;
    std::shared_future<void> gate = release_gate.get_future().share();

    TaskScheduler scheduler(2, 3);
    GateReleaseGuard gate_guard(release_gate);

    CF_EXPECT_EQ(scheduler.worker_count(), 2U);
    CF_EXPECT_EQ(scheduler.max_queue_size(), 3U);

    auto gate_f0 = scheduler.submit(Priority::NORMAL, [&]() -> int {
        workers_busy.count_down();
        gate.wait();
        return 1;
    });
    auto gate_f1 = scheduler.submit(Priority::NORMAL, [&]() -> int {
        workers_busy.count_down();
        gate.wait();
        return 2;
    });
    workers_busy.wait();

    // Fill all 3 bounded queue slots via non-blocking try_submit.
    std::vector<std::future<int>> queued_futures;
    queued_futures.reserve(3);
    for (int i = 0; i < 3; ++i) {
        auto maybe_fut = scheduler.try_submit(Priority::NORMAL, [i]() -> int { return 10 + i; });
        CF_EXPECT_TRUE(maybe_fut.has_value());
        queued_futures.push_back(std::move(*maybe_fut));
    }
    CF_EXPECT_EQ(scheduler.pending_tasks(), 3U);

    // 4th non-blocking try_submit must be rejected immediately while queue is full.
    auto rejected = scheduler.try_submit(Priority::HIGH, []() -> int { return 999; });
    CF_EXPECT_TRUE(!rejected.has_value());
    CF_EXPECT_EQ(scheduler.metrics().rejected, 1U);

    // Spawn 2 producers calling blocking submit() while queue is full.
    std::atomic<int> producers_entered{0};
    std::atomic<int> producers_submitted{0};
    std::future<int> blocked_f0;
    std::future<int> blocked_f1;

    std::thread producer0([&]() {
        producers_entered.fetch_add(1, std::memory_order_release);
        blocked_f0 = scheduler.submit(Priority::NORMAL, []() -> int { return 50; });
        producers_submitted.fetch_add(1, std::memory_order_release);
    });
    std::thread producer1([&]() {
        producers_entered.fetch_add(1, std::memory_order_release);
        blocked_f1 = scheduler.submit(Priority::NORMAL, []() -> int { return 60; });
        producers_submitted.fetch_add(1, std::memory_order_release);
    });

    while (producers_entered.load(std::memory_order_acquire) < 2) {
        std::this_thread::yield();
    }
    std::this_thread::sleep_for(std::chrono::milliseconds(30));

    const int submitted_while_full = producers_submitted.load(std::memory_order_acquire);

    gate_guard.release();
    producer0.join();
    producer1.join();

    CF_EXPECT_EQ(submitted_while_full, 0);
    CF_EXPECT_EQ(gate_f0.get(), 1);
    CF_EXPECT_EQ(gate_f1.get(), 2);
    for (int i = 0; i < 3; ++i) {
        CF_EXPECT_EQ(queued_futures[static_cast<std::size_t>(i)].get(), 10 + i);
    }
    CF_EXPECT_EQ(blocked_f0.get(), 50);
    CF_EXPECT_EQ(blocked_f1.get(), 60);

    scheduler.shutdown_graceful();
    const TaskMetrics m = scheduler.metrics();
    CF_EXPECT_EQ(m.completed, 7U);
    CF_EXPECT_TRUE(m.rejected >= 1U);
    CF_EXPECT_EQ(m.failed, 0U);
    CF_EXPECT_EQ(m.cancelled, 0U);
    CF_EXPECT_EQ(scheduler.pending_tasks(), 0U);
}

CF_TEST(GracefulDrainAndImmediateShutdownCancellationNoDeadlock) {
    ScopedWatchdog watchdog(
        "GracefulDrainAndImmediateShutdownCancellationNoDeadlock",
        "shutdown_graceful or shutdown_now deadlocked or left sleeping workers hung", 2000);

    // Part A: shutdown_graceful rejects new submissions and drains all already-queued tasks.
    {
        std::latch workers_busy(2);
        std::promise<void> release_gate;
        std::shared_future<void> gate = release_gate.get_future().share();

        TaskScheduler scheduler(2, 8);
        GateReleaseGuard gate_guard(release_gate);

        auto g0 = scheduler.submit(Priority::HIGH, [&]() -> int {
            workers_busy.count_down();
            gate.wait();
            return 1;
        });
        auto g1 = scheduler.submit(Priority::HIGH, [&]() -> int {
            workers_busy.count_down();
            gate.wait();
            return 2;
        });
        workers_busy.wait();

        std::vector<std::future<int>> accepted;
        accepted.reserve(6);
        for (int i = 1; i <= 6; ++i) {
            accepted.push_back(scheduler.submit(Priority::NORMAL, [i]() -> int { return i * 10; }));
        }

        std::atomic<bool> shutdown_entered{false};
        std::thread shutdown_thread([&]() {
            shutdown_entered.store(true, std::memory_order_release);
            scheduler.shutdown_graceful();
        });

        while (!shutdown_entered.load(std::memory_order_acquire)) {
            std::this_thread::yield();
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(30));

        bool post_submit_stopped = false;
        try {
            (void)scheduler.submit(Priority::HIGH, []() -> int { return -1; });
        } catch (const SchedulerStoppedError&) {
            post_submit_stopped = true;
        }

        bool post_try_submit_stopped = false;
        try {
            (void)scheduler.try_submit(Priority::HIGH, []() -> int { return -1; });
        } catch (const SchedulerStoppedError&) {
            post_try_submit_stopped = true;
        }

        gate_guard.release();
        shutdown_thread.join();

        CF_EXPECT_TRUE(post_submit_stopped);
        CF_EXPECT_TRUE(post_try_submit_stopped);
        CF_EXPECT_EQ(g0.get(), 1);
        CF_EXPECT_EQ(g1.get(), 2);
        for (int i = 1; i <= 6; ++i) {
            CF_EXPECT_EQ(accepted[static_cast<std::size_t>(i - 1)].get(), i * 10);
        }

        // Idempotent second call.
        scheduler.shutdown_graceful();

        const TaskMetrics m = scheduler.metrics();
        CF_EXPECT_EQ(m.completed, 8U);
        CF_EXPECT_EQ(m.cancelled, 0U);
        CF_EXPECT_EQ(scheduler.pending_tasks(), 0U);
    }

    // Part B: shutdown_now unblocks blocked producers with SchedulerStoppedError, cancels queued
    // tasks with TaskCancelledError (never broken_promise), lets in-flight work finish, and joins.
    {
        std::promise<void> worker_busy;
        std::promise<void> release_gate;
        std::shared_future<void> gate = release_gate.get_future().share();
        std::atomic<int> queued_executed{0};

        TaskScheduler scheduler(1, 4);
        GateReleaseGuard gate_guard(release_gate);

        auto inflight_fut = scheduler.submit(Priority::HIGH, [&]() -> int {
            worker_busy.set_value();
            gate.wait();
            return 77;
        });
        worker_busy.get_future().wait();

        std::vector<std::future<int>> queued_futures;
        queued_futures.reserve(4);
        for (int i = 0; i < 4; ++i) {
            queued_futures.push_back(
                scheduler.submit(Priority::NORMAL, [&queued_executed, i]() -> int {
                    queued_executed.fetch_add(1, std::memory_order_relaxed);
                    return i;
                }));
        }

        std::atomic<bool> producer_entered{false};
        std::atomic<bool> producer_got_stopped{false};
        std::thread blocked_producer([&]() {
            producer_entered.store(true, std::memory_order_release);
            try {
                (void)scheduler.submit(Priority::HIGH, []() -> int { return 555; });
            } catch (const SchedulerStoppedError&) {
                producer_got_stopped.store(true, std::memory_order_release);
            }
        });

        while (!producer_entered.load(std::memory_order_acquire)) {
            std::this_thread::yield();
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(30));

        std::atomic<bool> shutdown_entered{false};
        std::thread shutdown_thread([&]() {
            shutdown_entered.store(true, std::memory_order_release);
            scheduler.shutdown_now();
        });

        while (!shutdown_entered.load(std::memory_order_acquire)) {
            std::this_thread::yield();
        }
        std::this_thread::sleep_for(std::chrono::milliseconds(30));

        gate_guard.release();
        shutdown_thread.join();
        blocked_producer.join();

        CF_EXPECT_TRUE(producer_got_stopped.load(std::memory_order_acquire));
        CF_EXPECT_EQ(inflight_fut.get(), 77);

        for (auto& fut : queued_futures) {
            bool got_cancelled = false;
            try {
                (void)fut.get();
            } catch (const TaskCancelledError&) {
                got_cancelled = true;
            }
            CF_EXPECT_TRUE(got_cancelled);
        }

        CF_EXPECT_EQ(queued_executed.load(std::memory_order_relaxed), 0);

        bool post_submit_stopped = false;
        try {
            (void)scheduler.submit(Priority::NORMAL, []() -> int { return 0; });
        } catch (const SchedulerStoppedError&) {
            post_submit_stopped = true;
        }
        bool post_try_submit_stopped = false;
        try {
            (void)scheduler.try_submit(Priority::NORMAL, []() -> int { return 0; });
        } catch (const SchedulerStoppedError&) {
            post_try_submit_stopped = true;
        }
        CF_EXPECT_TRUE(post_submit_stopped);
        CF_EXPECT_TRUE(post_try_submit_stopped);

        // Idempotent second call.
        scheduler.shutdown_now();

        const TaskMetrics m = scheduler.metrics();
        CF_EXPECT_EQ(m.completed, 1U);
        CF_EXPECT_EQ(m.cancelled, 4U);
        CF_EXPECT_EQ(scheduler.pending_tasks(), 0U);
    }

    // Part C: shutdown_now must wake ALL idle sleeping workers across a multi-worker pool.
    {
        TaskScheduler idle_pool(4, 8);
        auto warm = idle_pool.submit(Priority::NORMAL, []() -> int { return 42; });
        CF_EXPECT_EQ(warm.get(), 42);
        std::this_thread::sleep_for(std::chrono::milliseconds(20));
        idle_pool.shutdown_now();
        idle_pool.shutdown_now();
        CF_EXPECT_EQ(idle_pool.metrics().completed, 1U);
    }
}

int main() {
    return cf_test::run_all_tests();
}
