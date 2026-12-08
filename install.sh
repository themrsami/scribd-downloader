#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "=========================================="
echo "  Scribd Downloader - Installer (Linux/Termux)"
echo "=========================================="
echo

if command -v git >/dev/null 2>&1; then
  echo "[1/3] Syncing repository (git pull --ff-only)..."
  git pull --ff-only || echo "[WARN] git pull failed or not a repo checkout; continuing."
else
  echo "[1/3] Git not found - skipping repo sync."
fi

echo
if command -v python3 >/dev/null 2>&1; then
  PY=python3
elif command -v python >/dev/null 2>&1; then
  PY=python
else
  echo "[ERROR] Python not found. Install Python 3.10+ first."
  exit 1
fi

echo "[2/3] Installing Python requirements (using: $PY)..."
"$PY" -m pip install --upgrade pip || true
"$PY" -m pip install -r requirements.txt
if [[ -f requirements-web.txt ]]; then
  "$PY" -m pip install -r requirements-web.txt
fi

echo
echo "[3/3] Done."
echo "You can now run: ./start.sh"
echo
