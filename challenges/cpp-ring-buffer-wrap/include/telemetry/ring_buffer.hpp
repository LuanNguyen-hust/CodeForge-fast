#pragma once

#include <cstddef>
#include <optional>
#include <vector>

#include "telemetry/sample.hpp"

namespace telemetry {

// Fixed-capacity FIFO circular buffer for telemetry samples.
// Holds up to exact capacity() elements and rejects pushes when full.
class RingBuffer {
public:
    explicit RingBuffer(std::size_t capacity);

    bool try_push(const TelemetrySample& sample);
    std::optional<TelemetrySample> try_pop();

    std::size_t size() const noexcept;
    std::size_t capacity() const noexcept;
    bool empty() const noexcept;
    bool full() const noexcept;
    void clear() noexcept;

private:
    std::vector<TelemetrySample> buffer_;
    std::size_t capacity_;
    std::size_t head_{0};
    std::size_t tail_{0};
};

}  // namespace telemetry
