cmake_minimum_required(VERSION 3.20)
project(cpp_wal_recovery CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_library(wal_core STATIC
    src/checksum.cpp
    src/record.cpp
    src/log_file.cpp
    src/kv_store.cpp
)
target_include_directories(wal_core PUBLIC include)
target_compile_options(wal_core PRIVATE -Wall -Wextra -O2)

add_executable(public_tests public_tests/test_wal_basic.cpp)
target_include_directories(public_tests PRIVATE include public_tests)
target_link_libraries(public_tests PRIVATE wal_core)
target_compile_options(public_tests PRIVATE -Wall -Wextra -O2)

add_executable(hidden_tests hidden_tests/test_wal_recovery_invariants.cpp)
target_include_directories(hidden_tests PRIVATE include public_tests)
target_link_libraries(hidden_tests PRIVATE wal_core)
target_compile_options(hidden_tests PRIVATE -Wall -Wextra -O2)
