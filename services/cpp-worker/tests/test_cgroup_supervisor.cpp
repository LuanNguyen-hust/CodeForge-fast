#include <gtest/gtest.h>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <string>
#include "cgroup_supervisor.hpp"

namespace {

class CgroupSupervisorFixture : public ::testing::Test {
protected:
    std::filesystem::path mock_cgroup_root_;
    std::string test_session_id_;

    void SetUp() override {
        test_session_id_ = "session_test_" +
            std::to_string(std::chrono::system_clock::now().time_since_epoch().count());
        mock_cgroup_root_ = std::filesystem::temp_directory_path() / "cf_mock_cgroup";
        std::filesystem::create_directories(mock_cgroup_root_);
    }

    void TearDown() override {
        std::error_code ec;
        std::filesystem::remove_all(mock_cgroup_root_, ec);
    }

    std::string read_file(const std::filesystem::path& path) {
        std::ifstream ifs(path);
        return std::string((std::istreambuf_iterator<char>(ifs)),
                           std::istreambuf_iterator<char>());
    }
};

TEST_F(CgroupSupervisorFixture, ConfiguresDefaultLimits) {
    codeforge::ResourceLimits limits;
    EXPECT_EQ(limits.max_memory_bytes, 256 * 1024 * 1024);
    EXPECT_EQ(limits.max_pids, 64);
    EXPECT_EQ(limits.cpu_max_quota_us, 100000);
    EXPECT_EQ(limits.cpu_period_us, 100000);
    EXPECT_EQ(limits.timeout_ms.count(), 5000);
}

TEST_F(CgroupSupervisorFixture, ResolvesCgroupPathProperly) {
    codeforge::CgroupSupervisor supervisor(test_session_id_, {}, mock_cgroup_root_);
    EXPECT_EQ(supervisor.get_cgroup_path(), mock_cgroup_root_ / test_session_id_);
}

TEST_F(CgroupSupervisorFixture, CreatesAndTeardownCgroupHierarchy) {
    std::filesystem::path cgroup_path = mock_cgroup_root_ / test_session_id_;
    {
        codeforge::CgroupSupervisor supervisor(test_session_id_, {}, mock_cgroup_root_);
        EXPECT_TRUE(supervisor.is_cgroup_ready());
        EXPECT_TRUE(std::filesystem::exists(cgroup_path));
        EXPECT_EQ(read_file(cgroup_path / "memory.max"), "268435456");
        EXPECT_EQ(read_file(cgroup_path / "cpu.max"), "100000 100000");
        EXPECT_EQ(read_file(cgroup_path / "pids.max"), "64");
    }
    // RAII destructor should clean up cgroup directory
    EXPECT_FALSE(std::filesystem::exists(cgroup_path));
}

TEST_F(CgroupSupervisorFixture, ExecutesCommandAndCapturesStdout) {
    codeforge::CgroupSupervisor supervisor(test_session_id_, {}, mock_cgroup_root_);
    auto result = supervisor.execute({"echo", "hello codeforge"});

    EXPECT_EQ(result.exit_code, 0);
    EXPECT_EQ(result.stdout_data, "hello codeforge\n");
}

TEST_F(CgroupSupervisorFixture, CapturesStderrOutput) {
    codeforge::CgroupSupervisor supervisor(test_session_id_, {}, mock_cgroup_root_);
    auto result = supervisor.execute({"sh", "-c", "echo standard error message >&2"});

    EXPECT_EQ(result.exit_code, 0);
    EXPECT_TRUE(result.stdout_data.empty());
    EXPECT_EQ(result.stderr_data, "standard error message\n");
}

TEST_F(CgroupSupervisorFixture, PropagatesExitCode) {
    codeforge::CgroupSupervisor supervisor(test_session_id_, {}, mock_cgroup_root_);
    auto result = supervisor.execute({"sh", "-c", "exit 42"});

    EXPECT_EQ(result.exit_code, 42);
}

TEST_F(CgroupSupervisorFixture, HandlesNonExistentCommand) {
    codeforge::CgroupSupervisor supervisor(test_session_id_, {}, mock_cgroup_root_);
    auto result = supervisor.execute({"/bin/this_binary_does_not_exist_codeforge"});

    EXPECT_EQ(result.exit_code, 127);
}

TEST_F(CgroupSupervisorFixture, EnforcesMaxOutputCaptureLimit) {
    codeforge::CgroupSupervisor supervisor(test_session_id_, {}, mock_cgroup_root_);
    // Produce 100,000 bytes of output
    auto result = supervisor.execute({"python3", "-c", "print('A' * 100000)"});

    EXPECT_EQ(result.exit_code, 0);
    EXPECT_EQ(result.stdout_data.size(), codeforge::MAX_OUTPUT_CAPTURE_BYTES);
}

TEST_F(CgroupSupervisorFixture, ReadsPeakMemoryAndCpuTelemetry) {
    codeforge::CgroupSupervisor supervisor(test_session_id_, {}, mock_cgroup_root_);
    
    // Simulate cgroup kernel populating memory.peak
    std::ofstream ofs(supervisor.get_cgroup_path() / "memory.peak");
    ofs << "4194304\n"; // 4 MB
    ofs.close();

    auto result = supervisor.execute({"echo", "measuring"});

    EXPECT_EQ(result.exit_code, 0);
    EXPECT_EQ(result.peak_memory_bytes, 4194304);
}

TEST_F(CgroupSupervisorFixture, EnforcesTimeoutAndKillsHangingProcess) {
    codeforge::ResourceLimits limits;
    limits.timeout_ms = std::chrono::milliseconds(100); // 100ms timeout

    codeforge::CgroupSupervisor supervisor(test_session_id_, limits, mock_cgroup_root_);
    
    auto start = std::chrono::steady_clock::now();
    auto result = supervisor.execute({"sleep", "2"});
    auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - start
    ).count();

