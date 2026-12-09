cmake_minimum_required(VERSION 3.10)
project(PlutoDistillExtractor LANGUAGES CXX)

set(CMAKE_CXX_STANDARD 17)
set(CMAKE_CXX_STANDARD_REQUIRED ON)

set(OPENBW_DIR "${CMAKE_CURRENT_BINARY_DIR}/openbw-src" CACHE PATH "Path to OpenBW headers (containing replay.h)")

foreach(target rep_probe pluto_extractor)
    add_executable(${target} ${target}.cpp)
    target_include_directories(${target} PRIVATE "${OPENBW_DIR}")
    if(MSVC)
        target_compile_definitions(${target} PRIVATE NOMINMAX _CRT_SECURE_NO_WARNINGS)
        target_compile_options(${target} PRIVATE /bigobj /O2)
    else()
        target_compile_options(${target} PRIVATE -O3 -Wall)
    endif()
endforeach()
