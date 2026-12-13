cmake_minimum_required(VERSION 3.20)
project(cpp_ledger_engine CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

find_package(Threads REQUIRED)

add_library(ledger_core STATIC
    src/account.cpp
    src/shard.cpp
    src/journal.cpp
    src/router.cpp
    src/rebalancer.cpp
    src/snapshot.cpp
    src/engine.cpp
)
target_include_directories(ledger_core PUBLIC include)
target_link_libraries(ledger_core PUBLIC Threads::Threads)
target_compile_options(ledger_core PRIVATE -Wall -Wextra -O2)

add_executable(public_tests public_tests/test_basic_transfers.cpp)
target_include_directories(public_tests PRIVATE include public_tests)
target_link_libraries(public_tests PRIVATE ledger_core Threads::Threads)
target_compile_options(public_tests PRIVATE -Wall -Wextra -O2)

add_executable(hidden_tests hidden_tests/test_concurrency_invariants.cpp)
target_include_directories(hidden_tests PRIVATE include public_tests)
target_link_libraries(hidden_tests PRIVATE ledger_core Threads::Threads)
target_compile_options(hidden_tests PRIVATE -Wall -Wextra -O2)
