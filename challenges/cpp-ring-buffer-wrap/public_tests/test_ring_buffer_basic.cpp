#include <stdexcept>

#include "telemetry/collector.hpp"
#include "telemetry/ring_buffer.hpp"
#include "test_harness.hpp"

using namespace telemetry;

CF_TEST(PushAndPopPreservesFifoOrderUnderCapacity) {
    RingBuffer buf(8);
    CF_EXPECT_EQ(buf.capacity(), 8U);
    CF_EXPECT_EQ(buf.size(), 0U);
    CF_EXPECT_TRUE(buf.empty());
    CF_EXPECT_TRUE(!buf.full());
    CF_EXPECT_TRUE(!buf.try_pop().has_value());

    CF_EXPECT_TRUE(buf.try_push(TelemetrySample{1, 100}));
    CF_EXPECT_TRUE(buf.try_push(TelemetrySample{2, 200}));
    CF_EXPECT_TRUE(buf.try_push(TelemetrySample{3, 300}));
    CF_EXPECT_EQ(buf.size(), 3U);
    CF_EXPECT_TRUE(!buf.empty());
    CF_EXPECT_TRUE(!buf.full());

    auto s1 = buf.try_pop();
    auto s2 = buf.try_pop();
    auto s3 = buf.try_pop();
    CF_EXPECT_TRUE(s1.has_value());
    CF_EXPECT_TRUE(s2.has_value());
    CF_EXPECT_TRUE(s3.has_value());
    CF_EXPECT_EQ(*s1, (TelemetrySample{1, 100}));
    CF_EXPECT_EQ(*s2, (TelemetrySample{2, 200}));
    CF_EXPECT_EQ(*s3, (TelemetrySample{3, 300}));

    CF_EXPECT_TRUE(buf.empty());
    CF_EXPECT_EQ(buf.size(), 0U);
    CF_EXPECT_TRUE(!buf.try_pop().has_value());
}

CF_TEST(CollectorRecordsAndDrainsPartialBatches) {
    MetricsCollector collector(8);
    CF_EXPECT_EQ(collector.capacity(), 8U);
    CF_EXPECT_EQ(collector.pending(), 0U);
    CF_EXPECT_EQ(collector.dropped_count(), 0U);

    CF_EXPECT_TRUE(collector.record(TelemetrySample{10, 42}));
    CF_EXPECT_TRUE(collector.record(TelemetrySample{11, -7}));
    CF_EXPECT_TRUE(collector.record(TelemetrySample{12, 99}));
    CF_EXPECT_EQ(collector.pending(), 3U);
    CF_EXPECT_EQ(collector.dropped_count(), 0U);

    auto first = collector.drain(2);
    CF_EXPECT_EQ(first.size(), 2U);
    CF_EXPECT_EQ(first[0], (TelemetrySample{10, 42}));
    CF_EXPECT_EQ(first[1], (TelemetrySample{11, -7}));
    CF_EXPECT_EQ(collector.pending(), 1U);

    auto none = collector.drain(0);
    CF_EXPECT_EQ(none.size(), 0U);
    CF_EXPECT_EQ(collector.pending(), 1U);

    auto rest = collector.drain(5);
    CF_EXPECT_EQ(rest.size(), 1U);
    CF_EXPECT_EQ(rest[0], (TelemetrySample{12, 99}));
    CF_EXPECT_EQ(collector.pending(), 0U);
    CF_EXPECT_EQ(collector.dropped_count(), 0U);
}

CF_TEST(ZeroCapacityConstructionThrowsInvalidArgument) {
    bool ring_threw = false;
    try {
        RingBuffer invalid(0);
        (void)invalid;
    } catch (const std::invalid_argument&) {
        ring_threw = true;
    }
    CF_EXPECT_TRUE(ring_threw);

    bool collector_threw = false;
    try {
        MetricsCollector invalid(0);
        (void)invalid;
    } catch (const std::invalid_argument&) {
        collector_threw = true;
    }
    CF_EXPECT_TRUE(collector_threw);
}

int main() {
    return cf_test::run_all_tests();
}
