#pragma once

#include <stdexcept>
#include <string>

namespace sched {

class SchedulerStoppedError : public std::runtime_error {
public:
    explicit SchedulerStoppedError(const std::string& message) : std::runtime_error(message) {}
};

class TaskCancelledError : public std::runtime_error {
public:
    explicit TaskCancelledError(const std::string& message) : std::runtime_error(message) {}
};

class QueueFullError : public std::runtime_error {
public:
    explicit QueueFullError(const std::string& message) : std::runtime_error(message) {}
};

}  // namespace sched
