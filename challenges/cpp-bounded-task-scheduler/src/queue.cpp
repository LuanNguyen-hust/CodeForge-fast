#include "sched/queue.hpp"

#include <stdexcept>
#include <utility>

#include "sched/errors.hpp"

namespace sched {

BoundedPriorityQueue::BoundedPriorityQueue(std::size_t max_size) : max_size_(max_size) {
    if (max_size_ == 0) {
        throw std::invalid_argument("max_queue_size must be greater than zero");
    }
}

void BoundedPriorityQueue::push(ScheduledTask task) {
    std::unique_lock<std::mutex> lock(mutex_);
    not_full_.wait(lock, [this]() { return closed_ || heap_.size() < max_size_; });
    if (closed_) {
        throw SchedulerStoppedError("Scheduler is stopped");
    }
    heap_.push(std::make_shared<ScheduledTask>(std::move(task)));
    not_empty_.notify_one();
}

void BoundedPriorityQueue::try_push(ScheduledTask task) {
    std::lock_guard<std::mutex> lock(mutex_);
    if (closed_) {
        throw SchedulerStoppedError("Scheduler is stopped");
    }
    if (heap_.size() >= max_size_) {
        throw QueueFullError("Scheduler queue is full");
    }
    heap_.push(std::make_shared<ScheduledTask>(std::move(task)));
    not_empty_.notify_one();
}

std::optional<ScheduledTask> BoundedPriorityQueue::pop() {
    std::unique_lock<std::mutex> lock(mutex_);
    not_empty_.wait(lock, [this]() { return closed_ || !heap_.empty(); });
    if (closed_) {
        return std::nullopt;
    }
    auto top = heap_.top();
    heap_.pop();
    return std::move(*top);
}

void BoundedPriorityQueue::close() {
    std::lock_guard<std::mutex> lock(mutex_);
    closed_ = true;
    not_empty_.notify_all();
}

std::size_t BoundedPriorityQueue::clear_and_close() {
    std::lock_guard<std::mutex> lock(mutex_);
    closed_ = true;
    const std::size_t dropped = heap_.size();
    while (!heap_.empty()) {
        heap_.pop();
    }
    not_empty_.notify_one();
    return dropped;
}

std::size_t BoundedPriorityQueue::size() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return heap_.size();
}

}  // namespace sched
