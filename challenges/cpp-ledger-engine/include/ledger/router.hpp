#pragma once

#include <cstddef>

#include "ledger/types.hpp"

namespace ledger {

class ShardRouter {
public:
    explicit ShardRouter(std::size_t shard_count);

    [[nodiscard]] std::size_t shard_count() const noexcept { return shard_count_; }
    [[nodiscard]] ShardId shard_for(const AccountId& account_id) const noexcept;

private:
    std::size_t shard_count_;
};

}  // namespace ledger
