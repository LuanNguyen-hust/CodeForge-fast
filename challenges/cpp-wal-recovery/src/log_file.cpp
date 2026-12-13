#include "wal/log_file.hpp"

#include <fstream>
#include <system_error>

#include "wal/record.hpp"

namespace wal {

WalLogFile::WalLogFile(std::filesystem::path path) : path_(std::move(path)) {}

bool WalLogFile::ensure_open() {
    if (writer_.is_open()) {
        return true;
    }
    if (path_.has_parent_path()) {
        std::error_code ec;
        std::filesystem::create_directories(path_.parent_path(), ec);
    }
    writer_.open(path_, std::ios::binary | std::ios::app);
    return writer_.is_open();
}

bool WalLogFile::append(const WalRecord& record) {
    if (!ensure_open()) {
        return false;
    }
    const auto frame = encode_record(record);
    writer_.write(reinterpret_cast<const char*>(frame.data()),
                  static_cast<std::streamsize>(frame.size()));
    writer_.flush();
    return writer_.good();
}

RecoveryStats WalLogFile::replay(const std::function<void(const WalRecord&)>& visitor) {
    RecoveryStats stats{};
    if (!std::filesystem::exists(path_)) {
        return stats;
    }

    std::ifstream in(path_, std::ios::binary);
    if (!in.is_open()) {
        return stats;
    }

    while (true) {
        uint8_t header[kFrameHeaderSize]{};
        in.read(reinterpret_cast<char*>(header), static_cast<std::streamsize>(kFrameHeaderSize));
        if (in.gcount() < static_cast<std::streamsize>(kFrameHeaderSize)) {
            break;
        }

        const auto type = static_cast<RecordType>(header[4]);
        const uint32_t key_len = read_u32_le(header + 5);
        const uint32_t val_len = read_u32_le(header + 9);

        std::string key(key_len, '\0');
        std::string value(val_len, '\0');
        if (key_len > 0) {
            in.read(key.data(), static_cast<std::streamsize>(key_len));
            if (in.gcount() < static_cast<std::streamsize>(key_len)) {
                break;
            }
        }
        if (val_len > 0) {
            in.read(value.data(), static_cast<std::streamsize>(val_len));
            if (in.gcount() < static_cast<std::streamsize>(val_len)) {
                break;
            }
        }

        visitor(WalRecord{type, std::move(key), std::move(value)});
        ++stats.records_replayed;
    }

    return stats;
}

bool WalLogFile::rewrite(const std::vector<WalRecord>& records) {
    if (path_.has_parent_path()) {
        std::error_code ec;
        std::filesystem::create_directories(path_.parent_path(), ec);
    }

    const auto tmp_path = std::filesystem::path(path_.string() + ".tmp");
    {
        std::ofstream out(tmp_path, std::ios::binary | std::ios::trunc);
        if (!out.is_open()) {
            return false;
        }
        for (const auto& record : records) {
            const auto frame = encode_record(record);
            out.write(reinterpret_cast<const char*>(frame.data()),
                      static_cast<std::streamsize>(frame.size()));
        }
        out.flush();
        if (!out.good()) {
            return false;
        }
    }

    std::error_code ec;
    std::filesystem::rename(tmp_path, path_, ec);
    return !ec;
}

std::size_t WalLogFile::file_size() const {
    std::error_code ec;
    if (!std::filesystem::exists(path_, ec)) {
        return 0;
    }
    const auto sz = std::filesystem::file_size(path_, ec);
    return ec ? 0 : static_cast<std::size_t>(sz);
}

const std::filesystem::path& WalLogFile::path() const noexcept {
    return path_;
}

}  // namespace wal
