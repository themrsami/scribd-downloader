#!/usr/bin/env bash
set -euo pipefail
cd "$(dirname "$0")"
python -m venv .build-venv
source .build-venv/bin/activate
python -m pip install -r requirements.txt -r desktop/requirements.txt
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
    timeout 120s python desktop/test_fast_pdf.py
fi
python -m PyInstaller --noconfirm --clean --onedir --name scribd-gui desktop/app.py
# Selenium resolves browser classes via importlib at runtime. Bundle its
# dynamic modules and the Selenium Manager executable, not just static imports.
hook_dir="$(mktemp -d)"
trap 'rm -rf "$hook_dir"' EXIT
cat > "$hook_dir/selenium_smoke.py" <<'PY'
import sys

if sys.argv[1:] == ["--bundle-self-test"]:
    from selenium import webdriver
    from selenium.webdriver.chrome.webdriver import WebDriver
    from selenium.webdriver.common.selenium_manager import SeleniumManager

    assert webdriver.Chrome is WebDriver
    manager = SeleniumManager._get_binary()
    assert manager.is_file(), f"Selenium Manager missing: {manager}"
    options = webdriver.ChromeOptions()
    options.add_argument("--headless=new")
    options.add_argument("--no-sandbox")
    options.add_argument("--disable-dev-shm-usage")
    with webdriver.Chrome(options=options) as driver:
        driver.get("data:text/html,<title>Bundle smoke test</title>")
        assert driver.title == "Bundle smoke test"
    print("Packaged Chrome WebDriver and Selenium Manager smoke test passed.", flush=True)
    sys.exit(0)
PY
python -m PyInstaller --noconfirm --clean --onefile --name scribd-cli \
  --collect-all selenium --hidden-import selenium.webdriver.chrome.webdriver \
  --runtime-hook "$hook_dir/selenium_smoke.py" scribd-downloader.py
if [[ "${GITHUB_ACTIONS:-}" == true ]]; then
    timeout 120s dist/scribd-cli --bundle-self-test
fi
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
