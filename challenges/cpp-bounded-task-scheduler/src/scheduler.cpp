#include "sched/scheduler.hpp"

#include <stdexcept>
#include <utility>

#include "sched/errors.hpp"

namespace sched {

TaskScheduler::TaskScheduler(std::size_t worker_count, std::size_t max_queue_size)
    : worker_count_(worker_count), queue_(max_queue_size) {
    if (worker_count_ == 0) {
        throw std::invalid_argument("worker_count must be greater than zero");
    }
    workers_.reserve(worker_count_);
    for (std::size_t i = 0; i < worker_count_; ++i) {
        workers_.emplace_back(&TaskScheduler::worker_loop, this);
    }
}

TaskScheduler::~TaskScheduler() {
    shutdown_graceful();
}

std::future<int> TaskScheduler::submit(Priority priority, std::function<int()> fn) {
    if (!fn) {
        throw std::invalid_argument("Task callable must not be empty");
    }
    std::promise<int> promise;
    std::future<int> future = promise.get_future();
    ScheduledTask task{priority, std::move(fn), std::move(promise)};
    queue_.push(std::move(task));
    return future;
}

std::optional<std::future<int>> TaskScheduler::try_submit(Priority priority,
                                                          std::function<int()> fn) {
    if (!fn) {
        throw std::invalid_argument("Task callable must not be empty");
    }
    std::promise<int> promise;
    std::future<int> future = promise.get_future();
    ScheduledTask task{priority, std::move(fn), std::move(promise)};
    try {
        queue_.try_push(std::move(task));
    } catch (const QueueFullError&) {
        rejected_.fetch_add(1, std::memory_order_relaxed);
        return std::nullopt;
    }
    return future;
}

void TaskScheduler::shutdown_graceful() {
    queue_.close();
    join_workers();
}

void TaskScheduler::shutdown_now() {
    const std::size_t dropped = queue_.clear_and_close();
    cancelled_.fetch_add(dropped, std::memory_order_relaxed);
    join_workers();
}

TaskMetrics TaskScheduler::metrics() const noexcept {
    return TaskMetrics{
        completed_.load(std::memory_order_relaxed),
        failed_.load(std::memory_order_relaxed),
        cancelled_.load(std::memory_order_relaxed),
        rejected_.load(std::memory_order_relaxed),
    };
}

void TaskScheduler::worker_loop() {
    try {
        while (true) {
            auto maybe_task = queue_.pop();
            if (!maybe_task.has_value()) {
                break;
            }
            ScheduledTask task = std::move(*maybe_task);
            int value = task.fn();
            task.promise.set_value(value);
            completed_.fetch_add(1, std::memory_order_relaxed);
        }
    } catch (...) {
        failed_.fetch_add(1, std::memory_order_relaxed);
    }
}

void TaskScheduler::join_workers() {
    std::lock_guard<std::mutex> lock(shutdown_mutex_);
    for (auto& worker : workers_) {
        if (worker.joinable()) {
            worker.join();
        }
    }
}

}  // namespace sched
