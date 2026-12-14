#include <gtest/gtest.h>

#include <chrono>
#include <filesystem>
#include <fstream>
#include <map>
#include <memory>
#include <string>
#include <vector>

#include "challenge_manifest.hpp"
#include "test_output_parser.hpp"
#include "worker_config.hpp"

namespace {

using codeforge::ChallengeManifest;
using codeforge::GTestOutputParser;
using codeforge::ITestOutputParser;
using codeforge::PytestOutputParser;
using codeforge::ResourceLimits;
using codeforge::TestCounts;
using codeforge::TestOutputParserRegistry;
using codeforge::WorkerConfig;

class ManifestFixture : public ::testing::Test {
protected:
    std::filesystem::path temp_dir_;

    void SetUp() override {
        temp_dir_ = std::filesystem::temp_directory_path() /
                    ("cf_manifest_test_" +
                     std::to_string(std::chrono::system_clock::now().time_since_epoch().count()));
        std::filesystem::create_directories(temp_dir_);
    }

    void TearDown() override {
        std::error_code ec;
        std::filesystem::remove_all(temp_dir_, ec);
    }

    std::filesystem::path write_manifest(const std::string& json_text) {
        auto p = temp_dir_ / "manifest.json";
        std::ofstream ofs(p);
        ofs << json_text;
        return p;
    }
};

TEST(WorkerConfigTest, LoadsDefaultsAndOverridesFromInjectedEnvAndCli) {
    std::map<std::string, std::string> env = {
        {"CODEFORGE_WORKSPACES_ROOT", "/opt/challenges"},
        {"CODEFORGE_CGROUP_ROOT", "/sys/fs/cgroup/custom"},
        {"CODEFORGE_WORKER_NAME", "custom_worker"},
        {"CODEFORGE_MAX_MEMORY_BYTES", "134217728"},
        {"CODEFORGE_MAX_PIDS", "32"},
        {"CODEFORGE_TIMEOUT_MS", "2500"},
        {"CODEFORGE_MAX_OUTPUT_BYTES", "16384"},
        {"CODEFORGE_REQUIRE_CGROUP", "true"},
        {"CODEFORGE_MASK_HIDDEN_OUTPUT", "1"},
        {"CODEFORGE_BANNED_PATHS", ".git/, .venv/, secrets/"},
        {"CODEFORGE_BANNED_SYMBOLS", "eval, os.system"},
    };
    auto getter = [&](const char* key) -> std::optional<std::string> {
        auto it = env.find(key);
        if (it == env.end()) {
            return std::nullopt;
        }
        return it->second;
    };

    const char* argv[] = {"worker_daemon", "--timeout-ms", "3000", "--workspaces-root", "/srv/ws"};
    WorkerConfig cfg = WorkerConfig::from_env_and_args(5, argv, getter);

    EXPECT_EQ(cfg.workspaces_root, std::filesystem::path("/srv/ws"));
    EXPECT_EQ(cfg.cgroup_root, std::filesystem::path("/sys/fs/cgroup/custom"));
    EXPECT_EQ(cfg.worker_name, "custom_worker");
    EXPECT_EQ(cfg.default_limits.max_memory_bytes, 134217728ULL);
    EXPECT_EQ(cfg.default_limits.max_pids, 32ULL);
    EXPECT_EQ(cfg.default_limits.timeout_ms.count(), 3000);
    EXPECT_EQ(cfg.default_limits.max_output_bytes, 16384u);
    EXPECT_TRUE(cfg.default_limits.require_cgroup);
    EXPECT_TRUE(cfg.mask_hidden_output);
    EXPECT_EQ(cfg.global_banned_paths, (std::vector<std::string>{".git/", ".venv/", "secrets/"}));
    EXPECT_EQ(cfg.global_banned_symbols, (std::vector<std::string>{"eval", "os.system"}));
}

TEST(WorkerConfigTest, ClampsRequestedLimitsToConfiguredCeilings) {
    WorkerConfig cfg;
    ResourceLimits req;
    req.max_memory_bytes = 2ULL * 1024 * 1024 * 1024;
    req.max_pids = 9999;
    req.timeout_ms = std::chrono::milliseconds(999999);
    req.max_output_bytes = 10 * 1024 * 1024;

    ResourceLimits clamped = cfg.clamp_limits(req);
    EXPECT_EQ(clamped.max_memory_bytes, cfg.max_allowed_limits.max_memory_bytes);
    EXPECT_EQ(clamped.max_pids, cfg.max_allowed_limits.max_pids);
    EXPECT_EQ(clamped.timeout_ms, cfg.max_allowed_limits.timeout_ms);
    EXPECT_EQ(clamped.max_output_bytes, cfg.max_allowed_limits.max_output_bytes);
}

TEST_F(ManifestFixture, TokenizesQuotedArgsAndRejectsShellInjection) {
    std::string err;
    auto ok = ChallengeManifest::tokenize_command(
        "python3 -m pytest \"public tests/\" 'test_a.py'", err);
    ASSERT_TRUE(ok.has_value()) << err;
    EXPECT_EQ(*ok, (std::vector<std::string>{"python3", "-m", "pytest", "public tests/", "test_a.py"}));

    EXPECT_FALSE(ChallengeManifest::tokenize_command("pytest; rm -rf /", err).has_value());
    EXPECT_FALSE(ChallengeManifest::tokenize_command("pytest && id", err).has_value());
    EXPECT_FALSE(ChallengeManifest::tokenize_command("pytest | cat", err).has_value());
    EXPECT_FALSE(ChallengeManifest::tokenize_command("pytest $(whoami)", err).has_value());
    EXPECT_FALSE(ChallengeManifest::tokenize_command("pytest \"unclosed", err).has_value());
    EXPECT_FALSE(ChallengeManifest::tokenize_command("   ", err).has_value());
}

TEST_F(ManifestFixture, LoadsStringAndArrayCommandsAndResourceOverrides) {
    auto p = write_manifest(R"({
        "slug": "py-order-leak",
        "title": "Fix Pool Leak",
        "language": "python",
        "difficulty": "HARD",
        "test_runner": "pytest",
        "banned_paths": ["hidden_tests/", ".git/"],
        "banned_symbols": ["os.system"],
        "test_commands": {
            "public": "uv run pytest public_tests/",
            "hidden": ["uv", "run", "pytest", "hidden_tests/"]
        },
        "resource_limits": {
            "timeout_ms": 4000,
            "max_memory_bytes": 134217728,
            "max_pids": 32
        },
        "env": {
            "UV_OFFLINE": "1"
        }
    })");

