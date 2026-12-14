#include "test_output_parser.hpp"

#include <cctype>
#include <charconv>
#include <optional>
#include <string>
#include <vector>

namespace codeforge {
namespace {

std::vector<std::string_view> split_lines_sv(std::string_view text) {
    std::vector<std::string_view> lines;
    size_t pos = 0;
    while (pos < text.size()) {
        size_t nl = text.find('\n', pos);
        if (nl == std::string_view::npos) {
            lines.push_back(text.substr(pos));
            break;
        }
        std::string_view line = text.substr(pos, nl - pos);
        if (!line.empty() && line.back() == '\r') {
            line.remove_suffix(1);
        }
        lines.push_back(line);
        pos = nl + 1;
    }
    return lines;
}

std::optional<int> parse_leading_int(std::string_view sv) {
    size_t i = 0;
    while (i < sv.size() && std::isspace(static_cast<unsigned char>(sv[i]))) {
        ++i;
    }
    if (i >= sv.size() || !std::isdigit(static_cast<unsigned char>(sv[i]))) {
        return std::nullopt;
    }
    size_t start = i;
    while (i < sv.size() && std::isdigit(static_cast<unsigned char>(sv[i]))) {
        ++i;
    }
    int val = 0;
    auto [ptr, ec] = std::from_chars(sv.data() + start, sv.data() + i, val, 10);
    if (ec != std::errc() || ptr != sv.data() + i || val < 0 || val > 1'000'000) {
        return std::nullopt;
    }
    return val;
}

bool has_pytest_duration_suffix(std::string_view line) {
    size_t pos = line.rfind(" in ");
    if (pos == std::string_view::npos) {
        return false;
    }
    size_t i = pos + 4;
    if (i >= line.size() || !std::isdigit(static_cast<unsigned char>(line[i]))) {
        return false;
    }
    while (i < line.size() && (std::isdigit(static_cast<unsigned char>(line[i])) || line[i] == '.')) {
        ++i;
    }
    return i < line.size() && line[i] == 's';
}

std::optional<int> find_count_before_keyword(std::string_view line, std::string_view keyword) {
    size_t pos = 0;
    while ((pos = line.find(keyword, pos)) != std::string_view::npos) {
        // Ensure keyword boundary after keyword
        size_t after = pos + keyword.size();
        bool after_ok = (after == line.size()) ||
                        !std::isalnum(static_cast<unsigned char>(line[after]));
        if (after_ok && pos > 0) {
            // Walk backwards across spaces then digits
            size_t j = pos;
            while (j > 0 && line[j - 1] == ' ') {
                --j;
            }
            size_t digit_end = j;
            while (j > 0 && std::isdigit(static_cast<unsigned char>(line[j - 1]))) {
                --j;
            }
            bool before_ok = (j == 0) || !std::isalnum(static_cast<unsigned char>(line[j - 1]));
            if (before_ok && j < digit_end) {
                return parse_leading_int(line.substr(j, digit_end - j));
            }
        }
        pos += keyword.size();
    }
    return std::nullopt;
}

}  // namespace

bool PytestOutputParser::can_parse(std::string_view runner_hint, std::string_view output) const {
    if (runner_hint == "pytest") {
        return true;
    }
    if (runner_hint != "auto" && !runner_hint.empty()) {
        return false;
    }
    return output.find("passed in ") != std::string_view::npos ||
           output.find("failed in ") != std::string_view::npos ||
           output.find("error in ") != std::string_view::npos ||
           output.find("errors in ") != std::string_view::npos ||
           output.find("pytest") != std::string_view::npos;
}

TestCounts PytestOutputParser::parse(std::string_view output) const {
    auto lines = split_lines_sv(output);
    for (size_t i = lines.size(); i-- > 0;) {
        std::string_view line = lines[i];
        if (!has_pytest_duration_suffix(line)) {
            continue;
        }
        auto passed = find_count_before_keyword(line, "passed");
        auto failed = find_count_before_keyword(line, "failed");
        auto error = find_count_before_keyword(line, "error");
        auto errors = find_count_before_keyword(line, "errors");

        if (passed.has_value() || failed.has_value() || error.has_value() || errors.has_value()) {
            TestCounts counts;
            counts.passed = passed.value_or(0);
            counts.failed = failed.value_or(0) + error.value_or(0) + errors.value_or(0);
            counts.parsed = true;
            return counts;
        }
    }
    return TestCounts{};
}

bool GTestOutputParser::can_parse(std::string_view runner_hint, std::string_view output) const {
    if (runner_hint == "gtest") {
        return true;
    }
    if (runner_hint != "auto" && !runner_hint.empty()) {
        return false;
    }
    return output.find("[==========]") != std::string_view::npos ||
           output.find("[  PASSED  ]") != std::string_view::npos ||
           output.find("[  FAILED  ]") != std::string_view::npos;
}

TestCounts GTestOutputParser::parse(std::string_view output) const {
    TestCounts counts;
    for (std::string_view line : split_lines_sv(output)) {
        if (line.starts_with("[  PASSED  ] ")) {
            std::string_view rem = line.substr(13);
            if (auto n = parse_leading_int(rem); n && rem.find(" test") != std::string_view::npos) {
                counts.passed = *n;
                counts.parsed = true;
            }
        } else if (line.starts_with("[  FAILED  ] ")) {
            std::string_view rem = line.substr(13);
            if (auto n = parse_leading_int(rem); n && rem.find(" test") != std::string_view::npos) {
                counts.failed = *n;
                counts.parsed = true;
            }
        }
    }
    return counts;
}

TestOutputParserRegistry TestOutputParserRegistry::with_defaults() {
    TestOutputParserRegistry reg;
    reg.register_parser(std::make_unique<PytestOutputParser>());
    reg.register_parser(std::make_unique<GTestOutputParser>());
    return reg;
}

void TestOutputParserRegistry::register_parser(std::unique_ptr<ITestOutputParser> parser) {
    if (parser != nullptr) {
        parsers_.push_back(std::move(parser));
    }
}

TestCounts TestOutputParserRegistry::parse(std::string_view runner_hint,
                                           std::string_view output) const {
    // Prefer exact runner name match (most recently registered first).
    if (!runner_hint.empty() && runner_hint != "auto") {
        for (size_t i = parsers_.size(); i-- > 0;) {
            if (parsers_[i]->name() == runner_hint && parsers_[i]->can_parse(runner_hint, output)) {
                TestCounts c = parsers_[i]->parse(output);
                if (c.parsed) {
                    return c;
                }
            }
        }
    }

    for (size_t i = parsers_.size(); i-- > 0;) {
        if (parsers_[i]->can_parse(runner_hint, output)) {
            TestCounts c = parsers_[i]->parse(output);
            if (c.parsed) {
                return c;
            }
        }
    }
    return TestCounts{};
}

}  // namespace codeforge
