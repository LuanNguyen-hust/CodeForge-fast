#include "storage/segment_writer.hpp"

#include <string>

namespace storage {

SegmentWriter::SegmentWriter(HandlePool& pool,
                             RecordEncoder& encoder,
                             std::size_t max_payload_bytes)
    : pool_(pool), encoder_(encoder), max_payload_bytes_(max_payload_bytes) {}

WriteResult SegmentWriter::write_record(const SegmentRecord& record) {
    const int handle = pool_.acquire();

    if (record.key.empty()) {
        return WriteResult{false, -1, 0};
    }

    if (record.payload.size() > max_payload_bytes_) {
        return WriteResult{false, -1, 0};
    }

    const std::string framed = encoder_.encode(record);

    ++committed_count_;
    total_bytes_written_ += framed.size();

    pool_.release(handle);
    return WriteResult{true, handle, framed.size()};
}

std::size_t SegmentWriter::committed_count() const noexcept {
    return committed_count_;
}

std::size_t SegmentWriter::total_bytes_written() const noexcept {
    return total_bytes_written_;
}

std::size_t SegmentWriter::max_payload_bytes() const noexcept {
    return max_payload_bytes_;
}

}  // namespace storage
