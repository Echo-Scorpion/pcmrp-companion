param(
  [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$UpdaterBaseUrl,
  [string]$CertificatePath,
  [string]$CertificateUrl,
  [Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$DbHost,
  [string]$DbPort = '5432',
  [string]$DbName = 'pcmrp',
  [string]$DbUser = 'pcmrp',
  [string]$DbPassword,
  [string]$PcmrpPath,
  [string]$DownloadDir = (Join-Path $env:TEMP 'pcmrp-client-setup'),
  [switch]$InteractiveInstall,
  [switch]$SkipInstall,
  [switch]$LaunchApp
)

$ErrorActionPreference = 'Stop'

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

function Convert-ToUri {
  param(
    [Parameter(Mandatory = $true)][string]$Base,
    [Parameter(Mandatory = $true)][string]$RelativeOrAbsolute
  )

  $candidate = [Uri]::new($RelativeOrAbsolute, [System.UriKind]::RelativeOrAbsolute)
  if ($candidate.IsAbsoluteUri) {
    return $candidate.AbsoluteUri
  }
  return ([Uri]::new([Uri]$Base, $RelativeOrAbsolute)).AbsoluteUri
}

function Format-ConnValue {
  param([AllowNull()][string]$Value)

  if ($null -eq $Value) {
    return "''"
  }
  if ($Value -match "[\s'\\]") {
    return "'" + $Value.Replace('\', '\\').Replace("'", "\'") + "'"
  }
  return $Value
}

function Build-ConnectionString {
  param(
    [string]$DbHostName,
    [string]$Port,
    [string]$Database,
    [string]$User,
    [string]$Password
  )

  $parts = @(
    "host=$(Format-ConnValue $DbHostName)",
    "port=$(Format-ConnValue $Port)",
    "dbname=$(Format-ConnValue $Database)",
    "user=$(Format-ConnValue $User)"
  )
  if ($Password) {
    $parts += "password=$(Format-ConnValue $Password)"
  }
  return ($parts -join ' ')
}

function Start-SidecarProcess {
  param(
    [Parameter(Mandatory = $true)][string]$ExePath,
    [Parameter(Mandatory = $true)][string]$WorkingDirectory,
    [Parameter(Mandatory = $true)][hashtable]$Environment
  )

  $startInfo = New-Object System.Diagnostics.ProcessStartInfo
  $startInfo.FileName = $ExePath
  $startInfo.WorkingDirectory = $WorkingDirectory
  $startInfo.UseShellExecute = $false
  $startInfo.RedirectStandardInput = $true
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true
  foreach ($key in $Environment.Keys) {
    $startInfo.Environment[$key] = [string]$Environment[$key]
  }

  $process = New-Object System.Diagnostics.Process
  $process.StartInfo = $startInfo
  $process.Start() | Out-Null
  return $process
}

function Invoke-SidecarRpc {
  param(
    [Parameter(Mandatory = $true)][System.Diagnostics.Process]$Process,
    [Parameter(Mandatory = $true)][int]$Id,
    [Parameter(Mandatory = $true)][string]$Method,
    [hashtable]$Params = @{},
    [int]$TimeoutMs = 15000
  )

  $request = @{
    id     = $Id
    method = $Method
    params = $Params
  } | ConvertTo-Json -Compress -Depth 8

  $Process.StandardInput.WriteLine($request)
  $Process.StandardInput.Flush()

  $readTask = $Process.StandardOutput.ReadLineAsync()
  if (-not $readTask.Wait($TimeoutMs)) {
    throw "Timed out waiting for response from sidecar for $Method"
  }

  $line = $readTask.Result
  if ([string]::IsNullOrWhiteSpace($line)) {
    $stderr = ''
    if ($Process.HasExited) {
      $stderr = $Process.StandardError.ReadToEnd()
    }
    throw "Sidecar returned no output for $Method. $stderr"
  }

  $response = $line | ConvertFrom-Json
  if ($null -ne $response.error) {
    throw [string]$response.error.message
  }

  return $response.result
}

function Stop-SidecarProcess {
  param([Parameter(Mandatory = $true)][System.Diagnostics.Process]$Process)

  try {
    if (-not $Process.HasExited) {
      $Process.StandardInput.Close()
      if (-not $Process.WaitForExit(2000)) {
        $Process.Kill()
        $Process.WaitForExit(2000) | Out-Null
      }
    }
  } catch {
    if (-not $Process.HasExited) {
      $Process.Kill()
    }
  }
}

[Net.ServicePointManager]::SecurityProtocol = [Net.SecurityProtocolType]::Tls12

if (-not $DbPassword) {
  $DbPassword = Read-SecretValue -Prompt 'PostgreSQL password'
}

$manifestUrl = ($UpdaterBaseUrl.TrimEnd('/') + '/latest.json')
if (-not $CertificatePath -and -not $CertificateUrl) {
  $baseUri = [Uri]$UpdaterBaseUrl
  $certBuilder = [System.UriBuilder]::new($baseUri)
  $certBuilder.Scheme = 'http'
  if ($baseUri.Scheme -eq 'https' -and $baseUri.Port -eq 443) {
    $certBuilder.Port = 80
  }
  $certBuilder.Path = ($baseUri.AbsolutePath.TrimEnd('/') + '/pcmrp-updates.cer')
  $CertificateUrl = $certBuilder.Uri.AbsoluteUri
}

$appDataDir = Join-Path $env:APPDATA 'com.compass.aerial-book-builder'
$overrideDbPath = Join-Path $appDataDir 'overrides.db'
$snapshotDbPath = Join-Path $appDataDir 'snapshot.db'
$installDir = Join-Path $env:LOCALAPPDATA 'aerial-book-builder'
$appExePath = Join-Path $installDir 'app.exe'
$sidecarExePath = Join-Path $installDir 'sidecar.exe'

New-Item -ItemType Directory -Force -Path $DownloadDir | Out-Null
New-Item -ItemType Directory -Force -Path $appDataDir | Out-Null

$certDownloadPath = Join-Path $DownloadDir 'pcmrp-updates.cer'
if ($CertificatePath) {
  if (-not (Test-Path -LiteralPath $CertificatePath)) {
    throw "Certificate file not found: $CertificatePath"
  }
  Copy-Item -LiteralPath $CertificatePath -Destination $certDownloadPath -Force
} else {
  Invoke-WebRequest -Uri $CertificateUrl -OutFile $certDownloadPath
}

$cert = New-Object System.Security.Cryptography.X509Certificates.X509Certificate2($certDownloadPath)
$existingCert = Get-ChildItem Cert:\CurrentUser\Root | Where-Object Thumbprint -eq $cert.Thumbprint
if (-not $existingCert) {
  Import-Certificate -FilePath $certDownloadPath -CertStoreLocation 'Cert:\CurrentUser\Root' | Out-Null
}

if (-not $SkipInstall) {
  $manifest = Invoke-RestMethod -Uri $manifestUrl
  $platform = $manifest.platforms.'windows-x86_64'
  if (-not $platform) {
    throw "Manifest at $manifestUrl does not define windows-x86_64"
  }

  $installerUrl = Convert-ToUri -Base $manifestUrl -RelativeOrAbsolute ([string]$platform.url)
  $installerName = Split-Path -Path ([Uri]$installerUrl).AbsolutePath -Leaf
  $installerPath = Join-Path $DownloadDir $installerName
  Invoke-WebRequest -Uri $installerUrl -OutFile $installerPath

  $installArgs = @()
  if (-not $InteractiveInstall) {
    $installArgs += '/S'
  }

  $installProc = Start-Process -FilePath $installerPath -ArgumentList $installArgs -Wait -PassThru
  if ($installProc.ExitCode -ne 0) {
    throw "Installer exited with code $($installProc.ExitCode)"
  }
}

if (-not (Test-Path -LiteralPath $sidecarExePath)) {
  throw "Installed sidecar not found: $sidecarExePath"
}
if (-not (Test-Path -LiteralPath $appExePath)) {
  throw "Installed app not found: $appExePath"
}

$sidecarEnv = @{
  OVERRIDE_DB_PATH = $overrideDbPath
  SNAPSHOT_DB_PATH = $snapshotDbPath
}
if ($PcmrpPath) {
  $sidecarEnv.PCMRP_DATA_PATH = $PcmrpPath
}

$sidecar = Start-SidecarProcess -ExePath $sidecarExePath -WorkingDirectory $appDataDir -Environment $sidecarEnv
try {
  $nextId = 1
  $null = Invoke-SidecarRpc -Process $sidecar -Id $nextId -Method 'ping'
  $nextId += 1

  if (-not $PcmrpPath) {
    $detected = Invoke-SidecarRpc -Process $sidecar -Id $nextId -Method 'detect_pcmrp_path'
    $nextId += 1
    if ($detected.path) {
      $PcmrpPath = [string]$detected.path
    } else {
      throw "Could not auto-detect the PCMRP data path. Re-run with -PcmrpPath. Scanned: $($detected.scanned -join ', ')"
    }
  }

  $configValues = [ordered]@{
    pcmrp_path      = $PcmrpPath
    db_host         = $DbHost
    db_port         = $DbPort
    db_name         = $DbName
    db_user         = $DbUser
    db_password     = $DbPassword
    update_endpoint = $manifestUrl
  }

  foreach ($entry in $configValues.GetEnumerator()) {
    $null = Invoke-SidecarRpc `
      -Process $sidecar `
      -Id $nextId `
      -Method 'set_config' `
      -Params @{ key = $entry.Key; value = [string]$entry.Value }
    $nextId += 1
  }

  $connectionString = Build-ConnectionString `
    -DbHostName $DbHost `
    -Port $DbPort `
    -Database $DbName `
    -User $DbUser `
    -Password $DbPassword

  $validation = Invoke-SidecarRpc `
    -Process $sidecar `
    -Id $nextId `
    -Method 'validate_pg_connection' `
    -Params @{ connection_string = $connectionString }
  $nextId += 1

  if (-not $validation.connected) {
    throw "PostgreSQL validation failed: $($validation.error)"
  }

  Stop-SidecarProcess -Process $sidecar
  $sidecar = $null

  $freshSidecar = Start-SidecarProcess -ExePath $sidecarExePath -WorkingDirectory $appDataDir -Environment $sidecarEnv
  try {
    $null = Invoke-SidecarRpc -Process $freshSidecar -Id $nextId -Method 'ping'
    $nextId += 1

    $backupStatus = Invoke-SidecarRpc -Process $freshSidecar -Id $nextId -Method 'get_backup_status'
    $nextId += 1

    if ($backupStatus.db_size_display -eq 'N/A (SQLite)') {
      $reconnect = Invoke-SidecarRpc -Process $freshSidecar -Id $nextId -Method 'reconnect_database'
      $nextId += 1
      if (-not $reconnect.connected) {
        throw 'Saved settings, but reconnect_database reported failure on fresh startup.'
      }
      $backupStatus = Invoke-SidecarRpc -Process $freshSidecar -Id $nextId -Method 'get_backup_status'
      $nextId += 1
    }

    if ($backupStatus.db_size_display -eq 'N/A (SQLite)') {
      throw 'Fresh sidecar startup still fell back to SQLite after seeding config.'
    }
  }
  finally {
    Stop-SidecarProcess -Process $freshSidecar
  }
}
finally {
  if ($sidecar) {
    Stop-SidecarProcess -Process $sidecar
  }
}

Write-Host ''
Write-Host 'Client setup completed.' -ForegroundColor Green
Write-Host "App: $appExePath"
Write-Host "PCMRP path: $PcmrpPath"
Write-Host "Database: ${DbHost}:$DbPort/$DbName"
Write-Host "Updater: $manifestUrl"

if ($LaunchApp) {
  Start-Process -FilePath $appExePath | Out-Null
}
