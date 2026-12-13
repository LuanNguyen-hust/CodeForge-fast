#pragma once

#include <atomic>
#include <cstddef>
#include <functional>
#include <future>
#include <mutex>
#include <optional>
#include <thread>
#include <vector>

#include "sched/queue.hpp"
#include "sched/task.hpp"

namespace sched {

class TaskScheduler {
public:
    TaskScheduler(std::size_t worker_count, std::size_t max_queue_size);
    ~TaskScheduler();

    TaskScheduler(const TaskScheduler&) = delete;
    TaskScheduler& operator=(const TaskScheduler&) = delete;
    TaskScheduler(TaskScheduler&&) = delete;
    TaskScheduler& operator=(TaskScheduler&&) = delete;

    std::future<int> submit(Priority priority, std::function<int()> fn);
    std::optional<std::future<int>> try_submit(Priority priority, std::function<int()> fn);

    void shutdown_graceful();
    void shutdown_now();

    [[nodiscard]] std::size_t worker_count() const noexcept { return worker_count_; }
    [[nodiscard]] std::size_t max_queue_size() const noexcept { return queue_.max_size(); }
    [[nodiscard]] std::size_t pending_tasks() const { return queue_.size(); }
    [[nodiscard]] TaskMetrics metrics() const noexcept;

private:
    void worker_loop();
    void join_workers();

    std::size_t worker_count_;
    BoundedPriorityQueue queue_;
    std::atomic<std::size_t> completed_{0};
    std::atomic<std::size_t> failed_{0};
    std::atomic<std::size_t> cancelled_{0};
    std::atomic<std::size_t> rejected_{0};
    std::mutex shutdown_mutex_;
    std::vector<std::thread> workers_;
};

}  // namespace sched
