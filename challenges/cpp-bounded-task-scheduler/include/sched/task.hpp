#pragma once

#include <cstddef>
#include <functional>
#include <future>

namespace sched {

enum class Priority : int {
    LOW = 0,
    NORMAL = 1,
    HIGH = 2,
};

struct TaskMetrics {
    std::size_t completed{0};
    std::size_t failed{0};
    std::size_t cancelled{0};
    std::size_t rejected{0};
};

struct ScheduledTask {
    Priority priority{Priority::NORMAL};
    std::function<int()> fn;
    std::promise<int> promise;
};

}  // namespace sched
