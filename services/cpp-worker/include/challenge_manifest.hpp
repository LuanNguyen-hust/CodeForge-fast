#pragma once

#include <cstdint>
#include <filesystem>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace codeforge {

struct ChallengeManifest {
    std::string slug;
    std::string title;
    std::string language;
    std::string difficulty;
    std::string test_runner{"auto"};
    std::vector<std::string> banned_paths;
    std::vector<std::string> banned_symbols;
    std::vector<std::vector<std::string>> build_commands;
    std::vector<std::string> public_command;
    std::vector<std::string> hidden_command;
    std::optional<uint64_t> timeout_ms;
    std::optional<uint64_t> max_memory_bytes;
    std::optional<uint64_t> max_pids;
    std::vector<std::pair<std::string, std::string>> env;

    // Parse a command string into an argv vector without invoking a shell.
    // Rejects unclosed quotes and unquoted shell metacharacters (;, |, &, `, $().
    [[nodiscard]] static std::optional<std::vector<std::string>> tokenize_command(
        std::string_view cmd,
        std::string& error_out
    );

    [[nodiscard]] static std::optional<ChallengeManifest> load_from_file(
        const std::filesystem::path& manifest_path,
        std::string& error_out
    );
};

}  // namespace codeforge
