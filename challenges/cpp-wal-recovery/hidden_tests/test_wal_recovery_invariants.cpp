#include <unistd.h>

#include <atomic>
#include <cstdint>
#include <filesystem>
#include <fstream>
#include <string>
#include <vector>

#include "test_harness.hpp"
#include "wal/kv_store.hpp"
#include "wal/record.hpp"

using namespace wal;

namespace {

class TempDir {
public:
    TempDir() {
        static std::atomic<int> counter{0};
        const int id = counter.fetch_add(1, std::memory_order_relaxed);
        dir_ = std::filesystem::temp_directory_path() /
               ("cf_wal_hid_" + std::to_string(getpid()) + "_" + std::to_string(id));
        std::filesystem::create_directories(dir_);
    }

    ~TempDir() {
        std::error_code ec;
        std::filesystem::remove_all(dir_, ec);
    }

    std::filesystem::path file(const std::string& name) const { return dir_ / name; }
    const std::filesystem::path& path() const noexcept { return dir_; }

private:
    std::filesystem::path dir_;
};

void append_raw_bytes(const std::filesystem::path& path, const std::vector<uint8_t>& bytes) {
    std::ofstream out(path, std::ios::binary | std::ios::app);
    CF_EXPECT_TRUE(out.is_open());
    out.write(reinterpret_cast<const char*>(bytes.data()),
              static_cast<std::streamsize>(bytes.size()));
    out.flush();
    CF_EXPECT_TRUE(out.good());
}

void flip_byte_at(const std::filesystem::path& path, std::size_t offset, uint8_t xor_mask = 0xFFU) {
    std::fstream io(path, std::ios::binary | std::ios::in | std::ios::out);
    CF_EXPECT_TRUE(io.is_open());
    io.seekg(static_cast<std::streamoff>(offset));
    char ch = 0;
    io.get(ch);
    CF_EXPECT_TRUE(io.good());

    const auto flipped = static_cast<uint8_t>(static_cast<uint8_t>(ch) ^ xor_mask);
    io.seekp(static_cast<std::streamoff>(offset));
    io.put(static_cast<char>(flipped));
    io.flush();
    CF_EXPECT_TRUE(io.good());
}

}  // namespace

CF_TEST(DeletedKeysStayDeletedAcrossRestartAndRePut) {
    TempDir tmp;
    const auto wal_path = tmp.file("tombstones.wal");

    {
        KvStore store(wal_path);
        CF_EXPECT_TRUE(store.put("k1", "value_one"));
        CF_EXPECT_TRUE(store.put("k2", "value_two"));
        CF_EXPECT_TRUE(store.erase("k1"));
        CF_EXPECT_TRUE(!store.erase("does_not_exist"));
        CF_EXPECT_TRUE(!store.erase("k1"));
        CF_EXPECT_EQ(store.size(), 1U);
    }

    {
        KvStore reopened(wal_path);
        CF_EXPECT_EQ(reopened.size(), 1U);
        CF_EXPECT_TRUE(!reopened.get("k1").has_value());
        CF_EXPECT_EQ(reopened.get("k2").value(), std::string("value_two"));
        CF_EXPECT_EQ(reopened.recovery_stats().truncated_bytes, 0U);
        CF_EXPECT_TRUE(!reopened.recovery_stats().corruption_detected);

        // Re-inserting a previously deleted key must persist cleanly across restart.
        CF_EXPECT_TRUE(reopened.put("k1", "value_one_reborn"));
        CF_EXPECT_EQ(reopened.size(), 2U);
    }

    {
        KvStore reopened2(wal_path);
        CF_EXPECT_EQ(reopened2.size(), 2U);
        CF_EXPECT_EQ(reopened2.get("k1").value(), std::string("value_one_reborn"));
        CF_EXPECT_EQ(reopened2.get("k2").value(), std::string("value_two"));

        CF_EXPECT_TRUE(reopened2.erase("k1"));
        CF_EXPECT_TRUE(reopened2.erase("k2"));
        CF_EXPECT_EQ(reopened2.size(), 0U);
    }

    {
        KvStore reopened3(wal_path);
        CF_EXPECT_EQ(reopened3.size(), 0U);
        CF_EXPECT_TRUE(!reopened3.get("k1").has_value());
        CF_EXPECT_TRUE(!reopened3.get("k2").has_value());
        CF_EXPECT_EQ(reopened3.recovery_stats().truncated_bytes, 0U);
        CF_EXPECT_TRUE(!reopened3.recovery_stats().corruption_detected);
    }
}

