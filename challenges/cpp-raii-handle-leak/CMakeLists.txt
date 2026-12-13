cmake_minimum_required(VERSION 3.20)
project(cpp_raii_handle_leak CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_library(storage_core STATIC
    src/handle_pool.cpp
    src/encoder.cpp
    src/segment_writer.cpp
)
target_include_directories(storage_core PUBLIC include)
target_compile_options(storage_core PRIVATE -Wall -Wextra -O2)

add_executable(public_tests public_tests/test_segment_writer_basic.cpp)
target_include_directories(public_tests PRIVATE include public_tests)
target_link_libraries(public_tests PRIVATE storage_core)
target_compile_options(public_tests PRIVATE -Wall -Wextra -O2)

add_executable(hidden_tests hidden_tests/test_handle_lifecycle_invariants.cpp)
target_include_directories(hidden_tests PRIVATE include public_tests)
target_link_libraries(hidden_tests PRIVATE storage_core)
target_compile_options(hidden_tests PRIVATE -Wall -Wextra -O2)
