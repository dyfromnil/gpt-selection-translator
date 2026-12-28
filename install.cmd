@echo off
setlocal
chcp 65001 >nul
cd /d "%~dp0"
where py >nul 2>&1
if errorlevel 1 (set "PY=python") else (set "PY=py -3")
%PY% -I -B -X utf8 -c "import sys; sys.exit(0 if sys.version_info >= (3,9) else 1)"
if errorlevel 1 (
  echo Please install Python 3.9 or newer.
  exit /b 1
)
%PY% -I -B -X utf8 tools/install.py %*
if errorlevel 1 exit /b 1
if /i "%~1"=="--remove" exit /b 0
if /i "%~1"=="--path" exit /b 0
%PY% -I -B -X utf8 tools/doctor.py
if errorlevel 1 exit /b 1
echo Load the extension folder shown above at chrome://extensions/ or reload the extension.
