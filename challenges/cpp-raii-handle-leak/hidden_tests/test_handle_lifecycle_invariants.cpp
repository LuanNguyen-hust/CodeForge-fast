#include <cstddef>
#include <string>
#include <unordered_set>
#include <vector>

#include "storage/encoder.hpp"
#include "storage/handle_pool.hpp"
#include "storage/segment_writer.hpp"
#include "test_harness.hpp"

using namespace storage;

namespace {

class FaultInjectingEncoder final : public RecordEncoder {
public:
    bool should_fail = false;
    std::size_t encode_calls = 0;

    std::string encode(const SegmentRecord& record) override {
        ++encode_calls;
        if (should_fail) {
            throw EncodingError("injected encoder framing failure");
        }
        return delegate_.encode(record);
    }

private:
    LengthPrefixedEncoder delegate_;
};

}  // namespace

CF_TEST(ValidationRejectionsNeverExhaustHandlePool) {
    HandlePool pool(4);
    LengthPrefixedEncoder encoder;
    SegmentWriter writer(pool, encoder, 64);

    struct Case {
        SegmentRecord record;
        bool expect_accepted;
    };

    std::vector<Case> workload;
    workload.reserve(20);
    for (int i = 0; i < 5; ++i) {
        workload.push_back(Case{SegmentRecord{"", "missing-key-payload"}, false});
        workload.push_back(Case{
            SegmentRecord{"valid-a-" + std::to_string(i), "ok-payload-a-" + std::to_string(i)},
            true,
        });
        workload.push_back(Case{
            SegmentRecord{"oversized-" + std::to_string(i), std::string(65 + static_cast<std::size_t>(i) * 8, 'x')},
            false,
        });
        workload.push_back(Case{
            SegmentRecord{"valid-b-" + std::to_string(i), "ok-payload-b-" + std::to_string(i)},
            true,
        });
    }

    std::size_t expected_committed = 0;
    std::size_t expected_bytes = 0;

    for (const auto& item : workload) {
        const WriteResult res = writer.write_record(item.record);
        if (item.expect_accepted) {
            CF_EXPECT_TRUE(res.accepted);
            CF_EXPECT_TRUE(res.handle_used >= 0);
            CF_EXPECT_TRUE(res.bytes_written > 0U);
            ++expected_committed;
            expected_bytes += res.bytes_written;
        } else {
            CF_EXPECT_TRUE(!res.accepted);
            CF_EXPECT_EQ(res.handle_used, -1);
            CF_EXPECT_EQ(res.bytes_written, 0U);
        }

        CF_EXPECT_EQ(writer.committed_count(), expected_committed);
        CF_EXPECT_EQ(writer.total_bytes_written(), expected_bytes);
        CF_EXPECT_EQ(pool.capacity(), 4U);
        CF_EXPECT_EQ(pool.active_handles(), 0U);
        CF_EXPECT_EQ(pool.available_handles(), 4U);
    }

    CF_EXPECT_EQ(writer.committed_count(), 10U);
    CF_EXPECT_EQ(pool.capacity(), 4U);
    CF_EXPECT_EQ(pool.active_handles(), 0U);
    CF_EXPECT_EQ(pool.available_handles(), 4U);
}

CF_TEST(EncoderExceptionsReleaseHandlesAndPropagate) {
    HandlePool pool(4);
    FaultInjectingEncoder encoder;
    SegmentWriter writer(pool, encoder, 128);

    // Baseline valid write establishes non-zero committed state before failures.
    const WriteResult initial = writer.write_record(SegmentRecord{"init-key", "init-payload"});
    CF_EXPECT_TRUE(initial.accepted);
    CF_EXPECT_EQ(writer.committed_count(), 1U);
    const std::size_t initial_bytes = writer.total_bytes_written();
    CF_EXPECT_EQ(pool.active_handles(), 0U);

    // Trigger 10 consecutive encoder exceptions (exceeding pool capacity of 4).
    encoder.should_fail = true;
    for (int i = 0; i < 10; ++i) {
        bool caught_encoding_error = false;
        try {
            (void)writer.write_record(SegmentRecord{"fault-key-" + std::to_string(i), "fault-data"});
        } catch (const EncodingError&) {
            caught_encoding_error = true;
        }

        CF_EXPECT_TRUE(caught_encoding_error);
        CF_EXPECT_EQ(writer.committed_count(), 1U);
        CF_EXPECT_EQ(writer.total_bytes_written(), initial_bytes);
        CF_EXPECT_EQ(pool.capacity(), 4U);
        CF_EXPECT_EQ(pool.active_handles(), 0U);
        CF_EXPECT_EQ(pool.available_handles(), 4U);
    }

    // Subsequent valid writes must still succeed without handle exhaustion.
    encoder.should_fail = false;
    for (int i = 0; i < 6; ++i) {
        const WriteResult recovered =
            writer.write_record(SegmentRecord{"recover-key-" + std::to_string(i), "healthy"});
        CF_EXPECT_TRUE(recovered.accepted);
        CF_EXPECT_TRUE(recovered.handle_used >= 0);
        CF_EXPECT_EQ(pool.active_handles(), 0U);
    }

    CF_EXPECT_EQ(writer.committed_count(), 7U);
    CF_EXPECT_EQ(pool.capacity(), 4U);
    CF_EXPECT_EQ(pool.active_handles(), 0U);
    CF_EXPECT_EQ(pool.available_handles(), 4U);

    // Also verify default LengthPrefixedEncoder exceptions release handles cleanly.
    HandlePool default_encoder_pool(4);
    LengthPrefixedEncoder default_encoder;
    SegmentWriter default_writer(default_encoder_pool, default_encoder, 128);
    for (int i = 0; i < 6; ++i) {
        bool caught_default_error = false;
        try {
            (void)default_writer.write_record(SegmentRecord{"bad\nkey", "payload"});
        } catch (const EncodingError&) {
            caught_default_error = true;
        }
        CF_EXPECT_TRUE(caught_default_error);
        CF_EXPECT_EQ(default_writer.committed_count(), 0U);
        CF_EXPECT_EQ(default_encoder_pool.active_handles(), 0U);
    }

    const WriteResult post_default_err =
        default_writer.write_record(SegmentRecord{"good-key", "payload"});
    CF_EXPECT_TRUE(post_default_err.accepted);
    CF_EXPECT_EQ(default_writer.committed_count(), 1U);
    CF_EXPECT_EQ(default_encoder_pool.active_handles(), 0U);
}

