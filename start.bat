@echo off
setlocal EnableExtensions
cd /d "%~dp0"

set "HOST=127.0.0.1"
set "PORT=6719"
set "URL=http://%HOST%:%PORT%/"
set "PYTHONUTF8=1"

where python >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Python was not found. Run installar.bat first.
  pause
  exit /b 1
)

if not exist "requirements-web.txt" (
  echo [ERROR] requirements-web.txt not found.
  pause
  exit /b 1
)

echo Starting Scribd Downloader webapp at %URL%
echo Close this window to stop the server.
echo.

start "" "%URL%"
python -m uvicorn webapp.app:app --host %HOST% --port %PORT%

if errorlevel 1 (
  echo.
  echo [ERROR] Server failed to start. If dependencies are missing, run installar.bat.
  pause
)
