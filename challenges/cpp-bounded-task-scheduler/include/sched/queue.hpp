#pragma once

#include <condition_variable>
#include <cstddef>
#include <memory>
#include <mutex>
#include <optional>
#include <queue>
#include <vector>

#include "sched/task.hpp"

namespace sched {

class BoundedPriorityQueue {
public:
    explicit BoundedPriorityQueue(std::size_t max_size);

    void push(ScheduledTask task);
    void try_push(ScheduledTask task);
    std::optional<ScheduledTask> pop();

    void close();
    std::size_t clear_and_close();

    [[nodiscard]] std::size_t size() const;
    [[nodiscard]] std::size_t max_size() const noexcept { return max_size_; }

private:
    struct PriorityCompare {
        bool operator()(const std::shared_ptr<ScheduledTask>& lhs,
                        const std::shared_ptr<ScheduledTask>& rhs) const noexcept {
            return static_cast<int>(lhs->priority) < static_cast<int>(rhs->priority);
        }
    };

    std::size_t max_size_;
    mutable std::mutex mutex_;
    std::condition_variable not_empty_;
    std::condition_variable not_full_;
    bool closed_{false};
    std::priority_queue<std::shared_ptr<ScheduledTask>,
                        std::vector<std::shared_ptr<ScheduledTask>>,
                        PriorityCompare>
        heap_;
};

}  // namespace sched
