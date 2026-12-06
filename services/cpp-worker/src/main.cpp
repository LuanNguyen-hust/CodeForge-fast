#include <csignal>
#include <cctype>
#include <iostream>
#include <nlohmann/json.hpp>
#include <string>

#include "execution_engine.hpp"
#include "execution_protocol.hpp"
#include "worker_config.hpp"

namespace {

bool is_blank(const std::string& line) {
    for (unsigned char ch : line) {
        if (!std::isspace(ch)) {
            return false;
        }
    }
    return true;
}

}  // namespace

int main(int argc, char* argv[]) {
    std::signal(SIGPIPE, SIG_IGN);

    const codeforge::WorkerConfig config = codeforge::WorkerConfig::from_env_and_args(argc, argv);
    codeforge::ExecutionEngine engine(config);

    nlohmann::json ready = {{"worker", config.worker_name}, {"ready", true}};
    std::cout << ready.dump() << std::endl;

    std::string line;
    while (std::getline(std::cin, line)) {
        if (is_blank(line)) {
            continue;
        }

        nlohmann::json payload = nlohmann::json::parse(line, nullptr, false);
        if (payload.is_discarded()) {
            codeforge::ExecutionResponse err_resp;
            err_resp.status = codeforge::ExecutionStatus::SERVER_FAILURE;
            err_resp.exit_code = -1;
            err_resp.stderr_data = "Malformed JSON request";
            std::cout << codeforge::serialize_execution_response(err_resp).dump() << std::endl;
            continue;
        }

        codeforge::ExecutionRequest req;
        std::string parse_err;
        if (!codeforge::parse_execution_request(payload, req, parse_err)) {
            codeforge::ExecutionResponse err_resp;
            err_resp.status = codeforge::ExecutionStatus::SERVER_FAILURE;
            err_resp.exit_code = -1;
            err_resp.stderr_data = "Invalid execution request: " + parse_err;
            std::cout << codeforge::serialize_execution_response(err_resp).dump() << std::endl;
            continue;
        }

        codeforge::ExecutionResponse resp = engine.execute(req);
        std::cout << codeforge::serialize_execution_response(resp).dump() << std::endl;
    }

    return 0;
}
