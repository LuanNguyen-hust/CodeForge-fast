#pragma once

#include <cstdint>
#include <filesystem>
#include <nlohmann/json.hpp>
#include <string>
#include <tree_sitter/api.h>
#include <vector>

#include "language_spec.hpp"

namespace codeforge {

struct AstDiffSummary {
    std::vector<std::string> modified_functions;
    std::vector<std::string> modified_classes;
    int32_t complexity_delta{0};
    int32_t loc_delta{0};
    std::vector<std::string> banned_violations;
    std::string sanitized_diff;

    // JSON serialization helper for API responses
    NLOHMANN_DEFINE_TYPE_INTRUSIVE(
        AstDiffSummary,
        modified_functions,
        modified_classes,
        complexity_delta,
        loc_delta,
        banned_violations,
        sanitized_diff
    )
};

class AstDiffer {
public:
    explicit AstDiffer(Language lang = Language::Python,
                       const LanguageRegistry* registry = nullptr);
    ~AstDiffer();

    AstDiffer(const AstDiffer&) = delete;
    AstDiffer& operator=(const AstDiffer&) = delete;
    AstDiffer(AstDiffer&& other) noexcept;
    AstDiffer& operator=(AstDiffer&& other) noexcept;

    // Parse pre-patch vs post-patch sources and generate structural AST diff summary
    [[nodiscard]] AstDiffSummary diff_sources(
        const std::string& old_source,
        const std::string& new_source,
        const std::vector<std::string>& banned_symbols = {}
    );

    // Strip comments and docstrings from source code to prevent superficial edit spoofing
    [[nodiscard]] std::string strip_comments(const std::string& source);

    // Compute cyclomatic complexity of a source string
    [[nodiscard]] int32_t compute_cyclomatic_complexity(const std::string& source);

    // Language detection by file extension (.py -> Python, .cpp/.hpp/.cc/.cxx/.h -> Cpp)
    [[nodiscard]] static Language detect_language(const std::filesystem::path& file_path);

    // Set active language for parsing
    bool set_language(Language lang);

    // Check if parser initialized cleanly
    [[nodiscard]] bool is_valid() const noexcept { return parser_ != nullptr && language_ != nullptr; }

    [[nodiscard]] Language get_language() const noexcept { return current_lang_; }

private:
    const LanguageRegistry* registry_{nullptr};
    TSParser* parser_{nullptr};
    const TSLanguage* language_{nullptr};
    Language current_lang_{Language::Unknown};

    void init_parser(Language lang);
    void free_parser() noexcept;
};

} // namespace codeforge
