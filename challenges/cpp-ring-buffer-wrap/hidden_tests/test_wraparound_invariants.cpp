#include <cstdint>
#include <vector>

#include "telemetry/collector.hpp"
#include "telemetry/ring_buffer.hpp"
#include "test_harness.hpp"

using namespace telemetry;

CF_TEST(ExactCapacityFillAndOverflowRejection) {
    RingBuffer buf(4);
    for (std::uint64_t seq = 1; seq <= 4; ++seq) {
        CF_EXPECT_TRUE(buf.try_push(TelemetrySample{seq, static_cast<std::int64_t>(seq * 10)}));
        CF_EXPECT_EQ(buf.size(), static_cast<std::size_t>(seq));
        CF_EXPECT_EQ(buf.capacity(), 4U);
        CF_EXPECT_TRUE(!buf.empty());
        CF_EXPECT_EQ(buf.full(), seq == 4);
    }

    // 5th push must be rejected without mutating stored elements or growing capacity.
    CF_EXPECT_TRUE(!buf.try_push(TelemetrySample{5, 50}));
    CF_EXPECT_EQ(buf.size(), 4U);
    CF_EXPECT_EQ(buf.capacity(), 4U);
    CF_EXPECT_TRUE(buf.full());
    CF_EXPECT_TRUE(!buf.empty());

    // Verify all 4 items pop in exact FIFO order and leave buffer cleanly empty.
    for (std::uint64_t seq = 1; seq <= 4; ++seq) {
        auto popped = buf.try_pop();
        CF_EXPECT_TRUE(popped.has_value());
        CF_EXPECT_EQ(*popped, (TelemetrySample{seq, static_cast<std::int64_t>(seq * 10)}));
        CF_EXPECT_EQ(buf.size(), static_cast<std::size_t>(4 - seq));
        CF_EXPECT_TRUE(!buf.full());
    }
    CF_EXPECT_TRUE(buf.empty());
    CF_EXPECT_TRUE(!buf.try_pop().has_value());

    // Mirror exact-capacity + single overflow through MetricsCollector.
    MetricsCollector collector(4);
    for (std::uint64_t seq = 1; seq <= 4; ++seq) {
        CF_EXPECT_TRUE(collector.record(TelemetrySample{seq, static_cast<std::int64_t>(seq * 10)}));
    }
    CF_EXPECT_EQ(collector.pending(), 4U);
    CF_EXPECT_EQ(collector.capacity(), 4U);
    CF_EXPECT_EQ(collector.dropped_count(), 0U);

    CF_EXPECT_TRUE(!collector.record(TelemetrySample{5, 50}));
    CF_EXPECT_EQ(collector.dropped_count(), 1U);
    CF_EXPECT_EQ(collector.pending(), 4U);
    CF_EXPECT_EQ(collector.capacity(), 4U);

    auto drained = collector.drain(4);
    CF_EXPECT_EQ(drained.size(), 4U);
    for (std::size_t i = 0; i < 4; ++i) {
        const auto seq = static_cast<std::uint64_t>(i + 1);
        CF_EXPECT_EQ(drained[i], (TelemetrySample{seq, static_cast<std::int64_t>(seq * 10)}));
    }
    CF_EXPECT_EQ(collector.pending(), 0U);
    CF_EXPECT_EQ(collector.dropped_count(), 1U);
}

