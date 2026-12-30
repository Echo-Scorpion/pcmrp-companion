param(
    [Parameter(Mandatory=$true)][string]$PackageDirectory,
    [Parameter(Mandatory=$true)][string]$PreviousManifestSha256,
    [Parameter(Mandatory=$true)][string]$NextManifestSha256
)
# Offline generation only. Keep the generated updater with its normal package;
# it neither installs nor starts anything during this build.
$ErrorActionPreference='Stop'
$sources=Split-Path $PSScriptRoot -Parent
. (Join-Path $sources 'HostPackage.ps1')
. (Join-Path $sources 'HostSecurity.ps1')
$directory=[IO.Path]::GetFullPath($PackageDirectory)
Assert-PilotPath $directory
foreach ($pin in @($PreviousManifestSha256,$NextManifestSha256)) {
    if ($pin -cnotmatch '^[A-F0-9]{64}$') { throw 'Expected reviewed manifest SHA-256 values.' }
}
if ($PreviousManifestSha256 -ceq $NextManifestSha256) { throw 'Update identities must differ.' }
$receipt=Read-PilotJson (Join-Path $directory 'package.json')
if ($receipt.schema -cne 'pilot-delivery-package-1' -or $receipt.synthetic -isnot [bool] -or -not $receipt.synthetic -or
    $receipt.manifestSha256 -cne $NextManifestSha256) { throw 'Package receipt differs from the reviewed new manifest.' }
$pins=@{archiveSha256=$receipt.archive.archiveSha256;archiveBytes=$receipt.archive.archiveBytes;controls=@{}}
foreach ($name in Get-PilotControlNames) { $pins.controls[$name]=$receipt.archive.controls.$name }
Assert-PilotPackagePins $pins
if ($pins.controls['payload-manifest.json'] -cne $NextManifestSha256) { throw 'New manifest pin differs.' }
$archive=Join-Path $directory 'PilotHost.zip'
Assert-PilotSingleFile $archive
if ((Get-Item -LiteralPath $archive).Length -ne $pins.archiveBytes -or
    (Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -cne $pins.archiveSha256) { throw 'New package archive differs.' }
foreach ($name in Get-PilotControlNames) {
    if ($name -ceq 'payload-manifest.json') { continue }
    if ((Get-FileHash -LiteralPath (Join-Path $sources $name) -Algorithm SHA256).Hash -cne $pins.controls[$name]) {
        throw 'New package controls differ from this reviewed checkout.'
    }
}
$embedded=@(); $sourceHashes=@{}
foreach ($relative in @('HostPackage.ps1','HostSecurity.ps1','PilotLauncher.ps1','update/PayloadUpdate.ps1')) {
    $path=Join-Path $sources $relative
    Assert-PilotSingleFile $path
    $embedded+=[IO.File]::ReadAllText($path,[Text.UTF8Encoding]::new($false,$true))
    $sourceHashes[$relative]=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash
}
$pinText='$pilotUpdatePins=@{archiveSha256='''+$pins.archiveSha256+''';archiveBytes='+$pins.archiveBytes+';controls=@{' +
    ((Get-PilotControlNames | ForEach-Object { "'"+$_+"'='"+$pins.controls[$_]+"'" }) -join ';')+'}}'
$priorText='$pilotUpdatePrevious='+"'"+$PreviousManifestSha256+"'"
$header=@'
# Generated pinned update for the stopped synthetic pilot. Keep with PilotHost.zip.
param(
    [Parameter(Mandatory=$true)][ValidateSet('Apply','Rollback')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress
)
$ErrorActionPreference='Stop'
'@
$footer=@'
try {
    $result=Invoke-PilotUpdateLauncher $Mode $ExpectedAddress (Join-Path $PSScriptRoot 'PilotHost.zip') $pilotUpdatePins $pilotUpdatePrevious
    $result | ConvertTo-Json -Depth 8
    if (-not $result.operationSucceeded) { exit 1 }
} catch {
    Write-Error ('Synthetic pilot update failed: '+$_.Exception.Message)
    exit 1
}
'@
$launcher=(@($header)+$embedded+@($pinText,$priorText,$footer)) -join "`r`n"
$tokens=$null; $errors=$null
$null=[Management.Automation.Language.Parser]::ParseInput($launcher,[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Generated update launcher failed syntax validation.' }
$output=Join-Path $directory 'UpdatePolicyPilot.ps1'
$stream=[IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes($launcher),$false)
try { Copy-PilotStream $stream $output $stream.Length } finally { $stream.Dispose() }
$result=@{schema='pilot-update-delivery-1';previousManifestSha256=$PreviousManifestSha256;nextManifestSha256=$NextManifestSha256;
    archiveSha256=$pins.archiveSha256;launcherSha256=(Get-FileHash -LiteralPath $output -Algorithm SHA256).Hash;sources=$sourceHashes}
Write-PilotNewJson (Join-Path $directory 'update-package.json') $result
$result | ConvertTo-Json -Depth 5
