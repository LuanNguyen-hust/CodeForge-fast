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

FetchContent_Declare(
    googletest
    URL https://github.com/google/googletest/archive/refs/tags/v1.14.0.zip
)
FetchContent_MakeAvailable(googletest)

enable_testing()

add_executable(worker_daemon
    src/main.cpp
    src/workspace_transaction.cpp
    src/cgroup_supervisor.cpp
)
target_include_directories(worker_daemon PRIVATE include)

target_link_libraries(worker_daemon PRIVATE nlohmann_json::nlohmann_json)

add_executable(unit_tests
    tests/test_workspace_transaction.cpp
    tests/test_cgroup_supervisor.cpp
    src/workspace_transaction.cpp
    src/cgroup_supervisor.cpp
)

target_include_directories(unit_tests PRIVATE include)
target_link_libraries(unit_tests PRIVATE GTest::gtest_main nlohmann_json::nlohmann_json)

add_test(NAME WorkerUnitTests COMMAND unit_tests)