#include "ledger/journal.hpp"

namespace ledger {

std::uint64_t TransferJournal::append(const AccountId& from,
                                      const AccountId& to,
                                      MoneyCents amount_cents) {
    std::lock_guard<std::mutex> lock(mutex_);
    const std::uint64_t seq = next_seq_++;
    entries_.push_back(JournalEntry{seq, from, to, amount_cents});
    return seq;
}

std::size_t TransferJournal::size() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return entries_.size();
}

std::vector<JournalEntry> TransferJournal::entries() const {
    std::lock_guard<std::mutex> lock(mutex_);
    return entries_;
}

}  // namespace ledger
