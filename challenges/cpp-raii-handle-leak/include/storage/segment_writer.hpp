#pragma once

#include <cstddef>

#include "storage/encoder.hpp"
#include "storage/handle_pool.hpp"

namespace storage {

struct WriteResult {
    bool accepted = false;
    int handle_used = -1;
    std::size_t bytes_written = 0;
};

class SegmentWriter {
public:
    static constexpr std::size_t kDefaultMaxPayloadBytes = 4096;

    SegmentWriter(HandlePool& pool,
                  RecordEncoder& encoder,
                  std::size_t max_payload_bytes = kDefaultMaxPayloadBytes);

    // Validates, encodes, and writes a record using a handle from HandlePool.
    // - Empty key or payload.size() > max_payload_bytes() returns {false, -1, 0}
    //   without incrementing committed_count().
    // - EncodingError thrown by RecordEncoder::encode() propagates to the caller
    //   without incrementing committed_count().
    // - Valid records return {true, handle_used, bytes_written} and increment
    //   committed_count().
    WriteResult write_record(const SegmentRecord& record);

    std::size_t committed_count() const noexcept;
    std::size_t total_bytes_written() const noexcept;
    std::size_t max_payload_bytes() const noexcept;

private:
    HandlePool& pool_;
    RecordEncoder& encoder_;
    std::size_t max_payload_bytes_;
    std::size_t committed_count_ = 0;
    std::size_t total_bytes_written_ = 0;
};

}  // namespace storage
