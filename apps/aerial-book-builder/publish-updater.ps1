param(
  [ValidateSet('nsis', 'msi')]
  [string]$BundleKind = 'nsis',
  [string]$SigningKeyPath = "$HOME\.tauri\pcmrp-updater.key",
  [string]$PublicKeyPath = "$HOME\.tauri\pcmrp-updater.pub",
  [string]$SigningKeyPassword,
  [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$UpdaterEndpoint,
  [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$BaseUrl,
  [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$PublishPath,
  [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$CertificatePath,
  [string]$NotesPath,
  [switch]$SkipBuild
)

$ErrorActionPreference = 'Stop'

$tauriConfigPath = Join-Path $PSScriptRoot 'src-tauri\tauri.conf.json'
$tauriConfig = Get-Content -LiteralPath $tauriConfigPath -Raw | ConvertFrom-Json
$version = [string]$tauriConfig.version
$stageRoot = 'C:\TEMP'
$stageDir = Join-Path $stageRoot "pcmrp-updates-$version"
$clientSetupScript = Join-Path $PSScriptRoot 'setup-client.ps1'
$clientSetupLauncher = Join-Path $PSScriptRoot 'setup-client.bat'

if (-not $SkipBuild) {
  & "$PSScriptRoot\release-updater.ps1" `
    -SigningKeyPath $SigningKeyPath `
    -PublicKeyPath $PublicKeyPath `
    -SigningKeyPassword $SigningKeyPassword `
    -UpdaterEndpoint $UpdaterEndpoint

  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }
}

if ($NotesPath) {
  & "$PSScriptRoot\stage-updater-release.ps1" `
    -BundleKind $BundleKind `
    -BaseUrl $BaseUrl `
    -PublishDir $stageDir `
    -NotesPath $NotesPath
} else {
  & "$PSScriptRoot\stage-updater-release.ps1" `
    -BundleKind $BundleKind `
    -BaseUrl $BaseUrl `
    -PublishDir $stageDir
}
if ($LASTEXITCODE -ne 0) {
  exit $LASTEXITCODE
}

$publishedCert = $null
if (Test-Path -LiteralPath $CertificatePath) {
  Copy-Item -LiteralPath $CertificatePath -Destination (Join-Path $stageDir 'pcmrp-updates.cer') -Force
} else {
  Write-Warning "Certificate file not found at $CertificatePath. New-computer bootstrap will need the cert from another source."
}

if (Test-Path -LiteralPath $clientSetupScript) {
  Copy-Item -LiteralPath $clientSetupScript -Destination (Join-Path $stageDir 'setup-client.ps1') -Force
} else {
  Write-Warning "Client setup script not found at $clientSetupScript"
}

if (Test-Path -LiteralPath $clientSetupLauncher) {
  Copy-Item -LiteralPath $clientSetupLauncher -Destination (Join-Path $stageDir 'setup-client.bat') -Force
} else {
  Write-Warning "Client setup launcher not found at $clientSetupLauncher"
}

$published = $false
try {
  New-Item -ItemType Directory -Force -Path $PublishPath | Out-Null
  Copy-Item -Path (Join-Path $stageDir '*') -Destination $PublishPath -Force
  if (Test-Path -LiteralPath $CertificatePath) {
    $publishedCert = Join-Path $PublishPath 'pcmrp-updates.cer'
    Copy-Item -LiteralPath $CertificatePath -Destination $publishedCert -Force
  }
  $published = $true
} catch {
  Write-Warning "Could not publish directly to $PublishPath. Files are staged locally in $stageDir. Error: $($_.Exception.Message)"
}

Write-Host ''
if ($published) {
  Write-Host "Published version $version to $PublishPath" -ForegroundColor Green
} else {
  Write-Host "Built and staged version $version in $stageDir" -ForegroundColor Yellow
}
Write-Host "Updater endpoint: $UpdaterEndpoint"
Write-Host "Bundle kind: $BundleKind"
Write-Host "Staging dir: $stageDir"
if ($publishedCert) {
  Write-Host "Certificate: $publishedCert"
}
