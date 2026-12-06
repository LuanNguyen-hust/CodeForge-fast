#pragma once

#include <memory>
#include <string_view>
#include <vector>

namespace codeforge {

struct TestCounts {
    int passed{0};
    int failed{0};
    bool parsed{false};
};

class ITestOutputParser {
public:
    virtual ~ITestOutputParser() = default;
    [[nodiscard]] virtual std::string_view name() const noexcept = 0;
    [[nodiscard]] virtual bool can_parse(std::string_view runner_hint,
                                         std::string_view output) const = 0;
    [[nodiscard]] virtual TestCounts parse(std::string_view output) const = 0;
};

class PytestOutputParser final : public ITestOutputParser {
public:
    [[nodiscard]] std::string_view name() const noexcept override { return "pytest"; }
    [[nodiscard]] bool can_parse(std::string_view runner_hint,
                                 std::string_view output) const override;
    [[nodiscard]] TestCounts parse(std::string_view output) const override;
};

class GTestOutputParser final : public ITestOutputParser {
public:
    [[nodiscard]] std::string_view name() const noexcept override { return "gtest"; }
    [[nodiscard]] bool can_parse(std::string_view runner_hint,
                                 std::string_view output) const override;
    [[nodiscard]] TestCounts parse(std::string_view output) const override;
};

class TestOutputParserRegistry {
public:
    TestOutputParserRegistry() = default;

    [[nodiscard]] static TestOutputParserRegistry with_defaults();

    void register_parser(std::unique_ptr<ITestOutputParser> parser);
    [[nodiscard]] TestCounts parse(std::string_view runner_hint, std::string_view output) const;

private:
    std::vector<std::unique_ptr<ITestOutputParser>> parsers_;
};

}  // namespace codeforge