CF_TEST(TornTailCrashTruncatesAndAllowsSubsequentDurableWrites) {
    TempDir tmp;
    const auto wal_path = tmp.file("torn_tail.wal");

    std::size_t clean_size = 0;
    {
        KvStore store(wal_path);
        CF_EXPECT_TRUE(store.put("k1", "alpha"));
        CF_EXPECT_TRUE(store.put("k2", "beta"));
        CF_EXPECT_TRUE(store.put("k3", "gamma"));
    }
    clean_size = static_cast<std::size_t>(std::filesystem::file_size(wal_path));

    // Simulate power loss mid-write: full 13-byte header + only 5 bytes of key payload.
    const auto full_frame = encode_record(
        WalRecord{RecordType::PUT, "k4_torn", "payload_cut_off_mid_write"});
    constexpr std::size_t kPartialPayloadBytes = kFrameHeaderSize + 5;
    std::vector<uint8_t> torn_fragment(full_frame.begin(),
                                       full_frame.begin() + kPartialPayloadBytes);
    append_raw_bytes(wal_path, torn_fragment);
    CF_EXPECT_EQ(static_cast<std::size_t>(std::filesystem::file_size(wal_path)),
                 clean_size + kPartialPayloadBytes);

    {
        KvStore recovered(wal_path);
        CF_EXPECT_EQ(recovered.size(), 3U);
        CF_EXPECT_EQ(recovered.get("k1").value(), std::string("alpha"));
        CF_EXPECT_EQ(recovered.get("k2").value(), std::string("beta"));
        CF_EXPECT_EQ(recovered.get("k3").value(), std::string("gamma"));
        CF_EXPECT_TRUE(!recovered.get("k4_torn").has_value());

        const RecoveryStats stats = recovered.recovery_stats();
        CF_EXPECT_EQ(stats.records_replayed, 3U);
        CF_EXPECT_EQ(stats.truncated_bytes, kPartialPayloadBytes);
        CF_EXPECT_TRUE(!stats.corruption_detected);
        CF_EXPECT_EQ(static_cast<std::size_t>(std::filesystem::file_size(wal_path)), clean_size);

        // Appending new records after recovery must persist cleanly past the truncated tail.
        CF_EXPECT_TRUE(recovered.put("k4", "delta"));
        CF_EXPECT_TRUE(recovered.put("k5", "epsilon"));
    }

    std::size_t after_five_size = 0;
    {
        KvStore reopened(wal_path);
        CF_EXPECT_EQ(reopened.size(), 5U);
        CF_EXPECT_EQ(reopened.get("k1").value(), std::string("alpha"));
        CF_EXPECT_EQ(reopened.get("k2").value(), std::string("beta"));
        CF_EXPECT_EQ(reopened.get("k3").value(), std::string("gamma"));
        CF_EXPECT_EQ(reopened.get("k4").value(), std::string("delta"));
        CF_EXPECT_EQ(reopened.get("k5").value(), std::string("epsilon"));
        CF_EXPECT_EQ(reopened.recovery_stats().truncated_bytes, 0U);
        CF_EXPECT_TRUE(!reopened.recovery_stats().corruption_detected);
    }
    after_five_size = static_cast<std::size_t>(std::filesystem::file_size(wal_path));

    // Also test a partial-header crash (< kFrameHeaderSize trailing bytes).
    const std::vector<uint8_t> partial_header{0xAA, 0xBB, 0xCC, 0xDD, 0x01, 0x04, 0x00};
    append_raw_bytes(wal_path, partial_header);

    {
        KvStore recovered_hdr(wal_path);
        CF_EXPECT_EQ(recovered_hdr.size(), 5U);
        CF_EXPECT_EQ(recovered_hdr.recovery_stats().truncated_bytes, partial_header.size());
        CF_EXPECT_TRUE(!recovered_hdr.recovery_stats().corruption_detected);
        CF_EXPECT_EQ(static_cast<std::size_t>(std::filesystem::file_size(wal_path)),
                     after_five_size);
        CF_EXPECT_TRUE(recovered_hdr.put("k6", "zeta"));
    }

    {
        KvStore final_store(wal_path);
        CF_EXPECT_EQ(final_store.size(), 6U);
        CF_EXPECT_EQ(final_store.get("k6").value(), std::string("zeta"));
        CF_EXPECT_EQ(final_store.recovery_stats().truncated_bytes, 0U);
        CF_EXPECT_TRUE(!final_store.recovery_stats().corruption_detected);
    }
}

