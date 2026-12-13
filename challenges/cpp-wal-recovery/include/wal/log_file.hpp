#pragma once

#include <cstddef>
#include <filesystem>
#include <fstream>
#include <functional>
#include <vector>

#include "wal/record.hpp"

namespace wal {

struct RecoveryStats {
    std::size_t records_replayed{0};
    std::size_t truncated_bytes{0};
    bool corruption_detected{false};
};

class WalLogFile {
public:
    explicit WalLogFile(std::filesystem::path path);

    bool append(const WalRecord& record);
    RecoveryStats replay(const std::function<void(const WalRecord&)>& visitor);
    bool rewrite(const std::vector<WalRecord>& records);

    std::size_t file_size() const;
    const std::filesystem::path& path() const noexcept;

private:
    bool ensure_open();

    std::filesystem::path path_;
    std::ofstream writer_;
};

}  // namespace wal
