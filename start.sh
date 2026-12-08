#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

HOST="${SCRIBD_WEB_HOST:-127.0.0.1}"
PORT="${SCRIBD_WEB_PORT:-6719}"
URL="http://${HOST}:${PORT}/"
export PYTHONUTF8=1

if command -v python3 >/dev/null 2>&1; then
  PY=python3
elif command -v python >/dev/null 2>&1; then
  PY=python
else
  echo "[ERROR] Python not found. Run ./install.sh first."
  exit 1
fi

if [[ ! -f "requirements-web.txt" ]]; then
  echo "[ERROR] requirements-web.txt not found."
  exit 1
fi

echo "Starting Scribd Downloader webapp at ${URL}"
echo "Press Ctrl+C to stop the server."
echo

# Try to open browser (best-effort)
if command -v xdg-open >/dev/null 2>&1; then
  (sleep 2 && xdg-open "${URL}" >/dev/null 2>&1 &) || true
elif command -v termux-open-url >/dev/null 2>&1; then
  (sleep 2 && termux-open-url "${URL}" >/dev/null 2>&1 &) || true
fi

exec "$PY" -m uvicorn webapp.app:app --host "${HOST}" --port "${PORT}"
