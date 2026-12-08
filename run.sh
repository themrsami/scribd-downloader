#!/usr/bin/env bash
set -euo pipefail

cd "$(dirname "$0")"

echo "==> One-click: install + run (Scribd Downloader webapp)"
echo

if [[ -x "./install.sh" ]]; then
  ./install.sh
else
  bash ./install.sh
fi

echo
echo "==> Starting webapp..."
exec ./start.sh