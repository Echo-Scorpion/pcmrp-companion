param(
  [string]$SigningKeyPath = "$HOME\.tauri\pcmrp-updater.key",
  [string]$PublicKeyPath = "$HOME\.tauri\pcmrp-updater.pub",
  [string]$SigningKeyPassword,
  [string]$UpdaterEndpoint
)

$ErrorActionPreference = 'Stop'

function Get-UserOrProcessEnv {
  param([Parameter(Mandatory = $true)][string]$Name)

  $value = [Environment]::GetEnvironmentVariable($Name, 'Process')
  if ($value) {
    return $value
  }

  return [Environment]::GetEnvironmentVariable($Name, 'User')
}

function Read-SecretValue {
  param([Parameter(Mandatory = $true)][string]$Prompt)

  $secure = Read-Host -Prompt $Prompt -AsSecureString
  $bstr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($secure)
  try {
    return [Runtime.InteropServices.Marshal]::PtrToStringBSTR($bstr)
  }
  finally {
    [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($bstr)
  }
}

if (-not (Test-Path -LiteralPath $SigningKeyPath)) {
  throw "Signing key file not found: $SigningKeyPath"
}

$privateKey = (Get-Content -LiteralPath $SigningKeyPath -Raw).Trim()
if (-not $privateKey) {
  throw "Signing key file is empty: $SigningKeyPath"
}

$publicKey = $null
if (Test-Path -LiteralPath $PublicKeyPath) {
  $publicKey = (Get-Content -LiteralPath $PublicKeyPath -Raw).Trim()
} else {
  $publicKey = Get-UserOrProcessEnv -Name 'PCMRP_UPDATER_PUBKEY'
}

if (-not $publicKey) {
  throw "Updater public key not found. Save it at $PublicKeyPath or set PCMRP_UPDATER_PUBKEY as a user environment variable."
}

if (-not $SigningKeyPassword) {
  $SigningKeyPassword = Get-UserOrProcessEnv -Name 'TAURI_SIGNING_PRIVATE_KEY_PASSWORD'
}

if (-not $SigningKeyPassword) {
  $SigningKeyPassword = Read-SecretValue -Prompt 'Updater signing key password'
}

if (-not $UpdaterEndpoint) {
  $UpdaterEndpoint = Get-UserOrProcessEnv -Name 'PCMRP_UPDATER_ENDPOINT'
}

if (-not $UpdaterEndpoint) {
  throw 'Updater endpoint is required to build updater artifacts.'
}

$env:TAURI_SIGNING_PRIVATE_KEY = $privateKey
$env:TAURI_SIGNING_PRIVATE_KEY_PASSWORD = $SigningKeyPassword
$env:PCMRP_UPDATER_PUBKEY = $publicKey
$env:PCMRP_UPDATER_ENDPOINT = $UpdaterEndpoint

$tempConfigPath = Join-Path ([IO.Path]::GetTempPath()) 'pcmrp-tauri-updater.config.json'
$tempConfig = @{
  bundle  = @{
    createUpdaterArtifacts = $true
  }
  plugins = @{
    updater = @{
      pubkey    = $publicKey
      endpoints = @($UpdaterEndpoint)
    }
  }
}
$tempConfig | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $tempConfigPath -Encoding utf8
$env:TAURI_UPDATER_CONFIG_PATH = $tempConfigPath

try {
  & "$PSScriptRoot\build-updater.bat"
  if ($LASTEXITCODE -ne 0) {
    exit $LASTEXITCODE
  }
}
finally {
  Remove-Item Env:\TAURI_SIGNING_PRIVATE_KEY -ErrorAction SilentlyContinue
  Remove-Item Env:\TAURI_SIGNING_PRIVATE_KEY_PASSWORD -ErrorAction SilentlyContinue
  Remove-Item Env:\TAURI_UPDATER_CONFIG_PATH -ErrorAction SilentlyContinue
  Remove-Item -LiteralPath $tempConfigPath -ErrorAction SilentlyContinue
}

Write-Host ''
Write-Host 'Signed updater build completed.' -ForegroundColor Green