    EXPECT_TRUE(result.timed_out);
    EXPECT_GE(elapsed, 90);
    EXPECT_LT(elapsed, 1000); // Killed well before 2 seconds!
    EXPECT_EQ(result.exit_code, 128 + SIGKILL);
}

TEST_F(CgroupSupervisorFixture, TracksOutputTruncationFlagAtExactBoundary) {
    codeforge::ResourceLimits limits;
    limits.max_output_bytes = 10;

    codeforge::CgroupSupervisor supervisor(test_session_id_, limits, mock_cgroup_root_);
    auto exact = supervisor.execute({"sh", "-c", "printf '1234567890'"});
    EXPECT_EQ(exact.exit_code, 0);
    EXPECT_EQ(exact.stdout_data, "1234567890");
    EXPECT_FALSE(exact.output_truncated);

    auto over = supervisor.execute({"sh", "-c", "printf '12345678901'"});
    EXPECT_EQ(over.exit_code, 0);
    EXPECT_EQ(over.stdout_data, "1234567890");
    EXPECT_TRUE(over.output_truncated);
}

TEST_F(CgroupSupervisorFixture, RootlessFallbackExecutesWhenCgroupUnavailable) {
    codeforge::ResourceLimits limits;
    limits.require_cgroup = false;

    codeforge::CgroupSupervisor supervisor(
        test_session_id_, limits, "/proc/nonexistent_cf_cgroup");
    EXPECT_FALSE(supervisor.is_cgroup_ready());

    auto result = supervisor.execute({"python3", "-c", "print('rootless ok')"});
    EXPECT_EQ(result.exit_code, 0);
    EXPECT_EQ(result.stdout_data, "rootless ok\n");
    EXPECT_GT(result.peak_memory_bytes, 0u);
}

TEST_F(CgroupSupervisorFixture, FailClosedWhenCgroupRequiredAndUnavailable) {
    codeforge::ResourceLimits limits;
    limits.require_cgroup = true;

    std::filesystem::path marker =
        std::filesystem::temp_directory_path() / ("cf_should_not_exist_" + test_session_id_);
    std::error_code ec;
    std::filesystem::remove(marker, ec);

    codeforge::CgroupSupervisor supervisor(
        test_session_id_, limits, "/proc/nonexistent_cf_cgroup");
    EXPECT_FALSE(supervisor.is_cgroup_ready());

    auto result = supervisor.execute({"touch", marker.string()});
    EXPECT_EQ(result.exit_code, -1);
    EXPECT_FALSE(result.stderr_data.empty());
    EXPECT_FALSE(std::filesystem::exists(marker));
}

TEST_F(CgroupSupervisorFixture, KillsGrandchildrenOnTimeout) {
    codeforge::ResourceLimits limits;
    limits.timeout_ms = std::chrono::milliseconds(100);

    codeforge::CgroupSupervisor supervisor(test_session_id_, limits, mock_cgroup_root_);
    auto start = std::chrono::steady_clock::now();
    auto result = supervisor.execute({"sh", "-c", "sleep 5 & wait"});
    auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - start
    ).count();

    EXPECT_TRUE(result.timed_out);
    EXPECT_LT(elapsed, 1000);
}

TEST_F(CgroupSupervisorFixture, PropagatesEnvironmentOverridesToChild) {
    codeforge::ResourceLimits limits;
    limits.env_overrides = {{"CF_TEST_TOKEN", "hello_env_42"}};

    codeforge::CgroupSupervisor supervisor(test_session_id_, limits, mock_cgroup_root_);
    auto result = supervisor.execute({"sh", "-c", "printf '%s' \"$CF_TEST_TOKEN\""});
    EXPECT_EQ(result.exit_code, 0);
    EXPECT_EQ(result.stdout_data, "hello_env_42");
}

TEST_F(CgroupSupervisorFixture, EnforcesTimeoutEvenWhenChildClosesStdoutAndStderr) {
    codeforge::ResourceLimits limits;
    limits.timeout_ms = std::chrono::milliseconds(150);

    codeforge::CgroupSupervisor supervisor(test_session_id_, limits, mock_cgroup_root_);
    auto start = std::chrono::steady_clock::now();
    auto result = supervisor.execute(
        {"python3", "-c", "import os, time; os.close(1); os.close(2); time.sleep(5)"});
    auto elapsed = std::chrono::duration_cast<std::chrono::milliseconds>(
        std::chrono::steady_clock::now() - start
    ).count();

    EXPECT_TRUE(result.timed_out);
    EXPECT_LT(elapsed, 1500);
}

TEST_F(CgroupSupervisorFixture, HeadTailCapturePreservesTrailingTestSummary) {
    codeforge::CgroupSupervisor supervisor(test_session_id_, {}, mock_cgroup_root_);
    auto result = supervisor.execute(
        {"python3", "-c", "print('X' * 100000); print('=== 5 passed in 0.02s ===')"});

    EXPECT_EQ(result.exit_code, 0);
    EXPECT_TRUE(result.output_truncated);
    EXPECT_EQ(result.stdout_data.size(), codeforge::MAX_OUTPUT_CAPTURE_BYTES);
    EXPECT_NE(result.stdout_data.find("=== 5 passed in 0.02s ==="), std::string::npos);
}

} // namespace
