#pragma once

#include <stdexcept>
#include <string>

namespace storage {

struct SegmentRecord {
    std::string key;
    std::string payload;
};

class EncodingError : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

class RecordEncoder {
public:
    virtual ~RecordEncoder() = default;

    // Serializes a record into framed segment bytes.
    // May throw EncodingError on malformed inputs or encoder faults.
    virtual std::string encode(const SegmentRecord& record) = 0;
};

class LengthPrefixedEncoder final : public RecordEncoder {
public:
    std::string encode(const SegmentRecord& record) override;
};

}  // namespace storage
