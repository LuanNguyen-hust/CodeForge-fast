cmake_minimum_required(VERSION 3.20)
project(cpp_ring_buffer_wrap CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

add_library(telemetry_core STATIC
    src/ring_buffer.cpp
    src/collector.cpp
)
target_include_directories(telemetry_core PUBLIC include)
target_compile_options(telemetry_core PRIVATE -Wall -Wextra -O2)

add_executable(public_tests public_tests/test_ring_buffer_basic.cpp)
target_include_directories(public_tests PRIVATE include public_tests)
target_link_libraries(public_tests PRIVATE telemetry_core)
target_compile_options(public_tests PRIVATE -Wall -Wextra -O2)

add_executable(hidden_tests hidden_tests/test_wraparound_invariants.cpp)
target_include_directories(hidden_tests PRIVATE include public_tests)
target_link_libraries(hidden_tests PRIVATE telemetry_core)
target_compile_options(hidden_tests PRIVATE -Wall -Wextra -O2)
