cmake_minimum_required(VERSION 3.20)
project(cpp_bounded_task_scheduler CXX)

set(CMAKE_CXX_STANDARD 20)
set(CMAKE_CXX_STANDARD_REQUIRED ON)
set(CMAKE_CXX_EXTENSIONS OFF)

find_package(Threads REQUIRED)

add_library(sched_core STATIC
    src/queue.cpp
    src/scheduler.cpp
)
target_include_directories(sched_core PUBLIC include)
target_link_libraries(sched_core PUBLIC Threads::Threads)
target_compile_options(sched_core PRIVATE -Wall -Wextra -O2)

add_executable(public_tests public_tests/test_scheduler_basic.cpp)
target_include_directories(public_tests PRIVATE include public_tests)
target_link_libraries(public_tests PRIVATE sched_core Threads::Threads)
target_compile_options(public_tests PRIVATE -Wall -Wextra -O2)

add_executable(hidden_tests hidden_tests/test_scheduler_concurrency_invariants.cpp)
target_include_directories(hidden_tests PRIVATE include public_tests)
target_link_libraries(hidden_tests PRIVATE sched_core Threads::Threads)
target_compile_options(hidden_tests PRIVATE -Wall -Wextra -O2)