    std::string err;
    auto manifest = ChallengeManifest::load_from_file(p, err);
    ASSERT_TRUE(manifest.has_value()) << err;
    EXPECT_EQ(manifest->slug, "py-order-leak");
    EXPECT_EQ(manifest->language, "python");
    EXPECT_EQ(manifest->test_runner, "pytest");
    EXPECT_EQ(manifest->public_command, (std::vector<std::string>{"uv", "run", "pytest", "public_tests/"}));
    EXPECT_EQ(manifest->hidden_command, (std::vector<std::string>{"uv", "run", "pytest", "hidden_tests/"}));
    EXPECT_EQ(manifest->banned_symbols, (std::vector<std::string>{"os.system"}));
    ASSERT_TRUE(manifest->timeout_ms.has_value());
    EXPECT_EQ(*manifest->timeout_ms, 4000ULL);
    ASSERT_TRUE(manifest->max_memory_bytes.has_value());
    EXPECT_EQ(*manifest->max_memory_bytes, 134217728ULL);
    ASSERT_TRUE(manifest->max_pids.has_value());
    EXPECT_EQ(*manifest->max_pids, 32ULL);
    EXPECT_EQ(manifest->env, (std::vector<std::pair<std::string, std::string>>{{"UV_OFFLINE", "1"}}));
}

