#pragma once

#include <cstddef>
#include <cstdint>

namespace wal {

// Computes standard IEEE 802.3 CRC-32 (reflected polynomial 0xEDB88320).
uint32_t crc32(const uint8_t* data, std::size_t len);

}  // namespace wal
