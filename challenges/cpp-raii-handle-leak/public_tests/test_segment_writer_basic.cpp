#include <cstddef>
#include <string>

#include "storage/encoder.hpp"
#include "storage/handle_pool.hpp"
#include "storage/segment_writer.hpp"
#include "test_harness.hpp"

using namespace storage;

CF_TEST(SequentialValidWritesReuseBoundedHandlePool) {
    HandlePool pool(4);
    LengthPrefixedEncoder encoder;
    SegmentWriter writer(pool, encoder);

    std::size_t expected_total_bytes = 0;
    for (int i = 0; i < 10; ++i) {
        const SegmentRecord record{
            "segment-key-" + std::to_string(i),
            "payload-body-" + std::to_string(i),
        };
        const WriteResult res = writer.write_record(record);
        CF_EXPECT_TRUE(res.accepted);
        CF_EXPECT_TRUE(res.handle_used >= 0);
        CF_EXPECT_TRUE(res.bytes_written > 0U);
        expected_total_bytes += res.bytes_written;
        CF_EXPECT_EQ(pool.active_handles(), 0U);
    }

    CF_EXPECT_EQ(writer.committed_count(), 10U);
    CF_EXPECT_EQ(writer.total_bytes_written(), expected_total_bytes);
    CF_EXPECT_EQ(pool.active_handles(), 0U);
    CF_EXPECT_EQ(pool.available_handles(), pool.capacity());
}

CF_TEST(DefaultConfigurationAndFramingWorkOnValidRecord) {
    HandlePool pool;
    LengthPrefixedEncoder encoder;
    SegmentWriter writer(pool, encoder);

    CF_EXPECT_EQ(writer.max_payload_bytes(), SegmentWriter::kDefaultMaxPayloadBytes);

    const SegmentRecord record{"tenant:alpha/chunk-0", "hello-storage"};
    const std::string expected_frame = encoder.encode(record);

    const WriteResult res = writer.write_record(record);
    CF_EXPECT_TRUE(res.accepted);
    CF_EXPECT_TRUE(res.handle_used >= 0);
    CF_EXPECT_EQ(res.bytes_written, expected_frame.size());
    CF_EXPECT_EQ(writer.committed_count(), 1U);
    CF_EXPECT_EQ(writer.total_bytes_written(), expected_frame.size());
    CF_EXPECT_EQ(pool.active_handles(), 0U);
}

int main() {
    return cf_test::run_all_tests();
}