CF_TEST(RepeatedWraparoundPreservesStrictFifoOrder) {
    RingBuffer buf(5);
    std::uint64_t next_push_seq = 1;
    std::uint64_t next_pop_seq = 1;

    auto make_sample = [](std::uint64_t seq) {
        return TelemetrySample{seq, static_cast<std::int64_t>(seq) * 100 - 50};
    };

    // Seed initial offset: push 3, pop 2 -> 1 element queued at non-zero offset.
    for (int i = 0; i < 3; ++i) {
        CF_EXPECT_TRUE(buf.try_push(make_sample(next_push_seq++)));
    }
    CF_EXPECT_EQ(buf.size(), 3U);

    for (int i = 0; i < 2; ++i) {
        auto item = buf.try_pop();
        CF_EXPECT_TRUE(item.has_value());
        CF_EXPECT_EQ(*item, make_sample(next_pop_seq++));
    }
    CF_EXPECT_EQ(buf.size(), 1U);

    // Run 20 continuous wraparound cycles hitting exact capacity twice per cycle across all slot offsets.
    for (int cycle = 0; cycle < 20; ++cycle) {
        CF_EXPECT_EQ(buf.size(), 1U);
        CF_EXPECT_TRUE(!buf.empty());
        CF_EXPECT_TRUE(!buf.full());

        // Push 4 -> wraps around to exact full (size == 5).
        for (int i = 0; i < 4; ++i) {
            CF_EXPECT_TRUE(buf.try_push(make_sample(next_push_seq++)));
        }
        CF_EXPECT_EQ(buf.size(), 5U);
        CF_EXPECT_EQ(buf.capacity(), 5U);
        CF_EXPECT_TRUE(buf.full());
        CF_EXPECT_TRUE(!buf.empty());

        // Overflow write at wrapped full state must be rejected without mutating buffer.
        CF_EXPECT_TRUE(!buf.try_push(TelemetrySample{999'999, -1}));
        CF_EXPECT_EQ(buf.size(), 5U);
        CF_EXPECT_TRUE(buf.full());

        // Drain 3 -> leaves 2 queued.
        for (int i = 0; i < 3; ++i) {
            auto item = buf.try_pop();
            CF_EXPECT_TRUE(item.has_value());
            CF_EXPECT_EQ(*item, make_sample(next_pop_seq++));
        }
        CF_EXPECT_EQ(buf.size(), 2U);
        CF_EXPECT_TRUE(!buf.full());
        CF_EXPECT_TRUE(!buf.empty());

        // Push 3 -> wraps around to exact full (size == 5) at another offset.
        for (int i = 0; i < 3; ++i) {
            CF_EXPECT_TRUE(buf.try_push(make_sample(next_push_seq++)));
        }
        CF_EXPECT_EQ(buf.size(), 5U);
        CF_EXPECT_TRUE(buf.full());
        CF_EXPECT_TRUE(!buf.try_push(TelemetrySample{888'888, -2}));
        CF_EXPECT_EQ(buf.size(), 5U);

        // Drain 4 -> leaves 1 queued (advances read offset by 7 == 2 mod 5 each cycle).
        for (int i = 0; i < 4; ++i) {
            auto item = buf.try_pop();
            CF_EXPECT_TRUE(item.has_value());
            CF_EXPECT_EQ(*item, make_sample(next_pop_seq++));
        }
        CF_EXPECT_EQ(buf.size(), 1U);
    }

    // Drain final remaining element and confirm zero loss or reordering.
    auto last = buf.try_pop();
    CF_EXPECT_TRUE(last.has_value());
    CF_EXPECT_EQ(*last, make_sample(next_pop_seq++));
    CF_EXPECT_EQ(next_pop_seq, next_push_seq);
    CF_EXPECT_TRUE(buf.empty());
    CF_EXPECT_TRUE(!buf.full());
    CF_EXPECT_EQ(buf.size(), 0U);
    CF_EXPECT_TRUE(!buf.try_pop().has_value());
}

CF_TEST(SingleSlotCapacityBoundaryAndClearReset) {
    RingBuffer single(1);
    CF_EXPECT_EQ(single.capacity(), 1U);
    CF_EXPECT_EQ(single.size(), 0U);
    CF_EXPECT_TRUE(single.empty());
    CF_EXPECT_TRUE(!single.full());
    CF_EXPECT_TRUE(!single.try_pop().has_value());

    for (std::uint64_t round = 1; round <= 5; ++round) {
        const TelemetrySample expected{round, static_cast<std::int64_t>(round * 77)};
        CF_EXPECT_TRUE(single.try_push(expected));
        CF_EXPECT_EQ(single.size(), 1U);
        CF_EXPECT_TRUE(single.full());
        CF_EXPECT_TRUE(!single.empty());

        // Second push into full capacity-1 buffer must fail without overwriting.
        CF_EXPECT_TRUE(!single.try_push(TelemetrySample{round + 1000, -999}));
        CF_EXPECT_EQ(single.size(), 1U);
        CF_EXPECT_TRUE(single.full());

        auto popped = single.try_pop();
        CF_EXPECT_TRUE(popped.has_value());
        CF_EXPECT_EQ(*popped, expected);
        CF_EXPECT_EQ(single.size(), 0U);
        CF_EXPECT_TRUE(single.empty());
        CF_EXPECT_TRUE(!single.full());
    }

    // Verify clear() resets a full single-slot buffer cleanly.
    CF_EXPECT_TRUE(single.try_push(TelemetrySample{50, 500}));
    CF_EXPECT_TRUE(single.full());
    single.clear();
    CF_EXPECT_TRUE(single.empty());
    CF_EXPECT_TRUE(!single.full());
    CF_EXPECT_EQ(single.size(), 0U);
    CF_EXPECT_EQ(single.capacity(), 1U);
    CF_EXPECT_TRUE(!single.try_pop().has_value());

    CF_EXPECT_TRUE(single.try_push(TelemetrySample{51, 510}));
    auto after_clear = single.try_pop();
    CF_EXPECT_TRUE(after_clear.has_value());
    CF_EXPECT_EQ(*after_clear, (TelemetrySample{51, 510}));

    // Verify clear() mid-wraparound on a multi-slot buffer resets cleanly for subsequent full cycles.
    RingBuffer buf(4);
    CF_EXPECT_TRUE(buf.try_push(TelemetrySample{1, 1}));
    CF_EXPECT_TRUE(buf.try_push(TelemetrySample{2, 2}));
    CF_EXPECT_TRUE(buf.try_push(TelemetrySample{3, 3}));
    CF_EXPECT_TRUE(buf.try_pop().has_value());
    CF_EXPECT_TRUE(buf.try_pop().has_value());
    CF_EXPECT_TRUE(buf.try_push(TelemetrySample{4, 4}));
    CF_EXPECT_TRUE(buf.try_push(TelemetrySample{5, 5}));
    CF_EXPECT_TRUE(buf.try_push(TelemetrySample{6, 6}));
    CF_EXPECT_EQ(buf.size(), 4U);
    CF_EXPECT_TRUE(buf.full());

    buf.clear();
    CF_EXPECT_TRUE(buf.empty());
    CF_EXPECT_TRUE(!buf.full());
    CF_EXPECT_EQ(buf.size(), 0U);
    CF_EXPECT_EQ(buf.capacity(), 4U);
    CF_EXPECT_TRUE(!buf.try_pop().has_value());

    for (std::uint64_t seq = 10; seq < 14; ++seq) {
        CF_EXPECT_TRUE(buf.try_push(TelemetrySample{seq, static_cast<std::int64_t>(seq * 10)}));
    }
    CF_EXPECT_EQ(buf.size(), 4U);
    CF_EXPECT_TRUE(buf.full());
    CF_EXPECT_TRUE(!buf.try_push(TelemetrySample{99, 990}));

    for (std::uint64_t seq = 10; seq < 14; ++seq) {
        auto item = buf.try_pop();
        CF_EXPECT_TRUE(item.has_value());
        CF_EXPECT_EQ(*item, (TelemetrySample{seq, static_cast<std::int64_t>(seq * 10)}));
    }
    CF_EXPECT_TRUE(buf.empty());
}

CF_TEST(CollectorBackpressureEnforcesFixedCapacity) {
    MetricsCollector collector(4);
    CF_EXPECT_TRUE(collector.record(TelemetrySample{1, 10}));
    CF_EXPECT_TRUE(collector.record(TelemetrySample{2, 20}));
    CF_EXPECT_TRUE(collector.record(TelemetrySample{3, 30}));
    CF_EXPECT_TRUE(collector.record(TelemetrySample{4, 40}));
    CF_EXPECT_EQ(collector.pending(), 4U);
    CF_EXPECT_EQ(collector.capacity(), 4U);
    CF_EXPECT_EQ(collector.dropped_count(), 0U);

    // Reject next 3 samples under backpressure without growing capacity or losing buffered items.
    CF_EXPECT_TRUE(!collector.record(TelemetrySample{5, 50}));
    CF_EXPECT_TRUE(!collector.record(TelemetrySample{6, 60}));
    CF_EXPECT_TRUE(!collector.record(TelemetrySample{7, 70}));
    CF_EXPECT_EQ(collector.dropped_count(), 3U);
    CF_EXPECT_EQ(collector.pending(), 4U);
    CF_EXPECT_EQ(collector.capacity(), 4U);

    // Drain 2 oldest samples.
    auto batch1 = collector.drain(2);
    CF_EXPECT_EQ(batch1.size(), 2U);
    CF_EXPECT_EQ(batch1[0], (TelemetrySample{1, 10}));
    CF_EXPECT_EQ(batch1[1], (TelemetrySample{2, 20}));
    CF_EXPECT_EQ(collector.pending(), 2U);
    CF_EXPECT_EQ(collector.dropped_count(), 3U);

    // Accept 2 more samples (wrapping across the end of the fixed ring buffer), then reject overflow.
    CF_EXPECT_TRUE(collector.record(TelemetrySample{8, 80}));
    CF_EXPECT_TRUE(collector.record(TelemetrySample{9, 90}));
    CF_EXPECT_EQ(collector.pending(), 4U);
    CF_EXPECT_EQ(collector.capacity(), 4U);
    CF_EXPECT_EQ(collector.dropped_count(), 3U);

    CF_EXPECT_TRUE(!collector.record(TelemetrySample{10, 100}));
    CF_EXPECT_EQ(collector.dropped_count(), 4U);
    CF_EXPECT_EQ(collector.pending(), 4U);

    // Drain remaining 4 samples in strict FIFO order.
    auto batch2 = collector.drain(10);
    CF_EXPECT_EQ(batch2.size(), 4U);
    CF_EXPECT_EQ(batch2[0], (TelemetrySample{3, 30}));
    CF_EXPECT_EQ(batch2[1], (TelemetrySample{4, 40}));
    CF_EXPECT_EQ(batch2[2], (TelemetrySample{8, 80}));
    CF_EXPECT_EQ(batch2[3], (TelemetrySample{9, 90}));
    CF_EXPECT_EQ(collector.pending(), 0U);
    CF_EXPECT_EQ(collector.capacity(), 4U);
    CF_EXPECT_EQ(collector.dropped_count(), 4U);
    CF_EXPECT_EQ(collector.drain(4).size(), 0U);
}

int main() {
    return cf_test::run_all_tests();
}
