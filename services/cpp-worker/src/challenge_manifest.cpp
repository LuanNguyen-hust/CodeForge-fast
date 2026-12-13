#include "challenge_manifest.hpp"

#include <cctype>
#include <fstream>
#include <nlohmann/json.hpp>

namespace codeforge {
namespace {

bool parse_command_field(const nlohmann::json& field,
                         std::vector<std::string>& out,
                         std::string& error_out) {
    if (field.is_string()) {
        auto parsed = ChallengeManifest::tokenize_command(field.get<std::string>(), error_out);
        if (!parsed.has_value()) {
            return false;
        }
        out = std::move(*parsed);
        return true;
    }
    if (field.is_array() && !field.empty()) {
        out.clear();
        for (const auto& item : field) {
            if (!item.is_string() || item.get<std::string>().empty()) {
                error_out = "command array elements must be non-empty strings";
                return false;
            }
            out.push_back(item.get<std::string>());
        }
        return true;
    }
    error_out = "command must be a non-empty string or string array";
    return false;
}

}  // namespace

std::optional<std::vector<std::string>> ChallengeManifest::tokenize_command(
    std::string_view cmd, std::string& error_out) {
    std::vector<std::string> tokens;
    std::string current;
    bool in_token = false;
    bool in_single_quote = false;
    bool in_double_quote = false;
    bool escaped = false;

    for (size_t i = 0; i < cmd.size(); ++i) {
        char ch = cmd[i];

        if (escaped) {
            current.push_back(ch);
            escaped = false;
            in_token = true;
            continue;
        }

        if (in_single_quote) {
            if (ch == '\'') {
                in_single_quote = false;
            } else {
                current.push_back(ch);
            }
            continue;
        }

        if (in_double_quote) {
            if (ch == '\\') {
                escaped = true;
            } else if (ch == '"') {
                in_double_quote = false;
            } else {
                current.push_back(ch);
            }
            continue;
        }

        // Unquoted context: reject shell metacharacters & command substitution.
        if (ch == ';' || ch == '|' || ch == '&' || ch == '`' || ch == '<' || ch == '>') {
            error_out = "shell metacharacter rejected in command";
            return std::nullopt;
        }
        if (ch == '$' && i + 1 < cmd.size() && cmd[i + 1] == '(') {
            error_out = "command substitution rejected in command";
            return std::nullopt;
        }

        if (std::isspace(static_cast<unsigned char>(ch))) {
            if (in_token) {
                tokens.push_back(std::move(current));
                current.clear();
                in_token = false;
            }
            continue;
        }

        if (ch == '\\') {
            escaped = true;
            in_token = true;
        } else if (ch == '\'') {
            in_single_quote = true;
            in_token = true;
        } else if (ch == '"') {
            in_double_quote = true;
            in_token = true;
        } else {
            current.push_back(ch);
            in_token = true;
        }
    }

    if (escaped || in_single_quote || in_double_quote) {
        error_out = "unclosed quote or trailing escape in command";
        return std::nullopt;
    }

    if (in_token) {
        tokens.push_back(std::move(current));
    }

    if (tokens.empty()) {
        error_out = "empty command";
        return std::nullopt;
    }

    return tokens;
}

std::optional<ChallengeManifest> ChallengeManifest::load_from_file(
    const std::filesystem::path& manifest_path, std::string& error_out) {
    std::ifstream ifs(manifest_path);
    if (!ifs.is_open()) {
        error_out = "unable to open manifest: " + manifest_path.string();
        return std::nullopt;
    }

    nlohmann::json j = nlohmann::json::parse(ifs, nullptr, false);
    if (j.is_discarded() || !j.is_object()) {
        error_out = "invalid JSON in manifest: " + manifest_path.string();
        return std::nullopt;
    }

    ChallengeManifest manifest;
    manifest.slug = j.value("slug", "");
    manifest.title = j.value("title", "");
    manifest.language = j.value("language", "");
    manifest.difficulty = j.value("difficulty", "");
    manifest.test_runner = j.value("test_runner", "auto");

    if (j.contains("banned_paths")) {
        if (!j["banned_paths"].is_array()) {
            error_out = "banned_paths must be an array";
            return std::nullopt;
        }
        for (const auto& p : j["banned_paths"]) {
            if (p.is_string()) {
                manifest.banned_paths.push_back(p.get<std::string>());
            }
        }
    }

    if (j.contains("banned_symbols")) {
        if (!j["banned_symbols"].is_array()) {
            error_out = "banned_symbols must be an array";
            return std::nullopt;
        }
        for (const auto& s : j["banned_symbols"]) {
            if (s.is_string()) {
                manifest.banned_symbols.push_back(s.get<std::string>());
            }
        }
    }

    if (j.contains("build_command") && j.contains("build_commands")) {
        error_out = "manifest cannot specify both build_command and build_commands";
        return std::nullopt;
    }

    if (j.contains("build_command")) {
        std::vector<std::string> cmd;
        if (!parse_command_field(j["build_command"], cmd, error_out)) {
            return std::nullopt;
        }
        manifest.build_commands.push_back(std::move(cmd));
    } else if (j.contains("build_commands")) {
        if (!j["build_commands"].is_array()) {
            error_out = "build_commands must be an array";
            return std::nullopt;
        }
        for (const auto& item : j["build_commands"]) {
            std::vector<std::string> cmd;
            if (!parse_command_field(item, cmd, error_out)) {
                return std::nullopt;
            }
            manifest.build_commands.push_back(std::move(cmd));
        }
    }

    if (!j.contains("test_commands") || !j["test_commands"].is_object()) {
        error_out = "missing test_commands object in manifest";
        return std::nullopt;
    }
    const auto& cmds = j["test_commands"];
    if (!cmds.contains("public")) {
        error_out = "missing test_commands.public in manifest";
        return std::nullopt;
    }
    if (!parse_command_field(cmds["public"], manifest.public_command, error_out)) {
        return std::nullopt;
    }
    if (cmds.contains("hidden")) {
        if (!parse_command_field(cmds["hidden"], manifest.hidden_command, error_out)) {
            return std::nullopt;
        }
    }

    if (j.contains("resource_limits") && j["resource_limits"].is_object()) {
        const auto& rl = j["resource_limits"];
        auto read_pos_u64 = [&](const char* key) -> std::optional<uint64_t> {
            if (!rl.contains(key)) {
                return std::nullopt;
            }
            const auto& v = rl[key];
            if ((v.is_number_unsigned() && v.get<uint64_t>() > 0) ||
                (v.is_number_integer() && v.get<int64_t>() > 0)) {
                return v.get<uint64_t>();
            }
            return std::nullopt;
        };
        manifest.timeout_ms = read_pos_u64("timeout_ms");
        manifest.max_memory_bytes = read_pos_u64("max_memory_bytes");
        manifest.max_pids = read_pos_u64("max_pids");
    }

    if (j.contains("env") && j["env"].is_object()) {
        for (const auto& [k, v] : j["env"].items()) {
            if (v.is_string()) {
                manifest.env.emplace_back(k, v.get<std::string>());
            }
        }
    }

    return manifest;
}

}  // namespace codeforge
