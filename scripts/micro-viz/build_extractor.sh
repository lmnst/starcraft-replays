#!/usr/bin/env bash
# Build native OpenBW trajectory extractor (pluto_extractor & rep_probe) on Linux/macOS.
#
# Usage:
#   bash scripts/micro-viz/build_extractor.sh [/path/to/openbw_headers]
#
# If no OpenBW header directory is given, downloads the pinned openbw/openbw commit
# into scripts/micro-viz/extractor/build/openbw-src (ignored by git).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
EXT_DIR="${SCRIPT_DIR}/extractor"
BUILD_DIR="${EXT_DIR}/build"
OPENBW_COMMIT="4b046d5f65302b10cb0a745f0fecd37ec85b20a8"

mkdir -p "${BUILD_DIR}"

if [[ $# -ge 1 && -n "$1" ]]; then
  OPENBW_DIR="$1"
else
  OPENBW_DIR="${BUILD_DIR}/openbw-src"
  if [[ ! -f "${OPENBW_DIR}/replay.h" ]]; then
    echo "Cloning openbw/openbw (${OPENBW_COMMIT}) into ${OPENBW_DIR}..."
    rm -rf "${OPENBW_DIR}"
    git clone --filter=blob:none --no-checkout https://github.com/openbw/openbw.git "${OPENBW_DIR}"
    git -C "${OPENBW_DIR}" checkout "${OPENBW_COMMIT}"
  fi
fi

if [[ ! -f "${OPENBW_DIR}/replay.h" ]]; then
  echo "ERROR: replay.h not found in ${OPENBW_DIR}" >&2
  exit 1
fi

CXX="${CXX:-g++}"
for name in rep_probe pluto_extractor; do
  echo "Building ${name} with ${CXX}..."
  "${CXX}" -O2 -std=c++17 -pipe -DNOMINMAX -I"${OPENBW_DIR}" "${EXT_DIR}/${name}.cpp" -o "${BUILD_DIR}/${name}"
done

echo "Done:"
ls -lh "${BUILD_DIR}/rep_probe" "${BUILD_DIR}/pluto_extractor"
