#pragma once

#include <cstdint>

namespace telemetry {

struct TelemetrySample {
    std::uint64_t seq{0};
    std::int64_t value{0};

    bool operator==(const TelemetrySample&) const = default;
};

}  // namespace telemetry
