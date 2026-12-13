#include "storage/handle_pool.hpp"

#include <stdexcept>
#include <string>

namespace storage {

HandlePool::HandlePool(std::size_t max_handles) : max_handles_(max_handles) {
    if (max_handles_ == 0) {
        throw std::invalid_argument("HandlePool max_handles must be greater than zero");
    }
    for (std::size_t i = 0; i < max_handles_; ++i) {
        free_handles_.push_back(kBaseHandleId + static_cast<int>(i));
    }
}

int HandlePool::acquire() {
    if (free_handles_.empty()) {
        throw PoolExhaustedError("HandlePool exhausted: no segment handles available");
    }
    const int handle = free_handles_.front();
    free_handles_.pop_front();
    in_use_handles_.insert(handle);
    return handle;
}

void HandlePool::release(int handle) {
    if (handle < kBaseHandleId ||
        static_cast<std::size_t>(handle - kBaseHandleId) >= max_handles_) {
        throw InvalidHandleError("Invalid handle released to HandlePool: " +
                                 std::to_string(handle));
    }

    if (in_use_handles_.erase(handle) > 0) {
        free_handles_.push_back(handle);
    }
}

std::size_t HandlePool::capacity() const noexcept {
    return max_handles_;
}

std::size_t HandlePool::active_handles() const noexcept {
    return in_use_handles_.size();
}

std::size_t HandlePool::available_handles() const noexcept {
    return free_handles_.size();
}

}  // namespace storage
