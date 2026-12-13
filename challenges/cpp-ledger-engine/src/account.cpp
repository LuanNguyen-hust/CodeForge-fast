#include "ledger/account.hpp"

#include <utility>

namespace ledger {

Account::Account(AccountId id, MoneyCents initial_balance_cents)
    : id_(std::move(id)), balance_cents_(initial_balance_cents), version_(1) {}

void Account::debit_unchecked(MoneyCents amount_cents) noexcept {
    balance_cents_ -= amount_cents;
    ++version_;
}

void Account::credit_unchecked(MoneyCents amount_cents) noexcept {
    balance_cents_ += amount_cents;
    ++version_;
}

}  // namespace ledger
