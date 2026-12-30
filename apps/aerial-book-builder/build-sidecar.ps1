param([string]$PythonPath = $env:PCMRP_BUILD_PYTHON)

$ErrorActionPreference = 'Stop'

$appRoot = $PSScriptRoot
$repoRoot = Split-Path -Parent (Split-Path -Parent $appRoot)
$pythonRoot = Join-Path $repoRoot 'python'
if (-not $PythonPath) {
  $PythonPath = Join-Path $pythonRoot '.venv\Scripts\python.exe'
}
$specPath = Join-Path $pythonRoot 'sidecar.spec'
$distSidecar = Join-Path $pythonRoot 'dist\sidecar.exe'
$resourceSidecar = Join-Path $appRoot 'src-tauri\resources\sidecar.exe'

if (-not (Test-Path -LiteralPath $specPath)) {
  throw "PyInstaller spec not found: $specPath"
}

if (-not (Test-Path -LiteralPath $PythonPath)) {
  throw "Python build environment not found: $PythonPath. Pass -PythonPath or set PCMRP_BUILD_PYTHON."
}
$PythonPath = (Resolve-Path -LiteralPath $PythonPath).Path
& $PythonPath -c 'import sys; sys.exit(0 if sys.version_info[:2] == (3, 13) else 1)'
if ($LASTEXITCODE -ne 0) {
  throw 'The Windows sidecar requires Python 3.13 for the pythonnet printing bridge.'
}

Write-Host ''
Write-Host 'Building Python sidecar...' -ForegroundColor Cyan
Push-Location $pythonRoot
try {
  & $PythonPath -m PyInstaller $specPath
  if ($LASTEXITCODE -ne 0) {
    throw "PyInstaller failed with exit code $LASTEXITCODE"
  }
} finally {
  Pop-Location
}

if (-not (Test-Path -LiteralPath $distSidecar)) {
  throw "PyInstaller did not produce sidecar.exe at $distSidecar"
}

Copy-Item -LiteralPath $distSidecar -Destination $resourceSidecar -Force
Write-Host "Copied sidecar.exe to $resourceSidecar" -ForegroundColor Green