CF_TEST(BitFlipCorruptionStopsPrefixReplayAndDoesNotApplyCorruptedOrLaterRecords) {
    TempDir tmp;

    // Case 1: Bit flip inside record #3's payload must stop replay before #3 and discard #3 and #4.
    {
        const auto wal_path = tmp.file("corrupt_payload.wal");

        {
            KvStore store(wal_path);
            CF_EXPECT_TRUE(store.put("r1", "one"));
            CF_EXPECT_TRUE(store.put("r2", "two"));
        }
        const auto offset_after_r2 =
            static_cast<std::size_t>(std::filesystem::file_size(wal_path));

        {
            KvStore store(wal_path);
            CF_EXPECT_TRUE(store.put("r3", "three_payload"));
            CF_EXPECT_TRUE(store.put("r4", "four_after_corrupt"));
        }
        const auto total_size = static_cast<std::size_t>(std::filesystem::file_size(wal_path));

        // Flip a byte inside r3's value payload (header = 13 bytes, key "r3" = 2 bytes).
        flip_byte_at(wal_path, offset_after_r2 + kFrameHeaderSize + 4);

        {
            KvStore recovered(wal_path);
            CF_EXPECT_EQ(recovered.size(), 2U);
            CF_EXPECT_EQ(recovered.get("r1").value(), std::string("one"));
            CF_EXPECT_EQ(recovered.get("r2").value(), std::string("two"));
            CF_EXPECT_TRUE(!recovered.get("r3").has_value());
            CF_EXPECT_TRUE(!recovered.get("r4").has_value());

            const RecoveryStats stats = recovered.recovery_stats();
            CF_EXPECT_EQ(stats.records_replayed, 2U);
            CF_EXPECT_TRUE(stats.corruption_detected);
            CF_EXPECT_EQ(stats.truncated_bytes, total_size - offset_after_r2);
            CF_EXPECT_EQ(static_cast<std::size_t>(std::filesystem::file_size(wal_path)),
                         offset_after_r2);

            CF_EXPECT_TRUE(recovered.put("after", "ok"));
        }

        {
            KvStore reopened(wal_path);
            CF_EXPECT_EQ(reopened.size(), 3U);
            CF_EXPECT_EQ(reopened.get("r1").value(), std::string("one"));
            CF_EXPECT_EQ(reopened.get("r2").value(), std::string("two"));
            CF_EXPECT_EQ(reopened.get("after").value(), std::string("ok"));
            CF_EXPECT_TRUE(!reopened.get("r3").has_value());
            CF_EXPECT_TRUE(!reopened.get("r4").has_value());
            CF_EXPECT_EQ(reopened.recovery_stats().truncated_bytes, 0U);
            CF_EXPECT_TRUE(!reopened.recovery_stats().corruption_detected);
        }
    }

    // Case 2: Bit flip inside stored CRC header field is also caught and truncated cleanly.
    {
        const auto wal_path = tmp.file("corrupt_crc.wal");
        {
            KvStore store(wal_path);
            CF_EXPECT_TRUE(store.put("good", "v1"));
        }
        const auto offset_after_good =
            static_cast<std::size_t>(std::filesystem::file_size(wal_path));
        {
            KvStore store(wal_path);
            CF_EXPECT_TRUE(store.put("bad_crc", "v2"));
        }
        const auto total_size = static_cast<std::size_t>(std::filesystem::file_size(wal_path));

        // Flip byte 1 of record #2's stored CRC32 field.
        flip_byte_at(wal_path, offset_after_good + 1);

        {
            KvStore recovered(wal_path);
            CF_EXPECT_EQ(recovered.size(), 1U);
            CF_EXPECT_EQ(recovered.get("good").value(), std::string("v1"));
            CF_EXPECT_TRUE(!recovered.get("bad_crc").has_value());
            CF_EXPECT_TRUE(recovered.recovery_stats().corruption_detected);
            CF_EXPECT_EQ(recovered.recovery_stats().truncated_bytes,
                         total_size - offset_after_good);
        }
    }

    // Case 3: Corrupted RecordType byte in header is caught as corruption.
    {
        const auto wal_path = tmp.file("corrupt_type.wal");
        {
            KvStore store(wal_path);
            CF_EXPECT_TRUE(store.put("valid", "yes"));
        }
        const auto offset_after_valid =
            static_cast<std::size_t>(std::filesystem::file_size(wal_path));
        {
            KvStore store(wal_path);
            CF_EXPECT_TRUE(store.put("bad_type", "no"));
        }

        // Flip byte 4 (RecordType) of record #2 to an invalid enum value.
        flip_byte_at(wal_path, offset_after_valid + 4, 0x7EU);

        {
            KvStore recovered(wal_path);
            CF_EXPECT_EQ(recovered.size(), 1U);
            CF_EXPECT_EQ(recovered.get("valid").value(), std::string("yes"));
            CF_EXPECT_TRUE(!recovered.get("bad_type").has_value());
            CF_EXPECT_TRUE(recovered.recovery_stats().corruption_detected);
            CF_EXPECT_TRUE(recovered.recovery_stats().truncated_bytes > 0U);
        }
    }
}

