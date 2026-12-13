#include "ledger/engine.hpp"
#include "test_harness.hpp"

using namespace ledger;

CF_TEST(SingleThreadedTransfersUpdateBalancesAndJournal) {
    LedgerEngine engine(4);
    CF_EXPECT_TRUE(engine.create_account("alice", 10'000));
    CF_EXPECT_TRUE(engine.create_account("bob", 5'000));

    TransferResult res = engine.transfer("alice", "bob", 2'500);
    CF_EXPECT_TRUE(res.ok());
    CF_EXPECT_EQ(res.journal_sequence, 1ULL);
    CF_EXPECT_EQ(engine.balance_of("alice").value(), 7'500);
    CF_EXPECT_EQ(engine.balance_of("bob").value(), 7'500);
    CF_EXPECT_EQ(engine.journal().size(), 1U);
}

CF_TEST(RejectsInsufficientFundsAndSelfTransfers) {
    LedgerEngine engine(4);
    CF_EXPECT_TRUE(engine.create_account("alice", 1'000));
    CF_EXPECT_TRUE(engine.create_account("bob", 1'000));

    TransferResult overdraft = engine.transfer("alice", "bob", 5'000);
    CF_EXPECT_EQ(overdraft.code, ErrorCode::INSUFFICIENT_FUNDS);
    CF_EXPECT_EQ(engine.balance_of("alice").value(), 1'000);

    TransferResult self = engine.transfer("alice", "alice", 100);
    CF_EXPECT_EQ(self.code, ErrorCode::SAME_ACCOUNT);
}

CF_TEST(SingleThreadedBatchAndGlobalSnapshotConserveTotal) {
    LedgerEngine engine(4);
    CF_EXPECT_TRUE(engine.create_account("a1", 5'000));
    CF_EXPECT_TRUE(engine.create_account("a2", 5'000));
    CF_EXPECT_TRUE(engine.create_account("a3", 5'000));

    TransferResult batch = engine.execute_batch({
        TransferLeg{"a1", "a2", 1'000},
        TransferLeg{"a2", "a3", 2'000},
    });
    CF_EXPECT_TRUE(batch.ok());
    CF_EXPECT_EQ(engine.balance_of("a1").value(), 4'000);
    CF_EXPECT_EQ(engine.balance_of("a2").value(), 4'000);
    CF_EXPECT_EQ(engine.balance_of("a3").value(), 7'000);

    GlobalSnapshot snap = engine.capture_global_snapshot();
    CF_EXPECT_EQ(snap.total_balance_cents, 15'000);
    CF_EXPECT_EQ(snap.account_count, 3U);
}

int main() {
    return cf_test::run_all_tests();
}
