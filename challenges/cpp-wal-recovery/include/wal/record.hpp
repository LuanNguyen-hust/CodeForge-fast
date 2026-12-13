#pragma once

#include <cstddef>
#include <cstdint>
#include <string>
#include <vector>

namespace wal {

enum class RecordType : uint8_t {
    PUT = 1,
    DEL = 2,
};

struct WalRecord {
    RecordType type;
    std::string key;
    std::string value;
};

// Little-endian binary frame layout:
//   [0..3]  uint32_t crc32   (IEEE CRC-32 over bytes [4 .. 13 + key_len + val_len))
//   [4]     uint8_t  type    (1 = PUT, 2 = DEL)
//   [5..8]  uint32_t key_len
//   [9..12] uint32_t val_len
//   [13..]  key bytes followed by value bytes
constexpr std::size_t kFrameHeaderSize = 13;

std::vector<uint8_t> encode_record(const WalRecord& record);

void write_u32_le(uint8_t* dst, uint32_t value);
uint32_t read_u32_le(const uint8_t* src);

}  // namespace wal
