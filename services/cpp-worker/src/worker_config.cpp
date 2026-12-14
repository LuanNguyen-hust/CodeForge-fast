#include "worker_config.hpp"

#include <algorithm>
#include <cctype>
#include <cstdlib>
#include <sstream>
#include <string_view>

namespace codeforge {
namespace {

std::string trim_sv(std::string_view sv) {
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

std::optional<uint64_t> parse_u64(const std::string& raw) {
    std::string trimmed = trim_sv(raw);
    if (trimmed.empty() || trimmed[0] == '-') {
        return std::nullopt;
    }
    try {
        size_t idx = 0;
        uint64_t val = std::stoull(trimmed, &idx, 10);
        if (idx != trimmed.size()) {
            return std::nullopt;
        }
        return val;
    } catch (...) {
        return std::nullopt;
    }
}

std::optional<bool> parse_bool(const std::string& raw) {
    std::string v = trim_sv(raw);
    std::transform(v.begin(), v.end(), v.begin(), [](unsigned char c) {
        return static_cast<char>(std::tolower(c));
    });
    if (v == "1" || v == "true" || v == "yes") {
        return true;
    }
    if (v == "0" || v == "false" || v == "no") {
        return false;
    }
    return std::nullopt;
}

std::vector<std::string> split_csv(const std::string& raw) {
    std::vector<std::string> out;
    std::istringstream iss(raw);
    std::string item;
    while (std::getline(iss, item, ',')) {
        std::string trimmed = trim_sv(item);
        if (!trimmed.empty()) {
            out.push_back(std::move(trimmed));
        }
    }
    return out;
}

}  // namespace

std::optional<std::string> WorkerConfig::default_env_getter(const char* name) {
    if (name == nullptr) {
        return std::nullopt;
    }
    const char* val = std::getenv(name);
    if (val == nullptr) {
        return std::nullopt;
    }
    return std::string(val);
}

WorkerConfig WorkerConfig::from_env_and_args(int argc,
                                               const char* const* argv,
                                               const EnvGetter& env_getter) {
    WorkerConfig cfg;
    const EnvGetter& get_env = env_getter ? env_getter : EnvGetter(default_env_getter);

    if (auto v = get_env("CODEFORGE_WORKSPACES_ROOT"); v && !trim_sv(*v).empty()) {
        cfg.workspaces_root = trim_sv(*v);
    }
    if (auto v = get_env("CODEFORGE_CGROUP_ROOT"); v && !trim_sv(*v).empty()) {
        cfg.cgroup_root = trim_sv(*v);
    }
    if (auto v = get_env("CODEFORGE_WORKER_NAME"); v && !trim_sv(*v).empty()) {
        cfg.worker_name = trim_sv(*v);
    }
    if (auto v = get_env("CODEFORGE_MAX_MEMORY_BYTES")) {
        if (auto n = parse_u64(*v); n && *n > 0) {
            cfg.default_limits.max_memory_bytes = *n;
        }
    }
    if (auto v = get_env("CODEFORGE_CPU_QUOTA_US")) {
        if (auto n = parse_u64(*v); n && *n > 0) {
            cfg.default_limits.cpu_max_quota_us = *n;
        }
    }
    if (auto v = get_env("CODEFORGE_CPU_PERIOD_US")) {
        if (auto n = parse_u64(*v); n && *n > 0) {
            cfg.default_limits.cpu_period_us = *n;
        }
    }
    if (auto v = get_env("CODEFORGE_MAX_PIDS")) {
        if (auto n = parse_u64(*v); n && *n > 0) {
            cfg.default_limits.max_pids = *n;
        }
    }
    if (auto v = get_env("CODEFORGE_TIMEOUT_MS")) {
        if (auto n = parse_u64(*v); n && *n > 0) {
            cfg.default_limits.timeout_ms = std::chrono::milliseconds(*n);
        }
    }
    if (auto v = get_env("CODEFORGE_MAX_OUTPUT_BYTES")) {
        if (auto n = parse_u64(*v); n && *n > 0) {
            cfg.default_limits.max_output_bytes = static_cast<size_t>(*n);
        }
    }
    if (auto v = get_env("CODEFORGE_REQUIRE_CGROUP")) {
        if (auto b = parse_bool(*v)) {
            cfg.default_limits.require_cgroup = *b;
        }
    }
    if (auto v = get_env("CODEFORGE_MASK_HIDDEN_OUTPUT")) {
        if (auto b = parse_bool(*v)) {
            cfg.mask_hidden_output = *b;
        }
    }
    if (auto v = get_env("CODEFORGE_BANNED_PATHS")) {
        auto list = split_csv(*v);
        if (!list.empty()) {
            std::vector<std::string> merged;
            auto add_unique = [&](const std::string& item) {
                if (std::find(merged.begin(), merged.end(), item) == merged.end()) {
                    merged.push_back(item);
                }
            };
            // Never allow CODEFORGE_BANNED_PATHS to unban baseline sandbox paths.
            for (const auto& base : cfg.global_banned_paths) {
                add_unique(base);
            }
            for (const auto& custom : list) {
                add_unique(custom);
            }
            cfg.global_banned_paths = std::move(merged);
        }
    }
    if (auto v = get_env("CODEFORGE_BANNED_SYMBOLS")) {
        cfg.global_banned_symbols = split_csv(*v);
    }

    if (argv != nullptr) {
        for (int i = 1; i < argc; ++i) {
            if (argv[i] == nullptr) {
                continue;
            }
            std::string_view arg(argv[i]);
            if (arg == "--workspaces-root" && i + 1 < argc && argv[i + 1] != nullptr) {
                cfg.workspaces_root = argv[++i];
            } else if (arg == "--cgroup-root" && i + 1 < argc && argv[i + 1] != nullptr) {
                cfg.cgroup_root = argv[++i];
            } else if (arg == "--worker-name" && i + 1 < argc && argv[i + 1] != nullptr) {
                cfg.worker_name = argv[++i];
            } else if (arg == "--timeout-ms" && i + 1 < argc && argv[i + 1] != nullptr) {
                if (auto n = parse_u64(argv[++i]); n && *n > 0) {
                    cfg.default_limits.timeout_ms = std::chrono::milliseconds(*n);
                }
            } else if (arg == "--require-cgroup") {
                cfg.default_limits.require_cgroup = true;
            } else if (arg == "--mask-hidden-output") {
                cfg.mask_hidden_output = true;
            }
        }
    }

    // Operator-configured default_limits raise the ceiling so env vars aren't silently crushed.
    cfg.max_allowed_limits.max_memory_bytes =
        std::max(cfg.max_allowed_limits.max_memory_bytes, cfg.default_limits.max_memory_bytes);
    cfg.max_allowed_limits.cpu_max_quota_us =
        std::max(cfg.max_allowed_limits.cpu_max_quota_us, cfg.default_limits.cpu_max_quota_us);
    cfg.max_allowed_limits.cpu_period_us =
        std::max(cfg.max_allowed_limits.cpu_period_us, cfg.default_limits.cpu_period_us);
    cfg.max_allowed_limits.max_pids =
        std::max(cfg.max_allowed_limits.max_pids, cfg.default_limits.max_pids);
    cfg.max_allowed_limits.timeout_ms =
        std::max(cfg.max_allowed_limits.timeout_ms, cfg.default_limits.timeout_ms);
    cfg.max_allowed_limits.max_output_bytes =
        std::max(cfg.max_allowed_limits.max_output_bytes, cfg.default_limits.max_output_bytes);

    return cfg;
}

ResourceLimits WorkerConfig::clamp_limits(const ResourceLimits& requested) const noexcept {
    ResourceLimits out = requested;
    out.max_memory_bytes = std::min(out.max_memory_bytes, max_allowed_limits.max_memory_bytes);
    out.cpu_max_quota_us = std::min(out.cpu_max_quota_us, max_allowed_limits.cpu_max_quota_us);
    out.cpu_period_us = std::min(out.cpu_period_us, max_allowed_limits.cpu_period_us);
    out.max_pids = std::min(out.max_pids, max_allowed_limits.max_pids);
    out.timeout_ms = std::min(out.timeout_ms, max_allowed_limits.timeout_ms);
    out.max_output_bytes = std::min(out.max_output_bytes, max_allowed_limits.max_output_bytes);
    return out;
}

}  // namespace codeforge
