#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
python -m venv .build-venv
source .build-venv/bin/activate
python -m pip install -r requirements.txt -r desktop/requirements.txt
python -m PyInstaller --noconfirm --clean --onedir --name scribd-gui desktop/app.py
python -m PyInstaller --noconfirm --clean --onefile --name scribd-cli scribd-downloader.py
mkdir -p AppDir/usr/bin
cp -a dist/scribd-gui/. AppDir/usr/bin/
cp dist/scribd-cli AppDir/usr/bin/
cat > AppDir/AppRun <<'EOF'
#!/bin/sh
HERE="$(dirname "$(readlink -f "$0")")"
exec "$HERE/usr/bin/scribd-gui" "$@"
EOF
chmod +x AppDir/AppRun
cat > AppDir/scribd-downloader.desktop <<'EOF'
[Desktop Entry]
Type=Application
Name=Scribd Downloader
Exec=scribd-gui
Icon=scribd-downloader
Categories=Utility;
Terminal=false
EOF
cat > AppDir/scribd-downloader.svg <<'EOF'
<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128"><rect width="128" height="128" rx="24" fill="#176b65"/><path d="M64 24v52M42 55l22 22 22-22M32 89h64" stroke="white" stroke-width="9" fill="none" stroke-linecap="round" stroke-linejoin="round"/></svg>
EOF
ARCH=x86_64 appimagetool AppDir Scribd-Downloader-x86_64.AppImage
