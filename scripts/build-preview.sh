#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")/.."
out="${1:-target/debug}"
mkdir -p "$out"
pkg-config --atleast-version=2.54 wpe-webkit-2.0
options=$(pkg-config --cflags --libs wpe-webkit-2.0 wpe-platform-headless-2.0)
read -ra flags <<< "$options"
"${CC:-cc}" -O2 -Wall -Werror apps/desktop/native/preview.c "${flags[@]}" -o "$out/goofs-preview"
