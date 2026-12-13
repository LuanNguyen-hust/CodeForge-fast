#include <future>
#include <stdexcept>
#include <vector>

#include "sched/errors.hpp"
#include "sched/scheduler.hpp"
#include "test_harness.hpp"

using namespace sched;

CF_TEST(SingleWorkerExecutesSubmittedTasksAndDrains) {
    TaskScheduler scheduler(1, 16);
    CF_EXPECT_EQ(scheduler.worker_count(), 1U);
    CF_EXPECT_EQ(scheduler.max_queue_size(), 16U);

    std::vector<std::future<int>> futures;
    futures.push_back(scheduler.submit(Priority::NORMAL, []() -> int { return 10; }));
    futures.push_back(scheduler.submit(Priority::HIGH, []() -> int { return 20; }));
    auto maybe_third = scheduler.try_submit(Priority::LOW, []() -> int { return 30; });
    CF_EXPECT_TRUE(maybe_third.has_value());
    futures.push_back(std::move(*maybe_third));
    futures.push_back(scheduler.submit(Priority::NORMAL, []() -> int { return 40; }));

    CF_EXPECT_EQ(futures[0].get(), 10);
    CF_EXPECT_EQ(futures[1].get(), 20);
    CF_EXPECT_EQ(futures[2].get(), 30);
    CF_EXPECT_EQ(futures[3].get(), 40);

    scheduler.shutdown_graceful();

    const TaskMetrics m = scheduler.metrics();
    CF_EXPECT_EQ(m.completed, 4U);
    CF_EXPECT_EQ(m.failed, 0U);
    CF_EXPECT_EQ(m.rejected, 0U);
    CF_EXPECT_EQ(scheduler.pending_tasks(), 0U);
}

CF_TEST(TwoWorkersExecuteHappyPathSubmissions) {
    TaskScheduler scheduler(2, 16);
    CF_EXPECT_EQ(scheduler.worker_count(), 2U);
    CF_EXPECT_EQ(scheduler.max_queue_size(), 16U);

    std::vector<std::future<int>> futures;
    for (int i = 1; i <= 4; ++i) {
        futures.push_back(scheduler.submit(Priority::NORMAL, [i]() -> int { return i * i; }));
    }

    CF_EXPECT_EQ(futures[0].get(), 1);
    CF_EXPECT_EQ(futures[1].get(), 4);
    CF_EXPECT_EQ(futures[2].get(), 9);
    CF_EXPECT_EQ(futures[3].get(), 16);

    scheduler.shutdown_graceful();
    scheduler.shutdown_graceful();

    CF_EXPECT_EQ(scheduler.metrics().completed, 4U);
}

CF_TEST(RejectsInvalidConfigurationArguments) {
    bool zero_workers_threw = false;
    try {
        TaskScheduler bad(0, 8);
    } catch (const std::invalid_argument&) {
        zero_workers_threw = true;
    }
    CF_EXPECT_TRUE(zero_workers_threw);

    bool zero_queue_threw = false;
    try {
        TaskScheduler bad(2, 0);
    } catch (const std::invalid_argument&) {
        zero_queue_threw = true;
    }
    CF_EXPECT_TRUE(zero_queue_threw);

    bool both_zero_threw = false;
    try {
        TaskScheduler bad(0, 0);
    } catch (const std::invalid_argument&) {
        both_zero_threw = true;
    }
    CF_EXPECT_TRUE(both_zero_threw);
}

int main() {
    return cf_test::run_all_tests();
}
