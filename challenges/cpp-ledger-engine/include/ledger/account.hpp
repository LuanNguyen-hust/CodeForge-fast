#pragma once

#include <cstdint>

#include "ledger/types.hpp"

namespace ledger {

class Account {
public:
    Account(AccountId id, MoneyCents initial_balance_cents);

    [[nodiscard]] const AccountId& id() const noexcept { return id_; }
    [[nodiscard]] MoneyCents balance_cents() const noexcept { return balance_cents_; }
    [[nodiscard]] std::uint64_t version() const noexcept { return version_; }

    void debit_unchecked(MoneyCents amount_cents) noexcept;
    void credit_unchecked(MoneyCents amount_cents) noexcept;

private:
    AccountId id_;
    MoneyCents balance_cents_{0};
    std::uint64_t version_{0};
};

}  // namespace ledger
