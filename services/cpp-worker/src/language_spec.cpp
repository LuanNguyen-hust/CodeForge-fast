#include "language_spec.hpp"

#include <algorithm>
#include <cctype>

extern "C" {
const TSLanguage* tree_sitter_python();
const TSLanguage* tree_sitter_cpp();
}

namespace codeforge {

void LanguageRegistry::register_spec(LanguageSpec spec) {
    for (const auto& ext : spec.extensions) {
        ext_to_lang_[ext] = spec.language;
    }
    specs_by_lang_.insert_or_assign(static_cast<int>(spec.language), std::move(spec));
}

const LanguageSpec* LanguageRegistry::find_by_language(Language lang) const noexcept {
    auto it = specs_by_lang_.find(static_cast<int>(lang));
    if (it == specs_by_lang_.end()) {
        return nullptr;
    }
    return &it->second;
}

Language LanguageRegistry::detect_by_extension(const std::filesystem::path& file_path) const {
    std::string ext = file_path.extension().string();
    std::transform(ext.begin(), ext.end(), ext.begin(), [](unsigned char c) {
        return static_cast<char>(std::tolower(c));
    });
    auto it = ext_to_lang_.find(ext);
    if (it == ext_to_lang_.end()) {
        return Language::Unknown;
    }
    return it->second;
}

const LanguageRegistry& LanguageRegistry::defaults() {
    static const LanguageRegistry registry = []() {
        LanguageRegistry reg;

        LanguageSpec python_spec;
        python_spec.language = Language::Python;
        python_spec.name = "python";
        python_spec.scope_separator = ".";
        python_spec.extensions = {".py", ".pyw"};
        python_spec.grammar_fn = tree_sitter_python;
        python_spec.function_node_types = {"function_definition"};
        python_spec.class_node_types = {"class_definition"};
        python_spec.comment_node_types = {"comment"};
        python_spec.string_node_types = {"string", "concatenated_string"};
        python_spec.complexity_node_types = {
            "if_statement",
            "elif_clause",
            "for_statement",
            "while_statement",
            "except_clause",
            "conditional_expression",
            "case_clause",
            "if_clause",
            "boolean_operator",
        };
        python_spec.strip_leading_docstrings = true;
        reg.register_spec(std::move(python_spec));

        LanguageSpec cpp_spec;
        cpp_spec.language = Language::Cpp;
        cpp_spec.name = "cpp";
        cpp_spec.scope_separator = "::";
        cpp_spec.extensions = {
            ".cpp", ".cc", ".cxx", ".c", ".hpp", ".h", ".hh", ".hxx", ".inl", ".ipp", ".tpp", ".inc"};
        cpp_spec.grammar_fn = tree_sitter_cpp;
        cpp_spec.function_node_types = {"function_definition"};
        cpp_spec.class_node_types = {"class_specifier", "struct_specifier"};
        cpp_spec.comment_node_types = {"comment"};
        cpp_spec.string_node_types = {"string_literal", "raw_string_literal", "char_literal"};
        cpp_spec.complexity_node_types = {
            "if_statement",
            "for_statement",
            "for_range_loop",
            "while_statement",
            "do_statement",
            "catch_clause",
            "conditional_expression",
            "case_statement",
        };
        cpp_spec.complexity_binary_ops = {"&&", "||"};
        cpp_spec.strip_leading_docstrings = false;
        reg.register_spec(std::move(cpp_spec));

        return reg;
    }();
    return registry;
}

}  // namespace codeforge
