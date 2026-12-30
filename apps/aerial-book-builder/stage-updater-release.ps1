param(
  [ValidateSet('nsis', 'msi')]
  [string]$BundleKind = 'nsis',
  [string]$BundlePath,
  [string]$SignaturePath,
  [string]$Version,
  [Parameter(Mandatory = $true)]
  [string]$BaseUrl,
  [Parameter(Mandatory = $true)]
  [string]$PublishDir,
  [string]$NotesPath,
  [string]$Platform = 'windows-x86_64'
)

$ErrorActionPreference = 'Stop'

$bundleRoot = Join-Path $PSScriptRoot 'src-tauri\target\release\bundle'

if (-not $BundlePath) {
  $searchDir = Join-Path $bundleRoot $BundleKind
  if (-not (Test-Path -LiteralPath $searchDir)) {
    throw "Bundle directory not found: $searchDir"
  }

  $pattern = if ($BundleKind -eq 'msi') { '*.msi' } else { '*.exe' }
  $bundleFile = Get-ChildItem -LiteralPath $searchDir -Filter $pattern |
    Sort-Object LastWriteTime -Descending |
    Select-Object -First 1

  if (-not $bundleFile) {
    throw "No $BundleKind bundle found in $searchDir"
  }

  $BundlePath = $bundleFile.FullName
}

if (-not (Test-Path -LiteralPath $BundlePath)) {
  throw "Bundle file not found: $BundlePath"
}

if (-not $SignaturePath) {
  $SignaturePath = "$BundlePath.sig"
}

if (-not (Test-Path -LiteralPath $SignaturePath)) {
  throw "Signature file not found: $SignaturePath"
}

if (-not $Version) {
  $tauriConfigPath = Join-Path $PSScriptRoot 'src-tauri\tauri.conf.json'
  $tauriConfig = Get-Content -LiteralPath $tauriConfigPath -Raw | ConvertFrom-Json
  $Version = [string]$tauriConfig.version
}

$notes = ''
if ($NotesPath) {
  if (-not (Test-Path -LiteralPath $NotesPath)) {
    throw "Notes file not found: $NotesPath"
  }
  $notes = (Get-Content -LiteralPath $NotesPath -Raw).Trim()
}

$publishUrl = ($BaseUrl.TrimEnd('/') + '/' + [IO.Path]::GetFileName($BundlePath))
$signature = (Get-Content -LiteralPath $SignaturePath -Raw).Trim()

New-Item -ItemType Directory -Force -Path $PublishDir | Out-Null
Copy-Item -LiteralPath $BundlePath -Destination $PublishDir -Force
Copy-Item -LiteralPath $SignaturePath -Destination $PublishDir -Force

$manifest = @{
  version   = $Version
  notes     = $notes
  pub_date  = (Get-Date).ToUniversalTime().ToString('o')
  platforms = @{
    $Platform = @{
      signature = $signature
      url       = $publishUrl
    }
  }
}

$latestPath = Join-Path $PublishDir 'latest.json'
$manifestJson = $manifest | ConvertTo-Json -Depth 6
$utf8NoBom = New-Object System.Text.UTF8Encoding($false)
[System.IO.File]::WriteAllText($latestPath, $manifestJson, $utf8NoBom)

Write-Host ''
Write-Host "Staged updater release in $PublishDir" -ForegroundColor Green
Write-Host "Manifest: $latestPath"
Write-Host "Bundle URL: $publishUrl"