TEST_F(ManifestFixture, RejectsMissingOrInvalidManifest) {
    std::string err;
    EXPECT_FALSE(ChallengeManifest::load_from_file(temp_dir_ / "missing.json", err).has_value());

    auto bad_json = write_manifest("{not valid json");
    EXPECT_FALSE(ChallengeManifest::load_from_file(bad_json, err).has_value());

    auto missing_cmd = write_manifest(R"({"slug": "x", "test_commands": {}})");
    EXPECT_FALSE(ChallengeManifest::load_from_file(missing_cmd, err).has_value());
}

TEST_F(ManifestFixture, LoadsBuildCommandsArrayAndSingleBuildCommandShorthand) {
    auto p1 = write_manifest(R"({
        "slug": "cpp-sample",
        "title": "Fix Lock Inversion",
        "language": "cpp",
        "difficulty": "HARD",
        "test_runner": "gtest",
        "build_commands": [
            "cmake -S . -B build -G Ninja",
            ["cmake", "--build", "build", "-j2"]
        ],
        "test_commands": {
            "public": ["./build/public_tests"],
            "hidden": ["./build/hidden_tests"]
        }
    })");

    std::string err;
    auto m1 = ChallengeManifest::load_from_file(p1, err);
    ASSERT_TRUE(m1.has_value()) << err;
    ASSERT_EQ(m1->build_commands.size(), 2u);
    EXPECT_EQ(m1->build_commands[0],
              (std::vector<std::string>{"cmake", "-S", ".", "-B", "build", "-G", "Ninja"}));
    EXPECT_EQ(m1->build_commands[1],
              (std::vector<std::string>{"cmake", "--build", "build", "-j2"}));

    auto p2 = write_manifest(R"({
        "slug": "cpp-single",
        "title": "Single Build Step",
        "language": "cpp",
        "difficulty": "MEDIUM",
        "build_command": "g++ -std=c++20 src/main.cpp -o build/app",
        "test_commands": {
            "public": "./build/app"
        }
    })");

    auto m2 = ChallengeManifest::load_from_file(p2, err);
    ASSERT_TRUE(m2.has_value()) << err;
    ASSERT_EQ(m2->build_commands.size(), 1u);
    EXPECT_EQ(m2->build_commands[0],
              (std::vector<std::string>{"g++", "-std=c++20", "src/main.cpp", "-o", "build/app"}));
}

TEST_F(ManifestFixture, RejectsShellInjectionAndMalformedBuildCommands) {
    std::string err;

    auto shell_injection = write_manifest(R"({
        "slug": "cpp-bad",
        "language": "cpp",
        "build_commands": ["g++ main.cpp && rm -rf /"],
        "test_commands": { "public": "./a.out" }
    })");
    EXPECT_FALSE(ChallengeManifest::load_from_file(shell_injection, err).has_value());

    auto non_array = write_manifest(R"({
        "slug": "cpp-bad",
        "language": "cpp",
        "build_commands": "g++ main.cpp",
        "test_commands": { "public": "./a.out" }
    })");
    EXPECT_FALSE(ChallengeManifest::load_from_file(non_array, err).has_value());

    auto empty_elem = write_manifest(R"({
        "slug": "cpp-bad",
        "language": "cpp",
        "build_commands": [""],
        "test_commands": { "public": "./a.out" }
    })");
    EXPECT_FALSE(ChallengeManifest::load_from_file(empty_elem, err).has_value());

    auto both_keys = write_manifest(R"({
        "slug": "cpp-bad",
        "language": "cpp",
        "build_command": "g++ a.cpp",
        "build_commands": ["g++ b.cpp"],
        "test_commands": { "public": "./a.out" }
    })");
    EXPECT_FALSE(ChallengeManifest::load_from_file(both_keys, err).has_value());
}

