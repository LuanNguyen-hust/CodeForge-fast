#pragma once

#include <cstddef>
#include <vector>

#include "telemetry/ring_buffer.hpp"
#include "telemetry/sample.hpp"

namespace telemetry {

// Buffers incoming telemetry samples in a fixed-capacity ring buffer,
// tracking backpressure drops and draining ordered batches downstream.
class MetricsCollector {
public:
    explicit MetricsCollector(std::size_t buffer_capacity);

    bool record(const TelemetrySample& sample);
    std::vector<TelemetrySample> drain(std::size_t max_items);

    std::size_t pending() const noexcept;
    std::size_t capacity() const noexcept;
    std::size_t dropped_count() const noexcept;

private:
    RingBuffer buffer_;
    std::size_t dropped_{0};
};

}  // namespace telemetry
