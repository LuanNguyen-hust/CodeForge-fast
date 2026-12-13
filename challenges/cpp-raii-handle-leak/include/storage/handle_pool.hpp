#pragma once

#include <cstddef>
#include <deque>
#include <stdexcept>
#include <unordered_set>

namespace storage {

class PoolExhaustedError : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

class InvalidHandleError : public std::invalid_argument {
public:
    using std::invalid_argument::invalid_argument;
};

class HandlePool {
public:
    static constexpr std::size_t kDefaultMaxHandles = 4;

    explicit HandlePool(std::size_t max_handles = kDefaultMaxHandles);

    HandlePool(const HandlePool&) = delete;
    HandlePool& operator=(const HandlePool&) = delete;

    // Acquires an available handle from the pool, or throws PoolExhaustedError.
    int acquire();

    // Releases a previously acquired handle back to the pool.
    // Throws InvalidHandleError for handles that do not belong to this pool;
    // releasing an already-free valid pool handle is an idempotent no-op.
    void release(int handle);

    std::size_t capacity() const noexcept;
    std::size_t active_handles() const noexcept;
    std::size_t available_handles() const noexcept;

private:
    static constexpr int kBaseHandleId = 100;

    std::size_t max_handles_;
    std::deque<int> free_handles_;
    std::unordered_set<int> in_use_handles_;
};

}  // namespace storage
