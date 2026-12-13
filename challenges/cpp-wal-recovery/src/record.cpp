#include "wal/record.hpp"

#include <cstring>

#include "wal/checksum.hpp"

namespace wal {

void write_u32_le(uint8_t* dst, uint32_t value) {
    dst[0] = static_cast<uint8_t>(value & 0xFFU);
    dst[1] = static_cast<uint8_t>((value >> 8U) & 0xFFU);
    dst[2] = static_cast<uint8_t>((value >> 16U) & 0xFFU);
    dst[3] = static_cast<uint8_t>((value >> 24U) & 0xFFU);
}

uint32_t read_u32_le(const uint8_t* src) {
    return static_cast<uint32_t>(src[0]) |
           (static_cast<uint32_t>(src[1]) << 8U) |
           (static_cast<uint32_t>(src[2]) << 16U) |
           (static_cast<uint32_t>(src[3]) << 24U);
}

std::vector<uint8_t> encode_record(const WalRecord& record) {
    const auto key_len = static_cast<uint32_t>(record.key.size());
    const auto val_len = static_cast<uint32_t>(record.value.size());

    std::vector<uint8_t> frame(kFrameHeaderSize + record.key.size() + record.value.size());
    frame[4] = static_cast<uint8_t>(record.type);
    write_u32_le(frame.data() + 5, key_len);
    write_u32_le(frame.data() + 9, val_len);

    if (!record.key.empty()) {
        std::memcpy(frame.data() + kFrameHeaderSize, record.key.data(), record.key.size());
    }
    if (!record.value.empty()) {
        std::memcpy(frame.data() + kFrameHeaderSize + record.key.size(),
                    record.value.data(),
                    record.value.size());
    }

    const uint32_t checksum = crc32(frame.data() + 4, frame.size() - 4);
    write_u32_le(frame.data(), checksum);
    return frame;
}

}  // namespace wal
