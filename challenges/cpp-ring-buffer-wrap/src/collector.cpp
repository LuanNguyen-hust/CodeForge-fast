#include "telemetry/collector.hpp"

#include <algorithm>

namespace telemetry {

MetricsCollector::MetricsCollector(std::size_t buffer_capacity)
    : buffer_(buffer_capacity), dropped_(0) {}

bool MetricsCollector::record(const TelemetrySample& sample) {
    if (!buffer_.try_push(sample)) {
        ++dropped_;
        return false;
    }
    return true;
}

std::vector<TelemetrySample> MetricsCollector::drain(std::size_t max_items) {
    const std::size_t to_drain = std::min(max_items, buffer_.size());
    std::vector<TelemetrySample> batch;
    batch.reserve(to_drain);
    for (std::size_t i = 0; i < to_drain; ++i) {
        auto item = buffer_.try_pop();
        if (!item.has_value()) {
            break;
        }
        batch.push_back(*item);
    }
    return batch;
}

std::size_t MetricsCollector::pending() const noexcept {
    return buffer_.size();
}

std::size_t MetricsCollector::capacity() const noexcept {
    return buffer_.capacity();
}

std::size_t MetricsCollector::dropped_count() const noexcept {
    return dropped_;
}

}  // namespace telemetry
