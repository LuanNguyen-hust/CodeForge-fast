#pragma once

#include <functional>
#include <iostream>
#include <sstream>
#include <stdexcept>
#include <string>
#include <vector>

namespace cf_test {

struct TestCase {
    std::string name;
    std::function<void()> fn;
};

inline std::vector<TestCase>& registry() {
    static std::vector<TestCase> tests;
    return tests;
}

struct Registrar {
    Registrar(const char* name, std::function<void()> fn) {
        registry().push_back(TestCase{name, std::move(fn)});
    }
};

class AssertionFailure : public std::runtime_error {
public:
    using std::runtime_error::runtime_error;
};

inline int run_all_tests() {
    int passed = 0;
    int failed = 0;
    std::cout << "[==========] Running " << registry().size() << " tests.\n";
    for (const auto& tc : registry()) {
        std::cout << "[ RUN      ] " << tc.name << "\n" << std::flush;
        try {
            tc.fn();
            std::cout << "[       OK ] " << tc.name << "\n" << std::flush;
            ++passed;
        } catch (const std::exception& ex) {
            std::cout << "  Failure: " << ex.what() << "\n";
            std::cout << "[  FAILED  ] " << tc.name << "\n" << std::flush;
            ++failed;
        }
    }
    std::cout << "[==========] " << (passed + failed) << " tests ran.\n";
    if (passed > 0) {
        std::cout << "[  PASSED  ] " << passed << (passed == 1 ? " test.\n" : " tests.\n");
    }
    if (failed > 0) {
        std::cout << "[  FAILED  ] " << failed << (failed == 1 ? " test.\n" : " tests.\n");
    }
    std::cout << std::flush;
    return failed == 0 ? 0 : 1;
}

}  // namespace cf_test

#define CF_TEST(test_name)                                                    \
    static void cf_test_fn_##test_name();                                     \
    static ::cf_test::Registrar cf_reg_##test_name(#test_name,                \
                                                   cf_test_fn_##test_name);   \
    static void cf_test_fn_##test_name()

#define CF_EXPECT_TRUE(cond)                                                  \
    do {                                                                      \
        if (!(cond)) {                                                        \
            std::ostringstream oss;                                           \
            oss << __FILE__ << ":" << __LINE__ << " expected true: " #cond;   \
            throw ::cf_test::AssertionFailure(oss.str());                     \
        }                                                                     \
    } while (0)

#define CF_EXPECT_EQ(actual, expected)                                        \
    do {                                                                      \
        const auto cf_act_ = (actual);                                        \
        const auto cf_exp_ = (expected);                                      \
        if (!(cf_act_ == cf_exp_)) {                                          \
            std::ostringstream oss;                                           \
            oss << __FILE__ << ":" << __LINE__ << " expected " #actual        \
                << " == " #expected;                                          \
            throw ::cf_test::AssertionFailure(oss.str());                     \
        }                                                                     \
    } while (0)
