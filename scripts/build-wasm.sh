#!/usr/bin/env bash
# Build the engine for the browser: cargo for wasm32, then wasm-bindgen for the JavaScript
# bindings. The output lands in app/static/wasm, which is gitignored and served as-is.
#
# The module is built with WebAssembly SIMD, which .cargo/config.toml turns on for this target.
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
profile="${1:-release}"
out="$root/app/static/wasm"

case "$profile" in
  release) cargo_flags=(--release) ;;
  debug) cargo_flags=() ;;
  *) echo "usage: $0 [release|debug]" >&2; exit 2 ;;
esac

export CARGO_TARGET_DIR="${CARGO_TARGET_DIR:-$root/target}"
export CARGO_BUILD_JOBS="${CARGO_BUILD_JOBS:-4}"

echo "building pegbar-wasm ($profile) for wasm32-unknown-unknown"
cargo build -p pegbar-wasm --target wasm32-unknown-unknown "${cargo_flags[@]}"

module="$CARGO_TARGET_DIR/wasm32-unknown-unknown/$profile/pegbar_wasm.wasm"
mkdir -p "$out"
echo "generating bindings into $out"
wasm-bindgen --target web --out-dir "$out" "$module"

ls -la "$out"
