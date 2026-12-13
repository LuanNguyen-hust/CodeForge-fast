#include <unistd.h>

#include <atomic>
#include <filesystem>
#include <string>

#include "test_harness.hpp"
#include "wal/kv_store.hpp"

using namespace wal;

namespace {

class TempDir {
public:
    TempDir() {
        static std::atomic<int> counter{0};
        const int id = counter.fetch_add(1, std::memory_order_relaxed);
        dir_ = std::filesystem::temp_directory_path() /
               ("cf_wal_pub_" + std::to_string(getpid()) + "_" + std::to_string(id));
        std::filesystem::create_directories(dir_);
    }

    ~TempDir() {
        std::error_code ec;
        std::filesystem::remove_all(dir_, ec);
    }

    std::filesystem::path file(const std::string& name) const { return dir_ / name; }

private:
    std::filesystem::path dir_;
};

}  // namespace

CF_TEST(PutGetAndReopenPersistsKeys) {
    TempDir tmp;
    const auto wal_path = tmp.file("basic.wal");

    {
        KvStore store(wal_path);
        CF_EXPECT_EQ(store.size(), 0U);
        CF_EXPECT_TRUE(store.put("user:1", "alice"));
        CF_EXPECT_TRUE(store.put("user:2", "bob"));
        CF_EXPECT_TRUE(store.put("user:3", "carol"));

        CF_EXPECT_EQ(store.size(), 3U);
        CF_EXPECT_EQ(store.get("user:1").value(), std::string("alice"));
        CF_EXPECT_EQ(store.get("user:2").value(), std::string("bob"));
        CF_EXPECT_EQ(store.get("user:3").value(), std::string("carol"));
        CF_EXPECT_TRUE(!store.get("user:missing").has_value());
    }

    {
        KvStore reopened(wal_path);
        CF_EXPECT_EQ(reopened.size(), 3U);
        CF_EXPECT_EQ(reopened.get("user:1").value(), std::string("alice"));
        CF_EXPECT_EQ(reopened.get("user:2").value(), std::string("bob"));
        CF_EXPECT_EQ(reopened.get("user:3").value(), std::string("carol"));

        const RecoveryStats stats = reopened.recovery_stats();
        CF_EXPECT_EQ(stats.records_replayed, 3U);
        CF_EXPECT_EQ(stats.truncated_bytes, 0U);
        CF_EXPECT_TRUE(!stats.corruption_detected);
    }
}

CF_TEST(OverwriteKeyPersistsLatestValueAcrossRestart) {
    TempDir tmp;
    const auto wal_path = tmp.file("overwrite.wal");

    {
        KvStore store(wal_path);
        CF_EXPECT_TRUE(store.put("config:mode", "alpha"));
        CF_EXPECT_TRUE(store.put("config:mode", "beta"));
        CF_EXPECT_TRUE(store.put("config:mode", "gamma"));
        CF_EXPECT_EQ(store.size(), 1U);
        CF_EXPECT_EQ(store.get("config:mode").value(), std::string("gamma"));
    }

    {
        KvStore reopened(wal_path);
        CF_EXPECT_EQ(reopened.size(), 1U);
        CF_EXPECT_EQ(reopened.get("config:mode").value(), std::string("gamma"));
        CF_EXPECT_EQ(reopened.recovery_stats().records_replayed, 3U);
    }
}

CF_TEST(InSessionEraseRemovesKeyAndIgnoresMissingKey) {
    TempDir tmp;
    const auto wal_path = tmp.file("erase_session.wal");

    KvStore store(wal_path);
    CF_EXPECT_TRUE(store.put("session:a", "100"));
    CF_EXPECT_TRUE(store.put("session:b", "200"));
    CF_EXPECT_EQ(store.size(), 2U);

    CF_EXPECT_TRUE(store.erase("session:a"));
    CF_EXPECT_EQ(store.size(), 1U);
    CF_EXPECT_TRUE(!store.get("session:a").has_value());
    CF_EXPECT_EQ(store.get("session:b").value(), std::string("200"));

    CF_EXPECT_TRUE(!store.erase("session:never_existed"));
    CF_EXPECT_EQ(store.size(), 1U);
}

int main() {
    return cf_test::run_all_tests();
}
