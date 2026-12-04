@echo off
setlocal EnableExtensions
cd /d "%~dp0"

echo ==========================================
echo   Scribd Downloader - Installer
echo ==========================================
echo.

where git >nul 2>nul
if %errorlevel%==0 (
  echo [1/3] Syncing repository ^(git pull --ff-only^)...
  git pull --ff-only
  if errorlevel 1 (
    echo [ERROR] Git sync failed. Resolve git issues and retry.
    pause
    exit /b 1
  )
) else (
  echo [1/3] Git not found - skipping repo sync.
)

echo.
where python >nul 2>nul
if errorlevel 1 (
  echo [ERROR] Python not found. Install Python 3.10+ from https://www.python.org/downloads/
  pause
  exit /b 1
)

echo [2/3] Installing Python requirements...
python -m pip install --upgrade pip
if errorlevel 1 (
  echo [ERROR] Failed to upgrade pip.
  pause
  exit /b 1
)

python -m pip install -r requirements.txt
if errorlevel 1 (
  echo [ERROR] Failed to install requirements.txt.
  pause
  exit /b 1
)

if exist requirements-web.txt (
  python -m pip install -r requirements-web.txt
  if errorlevel 1 (
    echo [ERROR] Failed to install requirements-web.txt.
    pause
    exit /b 1
  )
)

echo.
echo [3/3] Done.
echo You can now run start.bat
echo.
pause
