#pragma once

#include <atomic>

#include "execution_protocol.hpp"
#include "language_spec.hpp"
#include "test_output_parser.hpp"
#include "worker_config.hpp"

namespace codeforge {

class ExecutionEngine {
public:
    explicit ExecutionEngine(
        WorkerConfig config,
        TestOutputParserRegistry parsers = TestOutputParserRegistry::with_defaults(),
        const LanguageRegistry* languages = nullptr
    );

    [[nodiscard]] ExecutionResponse execute(const ExecutionRequest& request);

    [[nodiscard]] const WorkerConfig& config() const noexcept { return config_; }

private:
    WorkerConfig config_;
    TestOutputParserRegistry parsers_;
    const LanguageRegistry* languages_{nullptr};
    std::atomic<uint64_t> run_counter_{0};
};

}  // namespace codeforge
