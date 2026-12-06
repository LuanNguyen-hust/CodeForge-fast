#pragma once

#include <tree_sitter/api.h>

#include <filesystem>
#include <string>
#include <unordered_map>
#include <unordered_set>
#include <vector>

namespace codeforge {

enum class Language {
    Python,
    Cpp,
    Unknown
};

using GrammarFactory = const TSLanguage* (*)();

// Declarative language specification driving tree-sitter parsing, comment/docstring
// stripping, complexity calculation, and symbol extraction without hardcoding per-language
// logic inside AstDiffer.
struct LanguageSpec {
    Language language{Language::Unknown};
    std::string name;
    std::string scope_separator;
    std::vector<std::string> extensions;
    GrammarFactory grammar_fn{nullptr};
    std::unordered_set<std::string> function_node_types;
    std::unordered_set<std::string> class_node_types;
    std::unordered_set<std::string> comment_node_types;
    std::unordered_set<std::string> string_node_types;
    std::unordered_set<std::string> complexity_node_types;
    std::unordered_set<std::string> complexity_binary_ops;
    bool strip_leading_docstrings{false};
};

class LanguageRegistry {
public:
    LanguageRegistry() = default;

    // Returns the shared default registry pre-populated with Python and C++.
    static const LanguageRegistry& defaults();

    void register_spec(LanguageSpec spec);

    [[nodiscard]] const LanguageSpec* find_by_language(Language lang) const noexcept;
    [[nodiscard]] Language detect_by_extension(const std::filesystem::path& file_path) const;

private:
    std::unordered_map<int, LanguageSpec> specs_by_lang_;
    std::unordered_map<std::string, Language> ext_to_lang_;
};

}  // namespace codeforge
