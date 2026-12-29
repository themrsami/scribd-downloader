# Scribd Downloader desktop (experimental)
Run from repository root with Python 3.10+ and Chrome installed:
```sh
python -m venv .venv
.venv/bin/pip install -r requirements.txt -r desktop/requirements.txt
.venv/bin/python desktop/app.py
```
Enter one authorized Scribd URL per line, choose format and folder, and start.
To package on x86_64 Linux, install appimagetool and run bash build-appimage.sh.
Chrome is an external dependency. The progress indicator is indeterminate; cancel stops the CLI process but browser children may need cleanup. The GUI and packaging are not yet end-to-end tested. Upstream README declares MIT but no LICENSE file was found; confirm redistribution rights before distributing binaries.
