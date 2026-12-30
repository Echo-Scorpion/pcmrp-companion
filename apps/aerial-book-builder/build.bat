@echo off
setlocal

cd /d "%~dp0"

call "%~dp0prepare-build.bat"
if errorlevel 1 exit /b %errorlevel%
call npx tauri build 2>&1
echo === Exit code: %ERRORLEVEL% ===
exit /b %ERRORLEVEL%
