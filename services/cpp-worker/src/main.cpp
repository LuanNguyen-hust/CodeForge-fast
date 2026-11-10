#include <iostream>
#include <nlohmann/json.hpp>
#include "workspace_transaction.hpp"

int main() {
    nlohmann::json status = {{"worker", "codeforge_cpp20"}, {"ready", true}};
    std::cout << status.dump() << std::endl;
    return 0;
}
