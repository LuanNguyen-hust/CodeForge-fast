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
    EXPECT_EQ(result.stdout_data, "standard error message\n");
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

} // namespace