CF_TEST(CompactionShrinksLogAndPreservesDurableStateWithoutZombies) {
    TempDir tmp;
    const auto compact_dir = tmp.path() / "compact_case";
    std::filesystem::create_directories(compact_dir);
    const auto wal_path = compact_dir / "store.wal";

    {
        KvStore store(wal_path);

        // Seed 5 live keys and 20 temporary keys.
        for (int i = 0; i < 5; ++i) {
            CF_EXPECT_TRUE(store.put("live_" + std::to_string(i), "initial_" + std::to_string(i)));
        }
        for (int i = 0; i < 20; ++i) {
            CF_EXPECT_TRUE(store.put("temp_" + std::to_string(i),
                                     std::string(64, static_cast<char>('a' + (i % 26)))));
        }

        // Perform 50 overwrites on live keys to bloat the append-only WAL.
        for (int round = 0; round < 10; ++round) {
            for (int i = 0; i < 5; ++i) {
                CF_EXPECT_TRUE(store.put(
                    "live_" + std::to_string(i),
                    "live_val_" + std::to_string(i) + "_round_" + std::to_string(round) +
                        "_" + std::string(40, 'x')));
            }
        }

        // Delete all 20 temporary keys, leaving 5 live keys.
        for (int i = 0; i < 20; ++i) {
            CF_EXPECT_TRUE(store.erase("temp_" + std::to_string(i)));
        }
        CF_EXPECT_EQ(store.size(), 5U);

        const auto pre_compact_size =
            static_cast<std::size_t>(std::filesystem::file_size(wal_path));
        store.compact();
        const auto post_compact_size =
            static_cast<std::size_t>(std::filesystem::file_size(wal_path));

        CF_EXPECT_TRUE(post_compact_size > 0U);
        CF_EXPECT_TRUE(post_compact_size * 2U < pre_compact_size);

        // Verify no stray temporary compaction files remain in the WAL directory.
        std::size_t dir_entries = 0;
        for (const auto& entry : std::filesystem::directory_iterator(compact_dir)) {
            CF_EXPECT_EQ(entry.path().filename().string(), std::string("store.wal"));
            ++dir_entries;
        }
        CF_EXPECT_EQ(dir_entries, 1U);

        // Apply further live mutations on the SAME store handle after compaction.
        CF_EXPECT_TRUE(store.put("post_new", "after_compact_val"));
        CF_EXPECT_TRUE(store.put("live_0", "live_0_post_compact"));
        CF_EXPECT_TRUE(store.erase("live_4"));
        CF_EXPECT_EQ(store.size(), 5U);
    }

    {
        KvStore reopened(wal_path);
        CF_EXPECT_EQ(reopened.size(), 5U);
        CF_EXPECT_EQ(reopened.get("live_0").value(), std::string("live_0_post_compact"));
        for (int i = 1; i <= 3; ++i) {
            const std::string expected =
                "live_val_" + std::to_string(i) + "_round_9_" + std::string(40, 'x');
            CF_EXPECT_EQ(reopened.get("live_" + std::to_string(i)).value(), expected);
        }
        CF_EXPECT_TRUE(!reopened.get("live_4").has_value());
        CF_EXPECT_EQ(reopened.get("post_new").value(), std::string("after_compact_val"));

        for (int i = 0; i < 20; ++i) {
            CF_EXPECT_TRUE(!reopened.get("temp_" + std::to_string(i)).has_value());
        }
        CF_EXPECT_EQ(reopened.recovery_stats().truncated_bytes, 0U);
        CF_EXPECT_TRUE(!reopened.recovery_stats().corruption_detected);
    }

    // Verify torn-tail crash recovery continues to work cleanly on a compacted WAL.
    const std::vector<uint8_t> trailing_noise{0x12, 0x34, 0x56, 0x78, 0x01, 0x00};
    append_raw_bytes(wal_path, trailing_noise);

    {
        KvStore recovered(wal_path);
        CF_EXPECT_EQ(recovered.size(), 5U);
        CF_EXPECT_EQ(recovered.get("post_new").value(), std::string("after_compact_val"));
        CF_EXPECT_EQ(recovered.recovery_stats().truncated_bytes, trailing_noise.size());
        CF_EXPECT_TRUE(!recovered.recovery_stats().corruption_detected);
        CF_EXPECT_TRUE(recovered.put("post_crash_after_compact", "safe"));
    }

    {
        KvStore verified(wal_path);
        CF_EXPECT_EQ(verified.size(), 6U);
        CF_EXPECT_EQ(verified.get("post_crash_after_compact").value(), std::string("safe"));

        // Compacting after erasing all remaining keys shrinks the WAL to 0 bytes cleanly.
        CF_EXPECT_TRUE(verified.erase("live_0"));
        CF_EXPECT_TRUE(verified.erase("live_1"));
        CF_EXPECT_TRUE(verified.erase("live_2"));
        CF_EXPECT_TRUE(verified.erase("live_3"));
        CF_EXPECT_TRUE(verified.erase("post_new"));
        CF_EXPECT_TRUE(verified.erase("post_crash_after_compact"));
        verified.compact();
        CF_EXPECT_EQ(static_cast<std::size_t>(std::filesystem::file_size(wal_path)), 0U);
        CF_EXPECT_TRUE(verified.put("after_empty_compact", "works"));
    }

    {
        KvStore reopened_empty(wal_path);
        CF_EXPECT_EQ(reopened_empty.size(), 1U);
        CF_EXPECT_EQ(reopened_empty.get("after_empty_compact").value(), std::string("works"));
    }
}

int main() {
    return cf_test::run_all_tests();
}
