#include "ast_differ.hpp"

#include <algorithm>
#include <cctype>
#include <map>
#include <memory>
#include <set>
#include <sstream>
#include <string_view>
#include <unordered_map>
#include <utility>
#include <vector>

namespace codeforge {
namespace {

using TreePtr = std::unique_ptr<TSTree, decltype(&ts_tree_delete)>;

struct ByteSpan {
    uint32_t start{0};
    uint32_t end{0};
};

TreePtr parse_tree(TSParser* parser, const std::string& source) {
    if (parser == nullptr) {
        return TreePtr(nullptr, &ts_tree_delete);
    }
    return TreePtr(
        ts_parser_parse_string(parser, nullptr, source.data(), static_cast<uint32_t>(source.size())),
        &ts_tree_delete);
}

std::string_view node_type(TSNode node) {
    const char* t = ts_node_type(node);
    return t != nullptr ? std::string_view(t) : std::string_view{};
}

std::string_view node_text(TSNode node, const std::string& source) {
    uint32_t start = ts_node_start_byte(node);
    uint32_t end = ts_node_end_byte(node);
    if (start >= source.size() || end < start) {
        return {};
    }
    end = std::min<uint32_t>(end, static_cast<uint32_t>(source.size()));
    return std::string_view(source.data() + start, end - start);
}

std::string trim_copy(std::string_view sv) {
    size_t b = 0;
    while (b < sv.size() && std::isspace(static_cast<unsigned char>(sv[b]))) {
        ++b;
    }
    size_t e = sv.size();
    while (e > b && std::isspace(static_cast<unsigned char>(sv[e - 1]))) {
        --e;
    }
    return std::string(sv.substr(b, e - b));
}

bool is_leading_docstring_stmt(TSNode child, const LanguageSpec& spec) {
    if (node_type(child) != "expression_statement") {
        return false;
    }
    uint32_t named_count = ts_node_named_child_count(child);
    if (named_count != 1) {
        return false;
    }
    TSNode inner = ts_node_named_child(child, 0);
    return spec.string_node_types.count(std::string(node_type(inner))) > 0;
}

bool is_first_non_comment_docstring(TSNode parent,
                                    TSNode candidate,
                                    const LanguageSpec& spec) {
    if (!spec.strip_leading_docstrings || ts_node_is_null(parent)) {
        return false;
    }
    std::string_view ptype = node_type(parent);
    bool eligible_container = (ptype == "module");
    if (!eligible_container && ptype == "block") {
        TSNode gp = ts_node_parent(parent);
        if (!ts_node_is_null(gp)) {
            std::string_view gptype = node_type(gp);
            eligible_container =
                spec.function_node_types.count(std::string(gptype)) > 0 ||
                spec.class_node_types.count(std::string(gptype)) > 0;
        }
    }
    if (!eligible_container) {
        return false;
    }
    uint32_t n = ts_node_named_child_count(parent);
    for (uint32_t i = 0; i < n; ++i) {
        TSNode ch = ts_node_named_child(parent, i);
        if (spec.comment_node_types.count(std::string(node_type(ch))) > 0) {
            continue;
        }
        if (ts_node_eq(ch, candidate)) {
            return is_leading_docstring_stmt(candidate, spec);
        }
        return false;
    }
    return false;
}

constexpr size_t kMaxAstDepth = 2048;
constexpr size_t kMaxAstNodes = 500000;
constexpr size_t kMaxDpMatrixCells = 1000000;
constexpr size_t kMaxSanitizedDiffBytes = 64 * 1024;

bool is_ident_char(char c) {
    const unsigned char uc = static_cast<unsigned char>(c);
    return std::isalnum(uc) || uc == '_';
}

void collect_ignored_spans(TSNode root,
                           const LanguageSpec& spec,
                           std::vector<ByteSpan>& spans) {
    if (ts_node_is_null(root)) {
        return;
    }
    struct Frame {
        TSNode node;
        size_t depth;
    };
    std::vector<Frame> stack;
    stack.push_back({root, 0});
    size_t visited = 0;

    while (!stack.empty() && visited < kMaxAstNodes) {
        Frame cur = stack.back();
        stack.pop_back();
        ++visited;
        if (ts_node_is_null(cur.node) || cur.depth > kMaxAstDepth) {
            continue;
        }
        std::string_view type = node_type(cur.node);
        if (spec.comment_node_types.count(std::string(type)) > 0) {
            spans.push_back({ts_node_start_byte(cur.node), ts_node_end_byte(cur.node)});
            continue;
        }
        if (spec.strip_leading_docstrings &&
            is_first_non_comment_docstring(ts_node_parent(cur.node), cur.node, spec)) {
            spans.push_back({ts_node_start_byte(cur.node), ts_node_end_byte(cur.node)});
            continue;
        }
        uint32_t count = ts_node_child_count(cur.node);
        for (uint32_t i = count; i-- > 0;) {
            stack.push_back({ts_node_child(cur.node, i), cur.depth + 1});
        }
    }
}

std::string remove_spans_cleanly(const std::string& source, std::vector<ByteSpan> spans) {
    if (spans.empty()) {
        return source;
    }
    std::sort(spans.begin(), spans.end(), [](const ByteSpan& a, const ByteSpan& b) {
        return a.start < b.start || (a.start == b.start && a.end < b.end);
    });

    struct AdjustedSpan {
        uint32_t start;
        uint32_t end;
        bool insert_space;
    };

    // Merge overlapping/adjacent spans and expand full-line comment/docstring spans.
    std::vector<AdjustedSpan> adjusted;
    for (ByteSpan sp : spans) {
        if (sp.start > source.size()) {
            continue;
        }
        sp.end = std::min<uint32_t>(sp.end, static_cast<uint32_t>(source.size()));

        // Check left to line start
        uint32_t line_start = sp.start;
        while (line_start > 0 && source[line_start - 1] != '\n') {
            --line_start;
        }
        bool only_ws_left = true;
        for (uint32_t i = line_start; i < sp.start; ++i) {
            if (source[i] != ' ' && source[i] != '\t') {
                only_ws_left = false;
                break;
            }
        }

        // Check right to line end
        uint32_t line_end = sp.end;
        bool only_ws_right = true;
        while (line_end < source.size() && source[line_end] != '\n') {
            if (source[line_end] != ' ' && source[line_end] != '\t' && source[line_end] != '\r') {
                only_ws_right = false;
                break;
            }
            ++line_end;
        }

        bool insert_space = false;
        if (only_ws_left && only_ws_right) {
            sp.start = line_start;
            if (line_end < source.size() && source[line_end] == '\n') {
                sp.end = line_end + 1;
            } else {
                sp.end = line_end;
            }
        } else if (only_ws_right) {
            // Inline comment at end of line: trim horizontal spaces preceding the comment.
            while (sp.start > line_start &&
                   (source[sp.start - 1] == ' ' || source[sp.start - 1] == '\t')) {
                --sp.start;
            }
        } else if (!only_ws_left && sp.start > 0 && sp.end < source.size() &&
                   is_ident_char(source[sp.start - 1]) && is_ident_char(source[sp.end])) {
            // Avoid merging adjacent tokens like `int/*c*/x` into `intx`.
            insert_space = true;
        }

        if (!adjusted.empty() && sp.start <= adjusted.back().end) {
            adjusted.back().end = std::max(adjusted.back().end, sp.end);
            adjusted.back().insert_space = adjusted.back().insert_space || insert_space;
        } else {
            adjusted.push_back({sp.start, sp.end, insert_space});
        }
    }

    std::string out;
    out.reserve(source.size());
    uint32_t cursor = 0;
    for (const auto& sp : adjusted) {
        if (sp.start > cursor) {
            out.append(source, cursor, sp.start - cursor);
        }
        if (sp.insert_space) {
            out.push_back(' ');
        }
        cursor = std::max(cursor, sp.end);
    }
    if (cursor < source.size()) {
        out.append(source, cursor, source.size() - cursor);
    }
    return out;
}

void walk_complexity(TSNode root,
                     const std::string& source,
                     const LanguageSpec& spec,
                     int32_t& branches,
                     bool& has_code_token) {
    if (ts_node_is_null(root)) {
        return;
    }
    struct Frame {
        TSNode node;
        size_t depth;
    };
    std::vector<Frame> stack;
    stack.push_back({root, 0});
    size_t visited = 0;

    while (!stack.empty() && visited < kMaxAstNodes) {
        Frame cur = stack.back();
        stack.pop_back();
        ++visited;
        if (ts_node_is_null(cur.node) || cur.depth > kMaxAstDepth) {
            continue;
        }
        std::string_view type = node_type(cur.node);
        if (spec.comment_node_types.count(std::string(type)) > 0) {
            continue;
        }
        if (spec.strip_leading_docstrings &&
            is_first_non_comment_docstring(ts_node_parent(cur.node), cur.node, spec)) {
            continue;
        }

        uint32_t count = ts_node_child_count(cur.node);
        if (count == 0) {
            if (!trim_copy(node_text(cur.node, source)).empty()) {
                has_code_token = true;
            }
            continue;
        }

        if (spec.complexity_node_types.count(std::string(type)) > 0) {
            if (type == "case_statement") {
                TSNode kw = ts_node_child(cur.node, 0);
                if (!ts_node_is_null(kw) && node_text(kw, source) == "case") {
                    ++branches;
                }
            } else {
                ++branches;
            }
        } else if (!spec.complexity_binary_ops.empty() && type == "binary_expression") {
            TSNode op = ts_node_child_by_field_name(cur.node, "operator", 8);
            if (!ts_node_is_null(op) &&
                spec.complexity_binary_ops.count(std::string(node_text(op, source))) > 0) {
                ++branches;
            }
        }

        for (uint32_t i = count; i-- > 0;) {
            stack.push_back({ts_node_child(cur.node, i), cur.depth + 1});
        }
    }
}

void append_canonical_fingerprint(TSNode root,
                                  const std::string& source,
                                  const LanguageSpec& spec,
                                  std::string& out) {
    if (ts_node_is_null(root)) {
        return;
    }
    struct Frame {
        TSNode node;
        size_t depth;
        bool closing;
    };
    std::vector<Frame> stack;
    stack.push_back({root, 0, false});
    size_t visited = 0;

    while (!stack.empty() && visited < kMaxAstNodes && out.size() < 512 * 1024) {
        Frame cur = stack.back();
        stack.pop_back();
        if (cur.closing) {
            out.push_back(')');
            continue;
        }
        ++visited;
        if (ts_node_is_null(cur.node) || cur.depth > kMaxAstDepth) {
            continue;
        }
        std::string_view type = node_type(cur.node);
        if (spec.comment_node_types.count(std::string(type)) > 0) {
            continue;
        }
        if (spec.strip_leading_docstrings &&
            is_first_non_comment_docstring(ts_node_parent(cur.node), cur.node, spec)) {
            continue;
        }

        uint32_t count = ts_node_child_count(cur.node);
        if (count == 0) {
            std::string tok = trim_copy(node_text(cur.node, source));
            if (!tok.empty()) {
                out.push_back('[');
                out.append(type);
                out.push_back(':');
                out.append(tok);
                out.push_back(']');
            }
            continue;
        }

        out.push_back('(');
        out.append(type);
        stack.push_back({cur.node, cur.depth, true});
        for (uint32_t i = count; i-- > 0;) {
            stack.push_back({ts_node_child(cur.node, i), cur.depth + 1, false});
        }
    }
}

TSNode fingerprint_target_node(TSNode node) {
    TSNode parent = ts_node_parent(node);
    if (!ts_node_is_null(parent)) {
        std::string_view ptype = node_type(parent);
        if (ptype == "decorated_definition" || ptype == "template_declaration") {
            return parent;
        }
    }
    return node;
}

std::string unwrap_cpp_function_name(TSNode decl, const std::string& source) {
    TSNode cur = decl;
    while (!ts_node_is_null(cur)) {
        std::string_view t = node_type(cur);
        if (t == "function_declarator") {
            TSNode inner = ts_node_child_by_field_name(cur, "declarator", 10);
            if (ts_node_is_null(inner)) {
                return {};
            }
            std::string_view itype = node_type(inner);
            if (itype == "parenthesized_declarator") {
                cur = inner;
                continue;
            }
            return trim_copy(node_text(inner, source));
        }
        if (t == "pointer_declarator" || t == "reference_declarator" ||
            t == "parenthesized_declarator" || t == "attributed_declarator") {
            TSNode next = ts_node_child_by_field_name(cur, "declarator", 10);
            if (ts_node_is_null(next) && ts_node_named_child_count(cur) > 0) {
                next = ts_node_named_child(cur, 0);
            }
            cur = next;
            continue;
        }
        break;
    }
    return {};
}

std::string extract_function_name(TSNode node,
                                  const std::string& source,
                                  const LanguageSpec& spec,
                                  const std::vector<std::string>& scope_stack) {
    std::string raw_name;
    if (spec.language == Language::Python) {
        TSNode name_node = ts_node_child_by_field_name(node, "name", 4);
        if (!ts_node_is_null(name_node)) {
            raw_name = trim_copy(node_text(name_node, source));
        }
    } else if (spec.language == Language::Cpp) {
        TSNode decl = ts_node_child_by_field_name(node, "declarator", 10);
        raw_name = unwrap_cpp_function_name(decl, source);
    }

    if (raw_name.empty()) {
        return {};
    }
    if (!scope_stack.empty() && raw_name.find(spec.scope_separator) == std::string::npos) {
        std::string qualified;
        for (const auto& s : scope_stack) {
            qualified.append(s);
            qualified.append(spec.scope_separator);
        }
        qualified.append(raw_name);
        return qualified;
    }
    return raw_name;
}

struct SymbolMaps {
    std::map<std::string, std::string> functions;
    std::map<std::string, std::string> classes;
};

void collect_symbols(TSNode root,
                     const std::string& source,
                     const LanguageSpec& spec,
                     std::vector<std::string>& scope_stack,
                     SymbolMaps& symbols) {
    if (ts_node_is_null(root)) {
        return;
    }
    struct Frame {
        TSNode node;
        size_t depth;
        bool pop_scope;
    };
    std::vector<Frame> stack;
    stack.push_back({root, 0, false});
    size_t visited = 0;

    while (!stack.empty() && visited < kMaxAstNodes) {
        Frame cur = stack.back();
        stack.pop_back();
        if (cur.pop_scope) {
            if (!scope_stack.empty()) {
                scope_stack.pop_back();
            }
            continue;
        }
        ++visited;
        if (ts_node_is_null(cur.node) || cur.depth > kMaxAstDepth) {
            continue;
        }
        std::string_view type = node_type(cur.node);
        if (spec.comment_node_types.count(std::string(type)) > 0) {
            continue;
        }

        if (spec.class_node_types.count(std::string(type)) > 0) {
            TSNode body = ts_node_child_by_field_name(cur.node, "body", 4);
            TSNode name_node = ts_node_child_by_field_name(cur.node, "name", 4);
            // Skip C++ forward declarations (no body) or anonymous structs
            if (!ts_node_is_null(body) && !ts_node_is_null(name_node)) {
                std::string cls_name = trim_copy(node_text(name_node, source));
                std::string qual_name;
                for (const auto& s : scope_stack) {
                    qual_name.append(s);
                    qual_name.append(spec.scope_separator);
                }
                qual_name.append(cls_name);

                std::string fp;
                append_canonical_fingerprint(fingerprint_target_node(cur.node), source, spec, fp);
                symbols.classes[qual_name] = std::move(fp);

                scope_stack.push_back(cls_name);
                stack.push_back({cur.node, cur.depth, true});
                uint32_t count = ts_node_named_child_count(cur.node);
                for (uint32_t i = count; i-- > 0;) {
                    stack.push_back({ts_node_named_child(cur.node, i), cur.depth + 1, false});
                }
                continue;
            }
        }

        if (spec.function_node_types.count(std::string(type)) > 0) {
            std::string qual_name = extract_function_name(cur.node, source, spec, scope_stack);
            if (!qual_name.empty()) {
                std::string fp;
                append_canonical_fingerprint(fingerprint_target_node(cur.node), source, spec, fp);
                symbols.functions[qual_name] = std::move(fp);
            }
        }

        uint32_t count = ts_node_named_child_count(cur.node);
        for (uint32_t i = count; i-- > 0;) {
            stack.push_back({ts_node_named_child(cur.node, i), cur.depth + 1, false});
        }
    }
}

std::vector<std::string> diff_symbol_maps(const std::map<std::string, std::string>& old_map,
                                          const std::map<std::string, std::string>& new_map) {
    std::set<std::string> changed;
    for (const auto& [name, fp] : old_map) {
        auto it = new_map.find(name);
        if (it == new_map.end() || it->second != fp) {
            changed.insert(name);
        }
    }
    for (const auto& [name, fp] : new_map) {
        if (old_map.find(name) == old_map.end()) {
            changed.insert(name);
        }
    }
    return std::vector<std::string>(changed.begin(), changed.end());
}

std::string resolve_py_attribute_chain(TSNode node,
                                       const std::string& source,
                                       const std::unordered_map<std::string, std::string>& aliases,
                                       std::string& out_resolved,
                                       size_t depth = 0) {
    if (depth > 64 || ts_node_is_null(node)) {
        return {};
    }
    if (node_type(node) == "attribute") {
        TSNode obj = ts_node_child_by_field_name(node, "object", 6);
        TSNode attr = ts_node_child_by_field_name(node, "attribute", 9);
        std::string obj_resolved;
        std::string obj_raw = resolve_py_attribute_chain(obj, source, aliases, obj_resolved, depth + 1);
        std::string attr_txt = trim_copy(node_text(attr, source));
        if (!obj_raw.empty() && !attr_txt.empty()) {
            if (!obj_resolved.empty()) {
                out_resolved = obj_resolved + "." + attr_txt;
            }
            return obj_raw + "." + attr_txt;
        }
        return {};
    }
    if (node_type(node) == "identifier") {
        std::string raw = trim_copy(node_text(node, source));
        auto it = aliases.find(raw);
        if (it != aliases.end()) {
            out_resolved = it->second;
        } else {
            out_resolved = raw;
        }
        return raw;
    }
    return {};
}

void extract_identifiers_from_text(std::string_view text, std::set<std::string>& refs) {
    size_t i = 0;
    while (i < text.size()) {
        const unsigned char ch = static_cast<unsigned char>(text[i]);
        if (std::isalpha(ch) || ch == '_') {
            size_t start = i;
            ++i;
            while (i < text.size() && is_ident_char(text[i])) {
                ++i;
            }
            refs.emplace(text.substr(start, i - start));
        } else {
            ++i;
        }
    }
}

void collect_symbol_references(TSNode root,
                               const std::string& source,
                               const LanguageSpec& spec,
                               std::unordered_map<std::string, std::string>& py_aliases,
                               std::set<std::string>& refs) {
    if (ts_node_is_null(root)) {
        return;
    }
    struct Frame {
        TSNode node;
        size_t depth;
    };
    std::vector<Frame> stack;
    stack.push_back({root, 0});
    size_t visited = 0;

    while (!stack.empty() && visited < kMaxAstNodes) {
        Frame cur = stack.back();
        stack.pop_back();
        ++visited;
        if (ts_node_is_null(cur.node) || cur.depth > kMaxAstDepth) {
            continue;
        }
        std::string_view type = node_type(cur.node);
        if (spec.comment_node_types.count(std::string(type)) > 0 ||
            spec.string_node_types.count(std::string(type)) > 0) {
            continue;
        }

        if (spec.language == Language::Python) {
            if (type == "import_statement") {
                uint32_t n = ts_node_named_child_count(cur.node);
                for (uint32_t i = 0; i < n; ++i) {
                    TSNode ch = ts_node_named_child(cur.node, i);
                    std::string_view ctype = node_type(ch);
                    if (ctype == "dotted_name") {
                        refs.insert(trim_copy(node_text(ch, source)));
                    } else if (ctype == "aliased_import") {
                        TSNode name_n = ts_node_child_by_field_name(ch, "name", 4);
                        TSNode alias_n = ts_node_child_by_field_name(ch, "alias", 5);
                        std::string orig = trim_copy(node_text(name_n, source));
                        std::string alias = trim_copy(node_text(alias_n, source));
                        if (!orig.empty()) {
                            refs.insert(orig);
                            if (!alias.empty()) {
                                py_aliases[alias] = orig;
                            }
                        }
                    }
                }
                continue;
            }

            if (type == "import_from_statement") {
                TSNode mod_n = ts_node_child_by_field_name(cur.node, "module_name", 11);
                std::string mod_name = trim_copy(node_text(mod_n, source));
                if (!mod_name.empty()) {
                    refs.insert(mod_name);
                }
                uint32_t n = ts_node_named_child_count(cur.node);
                for (uint32_t i = 0; i < n; ++i) {
                    TSNode ch = ts_node_named_child(cur.node, i);
                    if (!ts_node_is_null(mod_n) && ts_node_eq(ch, mod_n)) {
                        continue;
                    }
                    std::string_view ctype = node_type(ch);
                    if (ctype == "dotted_name") {
                        std::string sym = trim_copy(node_text(ch, source));
                        if (!sym.empty()) {
                            refs.insert(sym);
                            if (!mod_name.empty()) {
                                std::string full = mod_name + "." + sym;
                                refs.insert(full);
                                py_aliases[sym] = full;
                            }
                        }
                    } else if (ctype == "aliased_import") {
                        TSNode name_n = ts_node_child_by_field_name(ch, "name", 4);
                        TSNode alias_n = ts_node_child_by_field_name(ch, "alias", 5);
                        std::string sym = trim_copy(node_text(name_n, source));
                        std::string alias = trim_copy(node_text(alias_n, source));
                        if (!sym.empty()) {
                            refs.insert(sym);
                            std::string full = mod_name.empty() ? sym : (mod_name + "." + sym);
                            refs.insert(full);
                            if (!alias.empty()) {
                                py_aliases[alias] = full;
                            }
                        }
                    }
                }
                continue;
            }

            if (type == "attribute") {
                std::string resolved;
                std::string raw = resolve_py_attribute_chain(cur.node, source, py_aliases, resolved);
                if (!raw.empty()) {
                    refs.insert(raw);
                }
                if (!resolved.empty()) {
                    refs.insert(resolved);
                }
            }
        } else if (spec.language == Language::Cpp && type == "preproc_arg") {
            extract_identifiers_from_text(node_text(cur.node, source), refs);
        }

        if (type == "identifier" || type == "field_identifier" || type == "qualified_identifier" ||
            type == "field_expression") {
            std::string txt = trim_copy(node_text(cur.node, source));
            if (!txt.empty()) {
                refs.insert(txt);
                auto it = py_aliases.find(txt);
                if (it != py_aliases.end()) {
                    refs.insert(it->second);
                }
            }
        }

        uint32_t count = ts_node_named_child_count(cur.node);
        for (uint32_t i = count; i-- > 0;) {
            stack.push_back({ts_node_named_child(cur.node, i), cur.depth + 1});
        }
    }
}

std::vector<std::string> split_lines(const std::string& text) {
    std::vector<std::string> lines;
    std::istringstream iss(text);
    std::string line;
    while (std::getline(iss, line)) {
        if (!line.empty() && line.back() == '\r') {
            line.pop_back();
        }
        lines.push_back(std::move(line));
    }
    return lines;
}

int32_t count_non_empty_lines(const std::string& text) {
    int32_t count = 0;
    for (const auto& line : split_lines(text)) {
        if (!trim_copy(line).empty()) {
            ++count;
        }
    }
    return count;
}

struct DiffOp {
    char kind;  // ' ', '-', '+'
    size_t old_idx;
    size_t new_idx;
};

std::string compute_unified_line_diff(const std::string& old_text, const std::string& new_text) {
    if (old_text == new_text) {
        return {};
    }
    const std::vector<std::string> a = split_lines(old_text);
    const std::vector<std::string> b = split_lines(new_text);

    // Trim common prefix and suffix before checking DP budget so small edits in large files stay fast.
    size_t prefix = 0;
    while (prefix < a.size() && prefix < b.size() && a[prefix] == b[prefix]) {
        ++prefix;
    }
    size_t suffix = 0;
    while (suffix < (a.size() - prefix) && suffix < (b.size() - prefix) &&
           a[a.size() - 1 - suffix] == b[b.size() - 1 - suffix]) {
        ++suffix;
    }

    const size_t n = a.size() - prefix - suffix;
    const size_t m = b.size() - prefix - suffix;

    // Guard against O(N*M) memory explosion on massive adversarial diffs.
    if (n > 0 && m > 0 && n > kMaxDpMatrixCells / m) {
        std::ostringstream out;
        out << "@@ -" << (prefix + 1) << "," << n
            << " +" << (prefix + 1) << "," << m << " @@\n";
        for (size_t i = 0; i < n && out.tellp() < static_cast<std::streampos>(kMaxSanitizedDiffBytes); ++i) {
            out << '-' << a[prefix + i] << '\n';
        }
        for (size_t j = 0; j < m && out.tellp() < static_cast<std::streampos>(kMaxSanitizedDiffBytes); ++j) {
            out << '+' << b[prefix + j] << '\n';
        }
        std::string res = out.str();
        if (res.size() > kMaxSanitizedDiffBytes) {
            res.resize(kMaxSanitizedDiffBytes);
            res.append("\n... [diff truncated]\n");
        }
        return res;
    }

    // LCS DP table over the trimmed diff window only
    std::vector<std::vector<size_t>> dp(n + 1, std::vector<size_t>(m + 1, 0));
    for (size_t i = n; i-- > 0;) {
        for (size_t j = m; j-- > 0;) {
            if (a[prefix + i] == b[prefix + j]) {
                dp[i][j] = 1 + dp[i + 1][j + 1];
            } else {
                dp[i][j] = std::max(dp[i + 1][j], dp[i][j + 1]);
            }
        }
    }

    std::vector<DiffOp> ops;
    ops.reserve(a.size() + b.size());
    for (size_t k = 0; k < prefix; ++k) {
        ops.push_back({' ', k, k});
    }

    size_t i = 0;
    size_t j = 0;
    while (i < n && j < m) {
        if (a[prefix + i] == b[prefix + j]) {
            ops.push_back({' ', prefix + i, prefix + j});
            ++i;
            ++j;
        } else if (dp[i + 1][j] >= dp[i][j + 1]) {
            ops.push_back({'-', prefix + i, prefix + j});
            ++i;
        } else {
            ops.push_back({'+', prefix + i, prefix + j});
            ++j;
        }
    }
    while (i < n) {
        ops.push_back({'-', prefix + i, prefix + j});
        ++i;
    }
    while (j < m) {
        ops.push_back({'+', prefix + i, prefix + j});
        ++j;
    }

    for (size_t k = 0; k < suffix; ++k) {
        ops.push_back({' ', a.size() - suffix + k, b.size() - suffix + k});
    }

    constexpr size_t kContext = 3;
    std::vector<bool> include(ops.size(), false);
    for (size_t idx = 0; idx < ops.size(); ++idx) {
        if (ops[idx].kind != ' ') {
            size_t lo = idx > kContext ? idx - kContext : 0;
            size_t hi = std::min(ops.size(), idx + kContext + 1);
            for (size_t k = lo; k < hi; ++k) {
                include[k] = true;
            }
        }
    }

    std::ostringstream out;
    size_t idx = 0;
    while (idx < ops.size()) {
        if (!include[idx]) {
            ++idx;
            continue;
        }
        size_t start = idx;
        size_t old_count = 0;
        size_t new_count = 0;
        while (idx < ops.size() && include[idx]) {
            if (ops[idx].kind == ' ' || ops[idx].kind == '-') {
                ++old_count;
            }
            if (ops[idx].kind == ' ' || ops[idx].kind == '+') {
                ++new_count;
            }
            ++idx;
        }
        size_t old_start = old_count > 0 ? ops[start].old_idx + 1 : ops[start].old_idx;
        size_t new_start = new_count > 0 ? ops[start].new_idx + 1 : ops[start].new_idx;
        out << "@@ -" << old_start << "," << old_count
            << " +" << new_start << "," << new_count << " @@\n";
        for (size_t k = start; k < idx; ++k) {
            if (ops[k].kind == ' ') {
                out << ' ' << a[ops[k].old_idx] << '\n';
            } else if (ops[k].kind == '-') {
                out << '-' << a[ops[k].old_idx] << '\n';
            } else {
                out << '+' << b[ops[k].new_idx] << '\n';
            }
        }
    }
    return out.str();
}

}  // namespace

AstDiffer::AstDiffer(Language lang, const LanguageRegistry* registry)
    : registry_(registry != nullptr ? registry : &LanguageRegistry::defaults()) {
    init_parser(lang);
}

AstDiffer::~AstDiffer() {
    free_parser();
}

AstDiffer::AstDiffer(AstDiffer&& other) noexcept
    : registry_(other.registry_),
      parser_(other.parser_),
      language_(other.language_),
      current_lang_(other.current_lang_) {
    other.parser_ = nullptr;
    other.language_ = nullptr;
    other.current_lang_ = Language::Unknown;
}

AstDiffer& AstDiffer::operator=(AstDiffer&& other) noexcept {
    if (this != &other) {
        free_parser();
        registry_ = other.registry_;
        parser_ = other.parser_;
        language_ = other.language_;
        current_lang_ = other.current_lang_;
        other.parser_ = nullptr;
        other.language_ = nullptr;
        other.current_lang_ = Language::Unknown;
    }
    return *this;
}

void AstDiffer::init_parser(Language lang) {
    if (parser_ == nullptr) {
        parser_ = ts_parser_new();
    }
    set_language(lang);
}

void AstDiffer::free_parser() noexcept {
    if (parser_ != nullptr) {
        ts_parser_delete(parser_);
        parser_ = nullptr;
    }
    language_ = nullptr;
    current_lang_ = Language::Unknown;
}

bool AstDiffer::set_language(Language lang) {
    current_lang_ = lang;
    if (parser_ == nullptr) {
        parser_ = ts_parser_new();
    }
    const LanguageSpec* spec =
        registry_ != nullptr ? registry_->find_by_language(lang) : nullptr;
    if (spec == nullptr || spec->grammar_fn == nullptr) {
        language_ = nullptr;
        return false;
    }
    const TSLanguage* ts_lang = spec->grammar_fn();
    if (ts_lang == nullptr || !ts_parser_set_language(parser_, ts_lang)) {
        language_ = nullptr;
        return false;
    }
    language_ = ts_lang;
    return true;
}

Language AstDiffer::detect_language(const std::filesystem::path& file_path) {
    return LanguageRegistry::defaults().detect_by_extension(file_path);
}

std::string AstDiffer::strip_comments(const std::string& source) {
    if (!is_valid() || source.empty()) {
        return source;
    }
    const LanguageSpec* spec = registry_->find_by_language(current_lang_);
    if (spec == nullptr) {
        return source;
    }
    TreePtr tree = parse_tree(parser_, source);
    if (!tree) {
        return source;
    }

    std::vector<ByteSpan> spans;
    collect_ignored_spans(ts_tree_root_node(tree.get()), *spec, spans);
    return remove_spans_cleanly(source, std::move(spans));
}

int32_t AstDiffer::compute_cyclomatic_complexity(const std::string& source) {
    if (!is_valid() || source.empty()) {
        return 0;
    }
    const LanguageSpec* spec = registry_->find_by_language(current_lang_);
    if (spec == nullptr) {
        return 0;
    }
    TreePtr tree = parse_tree(parser_, source);
    if (!tree) {
        return 0;
    }

    int32_t branches = 0;
    bool has_code_token = false;
    walk_complexity(ts_tree_root_node(tree.get()), source, *spec, branches, has_code_token);
    return has_code_token ? (1 + branches) : 0;
}

AstDiffSummary AstDiffer::diff_sources(const std::string& old_source,
                                       const std::string& new_source,
                                       const std::vector<std::string>& banned_symbols) {
    AstDiffSummary summary;
    const LanguageSpec* spec =
        (is_valid() && registry_ != nullptr) ? registry_->find_by_language(current_lang_) : nullptr;

    TreePtr old_tree = (spec != nullptr && !old_source.empty())
                           ? parse_tree(parser_, old_source)
                           : TreePtr(nullptr, &ts_tree_delete);
    TreePtr new_tree = (spec != nullptr && !new_source.empty())
                           ? parse_tree(parser_, new_source)
                           : TreePtr(nullptr, &ts_tree_delete);

    std::string clean_old = old_source;
    std::string clean_new = new_source;
    int32_t old_complexity = 0;
    int32_t new_complexity = 0;

    if (spec != nullptr && old_tree) {
        std::vector<ByteSpan> spans;
        collect_ignored_spans(ts_tree_root_node(old_tree.get()), *spec, spans);
        clean_old = remove_spans_cleanly(old_source, std::move(spans));

        int32_t branches = 0;
        bool has_code = false;
        walk_complexity(ts_tree_root_node(old_tree.get()), old_source, *spec, branches, has_code);
        old_complexity = has_code ? (1 + branches) : 0;
    }

    if (spec != nullptr && new_tree) {
        std::vector<ByteSpan> spans;
        collect_ignored_spans(ts_tree_root_node(new_tree.get()), *spec, spans);
        clean_new = remove_spans_cleanly(new_source, std::move(spans));

        int32_t branches = 0;
        bool has_code = false;
        walk_complexity(ts_tree_root_node(new_tree.get()), new_source, *spec, branches, has_code);
        new_complexity = has_code ? (1 + branches) : 0;
    }

    summary.loc_delta = count_non_empty_lines(clean_new) - count_non_empty_lines(clean_old);
    summary.sanitized_diff = compute_unified_line_diff(clean_old, clean_new);
    summary.complexity_delta = new_complexity - old_complexity;

    if (!is_valid() || spec == nullptr) {
        return summary;
    }

    SymbolMaps old_symbols;
    SymbolMaps new_symbols;
    if (old_tree) {
        std::vector<std::string> scope;
        collect_symbols(ts_tree_root_node(old_tree.get()), old_source, *spec, scope, old_symbols);
    }
    if (new_tree) {
        std::vector<std::string> scope;
        collect_symbols(ts_tree_root_node(new_tree.get()), new_source, *spec, scope, new_symbols);
    }

    summary.modified_functions = diff_symbol_maps(old_symbols.functions, new_symbols.functions);
    summary.modified_classes = diff_symbol_maps(old_symbols.classes, new_symbols.classes);

    if (new_tree && !banned_symbols.empty()) {
        std::unordered_map<std::string, std::string> py_aliases;
        std::set<std::string> refs;
        collect_symbol_references(
            ts_tree_root_node(new_tree.get()), new_source, *spec, py_aliases, refs);

        std::set<std::string> violations;
        for (const auto& banned : banned_symbols) {
            if (refs.count(banned) > 0) {
                violations.insert(banned);
            }
        }
        summary.banned_violations.assign(violations.begin(), violations.end());
    }

    return summary;
}

}  // namespace codeforge
