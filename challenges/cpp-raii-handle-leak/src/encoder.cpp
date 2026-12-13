#include "storage/encoder.hpp"

#include <string>

namespace storage {

std::string LengthPrefixedEncoder::encode(const SegmentRecord& record) {
    for (char ch : record.key) {
        if (ch == '\0' || ch == '\n') {
            throw EncodingError("Record key contains illegal control character");
        }
    }

    if (record.payload.find('\0') != std::string::npos) {
        throw EncodingError("Record payload contains illegal NUL byte");
    }

    std::string framed;
    framed.reserve(record.key.size() + record.payload.size() + 32);
    framed += std::to_string(record.key.size());
    framed.push_back(':');
    framed += record.key;
    framed.push_back(':');
    framed += std::to_string(record.payload.size());
    framed.push_back(':');
    framed += record.payload;
    framed.push_back('\n');
    return framed;
}

}  // namespace storage
