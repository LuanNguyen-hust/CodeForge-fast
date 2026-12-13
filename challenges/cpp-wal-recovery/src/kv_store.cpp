#include "wal/kv_store.hpp"

#include <vector>

namespace wal {

KvStore::KvStore(std::filesystem::path wal_path) : log_(std::move(wal_path)) {
    recovery_stats_ = log_.replay([this](const WalRecord& rec) {
        if (rec.type == RecordType::PUT) {
            entries_[rec.key] = rec.value;
        }
    });
}

bool KvStore::put(const std::string& key, const std::string& value) {
    if (!log_.append(WalRecord{RecordType::PUT, key, value})) {
        return false;
    }
    entries_[key] = value;
    return true;
}

bool KvStore::erase(const std::string& key) {
    return entries_.erase(key) > 0;
}

std::optional<std::string> KvStore::get(const std::string& key) const {
    const auto it = entries_.find(key);
    if (it == entries_.end()) {
        return std::nullopt;
    }
    return it->second;
}

std::size_t KvStore::size() const {
    return entries_.size();
}

void KvStore::compact() {
    std::vector<WalRecord> live_records;
    live_records.reserve(entries_.size());
    for (const auto& [key, value] : entries_) {
        live_records.push_back(WalRecord{RecordType::PUT, key, value});
    }
    log_.rewrite(live_records);
}

RecoveryStats KvStore::recovery_stats() const {
    return recovery_stats_;
}

}  // namespace wal
