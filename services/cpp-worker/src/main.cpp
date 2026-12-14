#include <sys/wait.h>

#include <atomic>
#include <cctype>
#include <csignal>
#include <exception>
#include <iostream>
#include <nlohmann/json.hpp>
#include <string>

#include "execution_engine.hpp"
#include "execution_protocol.hpp"
#include "worker_config.hpp"

namespace {

constexpr size_t kMaxRequestLineBytes = 2 * 1024 * 1024;
std::atomic<bool> g_stop_requested{false};

void handle_termination_signal(int /*sig*/) {
    g_stop_requested.store(true, std::memory_order_relaxed);
}

bool is_blank(const std::string& line) {
    for (unsigned char ch : line) {
        if (!std::isspace(ch)) {
            return false;
        }
    }
    return true;
}

void reap_zombies() {
    while (waitpid(-1, nullptr, WNOHANG) > 0) {
    }
}

std::string dump_json_safe(const nlohmann::json& j) {
    return j.dump(-1, ' ', false, nlohmann::json::error_handler_t::replace);
}

bool read_bounded_line(std::istream& in,
                       std::string& out_line,
                       size_t max_bytes,
                       bool& exceeded_out) {
    out_line.clear();
    exceeded_out = false;
    char ch = 0;
    bool got_any = false;
    while (in.get(ch)) {
        got_any = true;
        if (ch == '\n') {
            break;
        }
        if (out_line.size() < max_bytes) {
            out_line.push_back(ch);
        } else {
            exceeded_out = true;
        }
    }
    return got_any;
}

}  // namespace

int main(int argc, char* argv[]) {
    std::signal(SIGPIPE, SIG_IGN);
    std::signal(SIGTERM, handle_termination_signal);
    std::signal(SIGINT, handle_termination_signal);

    const codeforge::WorkerConfig config = codeforge::WorkerConfig::from_env_and_args(argc, argv);
    codeforge::ExecutionEngine engine(config);

    nlohmann::json ready = {{"worker", config.worker_name}, {"ready", true}};
    std::cout << dump_json_safe(ready) << std::endl;

    std::string line;
    bool line_exceeded = false;
    while (!g_stop_requested.load(std::memory_order_relaxed) &&
           read_bounded_line(std::cin, line, kMaxRequestLineBytes, line_exceeded)) {
        reap_zombies();

        if (line_exceeded) {
            codeforge::ExecutionResponse err_resp;
            err_resp.status = codeforge::ExecutionStatus::SERVER_FAILURE;
            err_resp.exit_code = -1;
            err_resp.stderr_data = "Request payload exceeded maximum allowed line size";
            std::cout << dump_json_safe(codeforge::serialize_execution_response(err_resp))
                      << std::endl;
            continue;
        }

        if (is_blank(line)) {
            continue;
        }

        try {
            nlohmann::json payload = nlohmann::json::parse(line, nullptr, false);
            if (payload.is_discarded()) {
                codeforge::ExecutionResponse err_resp;
                err_resp.status = codeforge::ExecutionStatus::SERVER_FAILURE;
                err_resp.exit_code = -1;
                err_resp.stderr_data = "Malformed JSON request";
                std::cout << dump_json_safe(codeforge::serialize_execution_response(err_resp))
                          << std::endl;
                continue;
            }

            codeforge::ExecutionRequest req;
            std::string parse_err;
            if (!codeforge::parse_execution_request(payload, req, parse_err)) {
                codeforge::ExecutionResponse err_resp;
                err_resp.status = codeforge::ExecutionStatus::SERVER_FAILURE;
                err_resp.exit_code = -1;
                err_resp.stderr_data = "Invalid execution request: " + parse_err;
                std::cout << dump_json_safe(codeforge::serialize_execution_response(err_resp))
                          << std::endl;
                continue;
            }

            codeforge::ExecutionResponse resp = engine.execute(req);
            std::cout << dump_json_safe(codeforge::serialize_execution_response(resp)) << std::endl;
        } catch (const std::exception& ex) {
            codeforge::ExecutionResponse err_resp;
            err_resp.status = codeforge::ExecutionStatus::SERVER_FAILURE;
            err_resp.exit_code = -1;
            err_resp.stderr_data = std::string("Worker internal exception: ") + ex.what();
            std::cout << dump_json_safe(codeforge::serialize_execution_response(err_resp))
                      << std::endl;
        }

        reap_zombies();
    }

    reap_zombies();
    return 0;
}
