cmake_minimum_required(VERSION 3.24)
project(codeforge_worker CXX C)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

include(FetchContent)

FetchContent_Declare(
    json
    URL https://github.com/nlohmann/json/releases/download/v3.11.3/json.tar.xz
)
FetchContent_MakeAvailable(json)

include_directories(include)

add_executable(worker_daemon
    src/main.cpp
)

target_link_libraries(worker_daemon PRIVATE nlohmann_json::nlohmann_json)
