@echo off
setlocal

if "%TAURI_SIGNING_PRIVATE_KEY%"=="" (
  echo TAURI_SIGNING_PRIVATE_KEY is required to build signed updater artifacts.
  exit /b 1
)

if "%TAURI_SIGNING_PRIVATE_KEY_PASSWORD%"=="" (
  echo TAURI_SIGNING_PRIVATE_KEY_PASSWORD is required to build signed updater artifacts.
  exit /b 1
)

if "%PCMRP_UPDATER_PUBKEY%"=="" (
  echo PCMRP_UPDATER_PUBKEY is required so the app can verify downloaded updates.
  exit /b 1
)

if "%PCMRP_UPDATER_ENDPOINT%"=="" (
  echo PCMRP_UPDATER_ENDPOINT is not set. This build will require an update feed URL to be saved in Admin ^> Settings on each machine.
)

cd /d "%~dp0"

call "%~dp0prepare-build.bat"
if errorlevel 1 exit /b %errorlevel%

if "%TAURI_UPDATER_CONFIG_PATH%"=="" (
  set TAURI_UPDATER_CONFIG_PATH=src-tauri/tauri.updater.conf.json
)

call npx tauri build --config "%TAURI_UPDATER_CONFIG_PATH%" 2>&1
echo === Exit code: %ERRORLEVEL% ===
exit /b %ERRORLEVEL%
