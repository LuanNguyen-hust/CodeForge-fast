#include "ledger/router.hpp"

#include <stdexcept>

namespace ledger {

ShardRouter::ShardRouter(std::size_t shard_count) : shard_count_(shard_count) {
    if (shard_count_ == 0) {
        throw std::invalid_argument("shard_count must be >= 1");
    }
}

ShardId ShardRouter::shard_for(const AccountId& account_id) const noexcept {
    // Stable FNV-1a 64-bit hash so account routing is deterministic across platforms.
    std::uint64_t hash = 14695981039346656037ULL;
    for (unsigned char c : account_id) {
        hash ^= static_cast<std::uint64_t>(c);
        hash *= 1099511628211ULL;
    }
    return static_cast<ShardId>(hash % shard_count_);
}

}  // namespace ledger
