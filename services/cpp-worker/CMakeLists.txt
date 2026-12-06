cmake_minimum_required(VERSION 3.24)
project(codeforge_worker CXX C)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_EXPORT_COMPILE_COMMANDS ON)

if(POLICY CMP0169)
    cmake_policy(SET CMP0169 OLD)
endif()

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

# Tree-sitter Core C Library
FetchContent_Declare(
    treesitter
    URL https://github.com/tree-sitter/tree-sitter/archive/refs/tags/v0.22.6.tar.gz
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_GetProperties(treesitter)
if(NOT treesitter_POPULATED)
    FetchContent_Populate(treesitter)
    add_library(tree-sitter STATIC
        ${treesitter_SOURCE_DIR}/lib/src/lib.c
    )
    target_include_directories(tree-sitter PUBLIC
        ${treesitter_SOURCE_DIR}/lib/include
        ${treesitter_SOURCE_DIR}/lib/src
    )
endif()

# Tree-sitter Python Grammar
FetchContent_Declare(
    treesitter_python
    URL https://github.com/tree-sitter/tree-sitter-python/archive/refs/tags/v0.21.0.tar.gz
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_GetProperties(treesitter_python)
if(NOT treesitter_python_POPULATED)
    FetchContent_Populate(treesitter_python)
    add_library(tree-sitter-python STATIC
        ${treesitter_python_SOURCE_DIR}/src/parser.c
        ${treesitter_python_SOURCE_DIR}/src/scanner.c
    )
    target_include_directories(tree-sitter-python PUBLIC
        ${treesitter_python_SOURCE_DIR}/src
        ${treesitter_SOURCE_DIR}/lib/include
    )
    target_link_libraries(tree-sitter-python PUBLIC tree-sitter)
endif()

# Tree-sitter C++ Grammar
FetchContent_Declare(
    treesitter_cpp
    URL https://github.com/tree-sitter/tree-sitter-cpp/archive/refs/tags/v0.22.0.tar.gz
    DOWNLOAD_EXTRACT_TIMESTAMP TRUE
)
FetchContent_GetProperties(treesitter_cpp)
if(NOT treesitter_cpp_POPULATED)
    FetchContent_Populate(treesitter_cpp)
    add_library(tree-sitter-cpp STATIC
        ${treesitter_cpp_SOURCE_DIR}/src/parser.c
        ${treesitter_cpp_SOURCE_DIR}/src/scanner.c
    )
    target_include_directories(tree-sitter-cpp PUBLIC
        ${treesitter_cpp_SOURCE_DIR}/src
        ${treesitter_SOURCE_DIR}/lib/include
    )
    target_link_libraries(tree-sitter-cpp PUBLIC tree-sitter)
endif()

enable_testing()

add_library(worker_core STATIC
    src/patch_parser.cpp
    src/language_spec.cpp
    src/workspace_transaction.cpp
    src/cgroup_supervisor.cpp
    src/ast_differ.cpp
    src/worker_config.cpp
    src/challenge_manifest.cpp
    src/test_output_parser.cpp
    src/execution_protocol.cpp
    src/execution_engine.cpp
)
target_include_directories(worker_core PUBLIC include)
target_link_libraries(worker_core PUBLIC
    nlohmann_json::nlohmann_json
    tree-sitter
    tree-sitter-python
    tree-sitter-cpp
)

add_executable(worker_daemon
    src/main.cpp
)
target_link_libraries(worker_daemon PRIVATE worker_core)

add_executable(unit_tests
    tests/test_patch_parser.cpp
    tests/test_workspace_transaction.cpp
    tests/test_cgroup_supervisor.cpp
    tests/test_ast_differ.cpp
    tests/test_manifest_and_parsers.cpp
    tests/test_execution_protocol.cpp
    tests/test_execution_engine.cpp
)
target_compile_definitions(unit_tests PRIVATE
    WORKER_DAEMON_PATH="$<TARGET_FILE:worker_daemon>"
)
target_link_libraries(unit_tests PRIVATE
    GTest::gtest_main
    worker_core
)

add_test(NAME WorkerUnitTests COMMAND unit_tests)
