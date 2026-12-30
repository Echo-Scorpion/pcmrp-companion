@echo off
REM Called by the build entry points, which own SETLOCAL.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0build-sidecar.ps1"
if errorlevel 1 exit /b %errorlevel%

if not defined VCINSTALLDIR (
  set "PCMRP_VSWHERE=%ProgramFiles(x86)%\Microsoft Visual Studio\Installer\vswhere.exe"
  call :find_visual_studio
  if errorlevel 1 exit /b 1
)
set "PATH=%USERPROFILE%\.cargo\bin;%PATH%"
exit /b 0

:find_visual_studio
if not exist "%PCMRP_VSWHERE%" (
  echo Visual Studio Build Tools with the C++ toolchain are required.
  exit /b 1
)
set "PCMRP_VS_ROOT="
for /f "usebackq delims=" %%I in (`"%PCMRP_VSWHERE%" -latest -products * -requires Microsoft.VisualStudio.Component.VC.Tools.x86.x64 -property installationPath`) do set "PCMRP_VS_ROOT=%%I"
if not defined PCMRP_VS_ROOT (
  echo No installed Visual Studio C++ toolchain was found.
  exit /b 1
)
call "%PCMRP_VS_ROOT%\VC\Auxiliary\Build\vcvars64.bat"
exit /b %errorlevel%
