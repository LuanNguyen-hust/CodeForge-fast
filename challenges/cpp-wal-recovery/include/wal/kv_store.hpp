#pragma once

#include <cstddef>
#include <filesystem>
#include <optional>
#include <string>
#include <unordered_map>

#include "wal/log_file.hpp"

namespace wal {

class KvStore {
public:
    explicit KvStore(std::filesystem::path wal_path);

    bool put(const std::string& key, const std::string& value);
    bool erase(const std::string& key);
    std::optional<std::string> get(const std::string& key) const;
    std::size_t size() const;
    void compact();
    RecoveryStats recovery_stats() const;

private:
    WalLogFile log_;
    std::unordered_map<std::string, std::string> entries_;
    RecoveryStats recovery_stats_{};
};

}  // namespace wal