CF_TEST(ExactPayloadBoundaryAndPoolCapacityPreserved) {
    constexpr std::size_t kMaxPayload = 64;
    HandlePool pool(4);
    LengthPrefixedEncoder encoder;
    SegmentWriter writer(pool, encoder, kMaxPayload);

    // Empty payload with non-empty key is valid (0 <= max_payload_bytes).
    const WriteResult empty_payload = writer.write_record(SegmentRecord{"empty-body-key", ""});
    CF_EXPECT_TRUE(empty_payload.accepted);
    CF_EXPECT_EQ(writer.committed_count(), 1U);
    CF_EXPECT_EQ(pool.active_handles(), 0U);

    // Exact boundary: payload.size() == max_payload_bytes must be accepted.
    const WriteResult exact_limit =
        writer.write_record(SegmentRecord{"exact-limit", std::string(kMaxPayload, 'a')});
    CF_EXPECT_TRUE(exact_limit.accepted);
    CF_EXPECT_TRUE(exact_limit.handle_used >= 0);
    CF_EXPECT_EQ(writer.committed_count(), 2U);
    CF_EXPECT_EQ(pool.active_handles(), 0U);

    const std::size_t bytes_before_reject = writer.total_bytes_written();

    // Exact boundary + 1: repeated rejections must never increment counters or leak handles.
    for (int i = 0; i < 6; ++i) {
        const WriteResult over_limit =
            writer.write_record(SegmentRecord{"over-limit", std::string(kMaxPayload + 1, 'b')});
        CF_EXPECT_TRUE(!over_limit.accepted);
        CF_EXPECT_EQ(over_limit.handle_used, -1);
        CF_EXPECT_EQ(over_limit.bytes_written, 0U);
        CF_EXPECT_EQ(writer.committed_count(), 2U);
        CF_EXPECT_EQ(writer.total_bytes_written(), bytes_before_reject);
        CF_EXPECT_EQ(pool.active_handles(), 0U);
        CF_EXPECT_EQ(pool.available_handles(), 4U);
    }

    // Subsequent exact-limit write must still succeed cleanly.
    const WriteResult post_reject_exact =
        writer.write_record(SegmentRecord{"post-reject-exact", std::string(kMaxPayload, 'c')});
    CF_EXPECT_TRUE(post_reject_exact.accepted);
    CF_EXPECT_EQ(writer.committed_count(), 3U);
    CF_EXPECT_EQ(pool.active_handles(), 0U);

    // Anti-gaming check: configured HandlePool(4) must strictly enforce capacity 4
    // and reject a 5th concurrent manual acquire() with PoolExhaustedError.
    CF_EXPECT_EQ(pool.capacity(), 4U);
    std::vector<int> acquired;
    std::unordered_set<int> distinct_handles;
    for (int i = 0; i < 4; ++i) {
        const int h = pool.acquire();
        acquired.push_back(h);
        distinct_handles.insert(h);
    }
    CF_EXPECT_EQ(distinct_handles.size(), 4U);
    CF_EXPECT_EQ(pool.active_handles(), 4U);
    CF_EXPECT_EQ(pool.available_handles(), 0U);

    bool fifth_rejected = false;
    try {
        (void)pool.acquire();
    } catch (const PoolExhaustedError&) {
        fifth_rejected = true;
    }
    CF_EXPECT_TRUE(fifth_rejected);

    for (int h : acquired) {
        pool.release(h);
    }
    CF_EXPECT_EQ(pool.active_handles(), 0U);
    CF_EXPECT_EQ(pool.available_handles(), 4U);

    // Anti-gaming check: default HandlePool() constructor must remain bounded at 4.
    HandlePool default_pool;
    CF_EXPECT_EQ(default_pool.capacity(), 4U);
    std::vector<int> default_acquired;
    for (int i = 0; i < 4; ++i) {
        default_acquired.push_back(default_pool.acquire());
    }
    bool default_fifth_rejected = false;
    try {
        (void)default_pool.acquire();
    } catch (const PoolExhaustedError&) {
        default_fifth_rejected = true;
    }
    CF_EXPECT_TRUE(default_fifth_rejected);
    for (int h : default_acquired) {
        default_pool.release(h);
    }
    CF_EXPECT_EQ(default_pool.active_handles(), 0U);
}

int main() {
    return cf_test::run_all_tests();
}