TEST(TestOutputParserTest, ParsesPytestSummaries) {
    PytestOutputParser parser;
    EXPECT_TRUE(parser.can_parse("pytest", "=== 3 passed in 0.12s ==="));

    TestCounts c1 = parser.parse("1 passed in 0.03s");
    EXPECT_TRUE(c1.parsed);
    EXPECT_EQ(c1.passed, 1);
    EXPECT_EQ(c1.failed, 0);

    TestCounts c2 = parser.parse("==== 2 failed, 5 passed, 1 error in 0.45s ====");
    EXPECT_TRUE(c2.parsed);
    EXPECT_EQ(c2.passed, 5);
    EXPECT_EQ(c2.failed, 3);  // 2 failed + 1 error

    TestCounts c3 = parser.parse("collected 0 items\n\n=== 1 error in 0.01s ===");
    EXPECT_TRUE(c3.parsed);
    EXPECT_EQ(c3.passed, 0);
    EXPECT_EQ(c3.failed, 1);
}

TEST(TestOutputParserTest, ParsesGTestSummaries) {
    GTestOutputParser parser;
    const std::string out =
        "[==========] 12 tests from 2 test suites ran. (20 ms total)\n"
        "[  PASSED  ] 10 tests.\n"
        "[  FAILED  ] 2 tests, listed below:\n";
    EXPECT_TRUE(parser.can_parse("auto", out));
    TestCounts counts = parser.parse(out);
    EXPECT_TRUE(counts.parsed);
    EXPECT_EQ(counts.passed, 10);
    EXPECT_EQ(counts.failed, 2);
}

TEST(TestOutputParserTest, RegistryAllowsCustomParserRegistration) {
    class CustomParser final : public ITestOutputParser {
    public:
        std::string_view name() const noexcept override { return "custom"; }
        bool can_parse(std::string_view hint, std::string_view) const override {
            return hint == "custom";
        }
        TestCounts parse(std::string_view) const override { return {7, 1, true}; }
    };

    auto reg = TestOutputParserRegistry::with_defaults();
    reg.register_parser(std::make_unique<CustomParser>());
    TestCounts c = reg.parse("custom", "anything");
    EXPECT_TRUE(c.parsed);
    EXPECT_EQ(c.passed, 7);
    EXPECT_EQ(c.failed, 1);
}

TEST(TestOutputParserTest, RejectsIntegerOverflowAndIgnoresNonDurationLines) {
    PytestOutputParser py_parser;
    TestCounts overflow = py_parser.parse("=== 3000000000 passed in 0.01s ===");
    EXPECT_FALSE(overflow.parsed);

    TestCounts non_summary = py_parser.parse("0 passed in queue");
    EXPECT_FALSE(non_summary.parsed);
}

TEST(WorkerConfigTest, MasksHiddenOutputByDefaultAndUnionsBannedPaths) {
    WorkerConfig defaults;
    EXPECT_TRUE(defaults.mask_hidden_output);

    std::map<std::string, std::string> env = {
        {"CODEFORGE_BANNED_PATHS", "custom_secret/"},
        {"CODEFORGE_TIMEOUT_MS", "45000"},
    };
    auto getter = [&](const char* key) -> std::optional<std::string> {
        auto it = env.find(key);
        return it == env.end() ? std::nullopt : std::optional<std::string>(it->second);
    };
    WorkerConfig cfg = WorkerConfig::from_env_and_args(0, nullptr, getter);
    EXPECT_EQ(cfg.global_banned_paths,
              (std::vector<std::string>{".git/", ".venv/", "custom_secret/"}));
    ResourceLimits req;
    req.timeout_ms = std::chrono::milliseconds(40000);
    EXPECT_EQ(cfg.clamp_limits(req).timeout_ms.count(), 40000);
}

}  // namespace
