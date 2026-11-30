#!/usr/bin/env bash
# Paperboy needs a real HTTP origin: OpenCV's wasm and the camera both refuse file://.
set -euo pipefail
PORT="${1:-8080}"
cd "$(dirname "$0")"
echo "Paperboy → http://localhost:${PORT}   (Ctrl-C to stop)"
exec python3 -m http.server "$PORT" --bind 127.0.0.1
