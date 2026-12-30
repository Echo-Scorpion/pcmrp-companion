param(
    [Parameter(Mandatory=$true)][string]$Bundle,
    [Parameter(Mandatory=$true)][string]$ManifestSha256,
    [Parameter(Mandatory=$true)][string]$Output
)
# Offline assembly only. This script does not invoke any installer operation.

function Get-PilotByteHash([byte[]]$Bytes) {
    $hash=[Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($hash.ComputeHash($Bytes)).Replace('-','') } finally { $hash.Dispose() }
}

function New-PilotHostPackage([string]$Bundle, [string]$ManifestSha256, [string]$Output, [string]$Sources) {
    $ErrorActionPreference='Stop'
    foreach ($path in @($Bundle,$Sources)) { Assert-PilotPath $path }
    Assert-PilotLocalPath $Output
    Assert-PilotPath ([IO.Path]::GetDirectoryName($Output))
    if (Test-Path -LiteralPath $Output) { throw 'Pilot package output already exists; no overwrite.' }
    foreach ($path in @($Bundle,$Sources)) {
        if ($Output.StartsWith($path+'\',[StringComparison]::OrdinalIgnoreCase) -or
            $path.StartsWith($Output+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Package output cannot overlap its inputs.' }
    }
    $manifest=Read-PilotPayload (Join-Path $Bundle 'payload') (Join-Path $Bundle 'payload-manifest.json') $ManifestSha256
    $controls=@{}; $pins=@{}
    foreach ($name in (Get-PilotControlNames)) {
        $source=Join-Path $(if ($name -ceq 'payload-manifest.json') { $Bundle } else { $Sources }) $name
        Assert-PilotSingleFile $source
        if ((Get-Item -LiteralPath $source).Length -gt 8388608) { throw 'Oversized package control.' }
        $controls[$name]=[IO.File]::ReadAllBytes($source)
        $pins[$name]=Get-PilotByteHash $controls[$name]
    }
    if ($pins['payload-manifest.json'] -cne $ManifestSha256) { throw 'Manifest changed during package preparation.' }
    $embedded=@{}
    foreach ($name in @('HostPackage.ps1','PilotLauncher.ps1')) {
        $path=Join-Path $Sources $name
        Assert-PilotSingleFile $path
        $embedded[$name]=[IO.File]::ReadAllText($path,[Text.UTF8Encoding]::new($false,$true))
    }
    New-Item -ItemType Directory -Path $Output -ErrorAction Stop | Out-Null
    $archivePath=Join-Path $Output 'PilotHost.zip'
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive=[IO.Compression.ZipFile]::Open($archivePath,[IO.Compression.ZipArchiveMode]::Create)
    try {
        foreach ($name in (Get-PilotControlNames)) {
            $stream=$archive.CreateEntry($name).Open()
            try { $stream.Write($controls[$name],0,$controls[$name].Length) } finally { $stream.Dispose() }
        }
        foreach ($file in $manifest.files) {
            $path=Join-Path $Bundle ('payload/'+$file.path)
            Assert-PilotSingleFile $path
            $inputStream=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
            try {
                $hash=[Security.Cryptography.SHA256]::Create()
                try { $actual=[BitConverter]::ToString($hash.ComputeHash($inputStream)).Replace('-','') } finally { $hash.Dispose() }
                if ($inputStream.Length -ne $file.bytes -or $actual -cne $file.sha256) { throw 'Payload changed during package assembly.' }
                $inputStream.Position=0
                $stream=$archive.CreateEntry('payload/'+$file.path).Open()
                try { $inputStream.CopyTo($stream) } finally { $stream.Dispose() }
            } finally { $inputStream.Dispose() }
        }
    } finally { $archive.Dispose() }
    $values=@{archiveSha256=(Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash;archiveBytes=(Get-Item -LiteralPath $archivePath).Length;controls=$pins}
    Assert-PilotPackagePins $values
    $archive=[IO.Compression.ZipFile]::OpenRead($archivePath)
    try { Assert-PilotArchive $archive } finally { $archive.Dispose() }
    $pinText='$pilotPins=@{archiveSha256='''+$values.archiveSha256+''';archiveBytes='+$values.archiveBytes+';controls=@{' +
        ((Get-PilotControlNames | ForEach-Object { "'"+$_+"'='"+$pins[$_]+"'" }) -join ';')+'}}'
    $header=@'
# Generated pinned synthetic pilot installer. Keep with PilotHost.zip.
param(
    [Parameter(Mandatory=$true)][ValidateSet('Install','Start','Status','Disable','RecoverReport','ResumeInitialDatabase','FinalizeEnrollment','ReadPrincipal','ChangePrincipal','ExportBackup')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [string]$ClientAddress='',
    [string]$AllowedSid='',
    [string]$ExpectedRevision='',
    [string]$PrincipalRole='',
    [string]$PrincipalEnabled='',
    [ValidateNotNullOrEmpty()][string]$StockroomSid
)
$ErrorActionPreference='Stop'
'@
    $footer=@'
try {
    $pilotResult=Invoke-PilotLauncher $Mode $ExpectedAddress $ClientAddress $AllowedSid (Join-Path $PSScriptRoot 'PilotHost.zip') $pilotPins $ExpectedRevision $PrincipalRole $PrincipalEnabled $StockroomSid
    $pilotResult | ConvertTo-Json -Depth 12
    if (($Mode -cin @('Install','ResumeInitialDatabase','FinalizeEnrollment') -and -not $pilotResult.disabledVerified) -or
        ($Mode -cin @('Start','Disable','RecoverReport','ReadPrincipal','ChangePrincipal','ExportBackup') -and -not $pilotResult.operationSucceeded)) { exit 1 }
} catch {
    Write-Error ('Pilot operation failed: '+$_.Exception.Message)
    exit 1
}
'@
    $launcher=$header+"`r`n"+$embedded['HostPackage.ps1']+"`r`n"+
        [Text.UTF8Encoding]::new($false,$true).GetString($controls['HostSecurity.ps1'])+"`r`n"+
        $embedded['PilotLauncher.ps1']+"`r`n"+$pinText+"`r`n"+$footer
    $tokens=$null; $errors=$null
    $null=[Management.Automation.Language.Parser]::ParseInput($launcher,[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Generated pilot launcher failed syntax validation.' }
    $launcherPath=Join-Path $Output 'SetUpPolicyPilot.ps1'
    $stream=[IO.MemoryStream]::new([Text.Encoding]::UTF8.GetBytes($launcher),$false)
    try { Copy-PilotStream $stream $launcherPath $stream.Length } finally { $stream.Dispose() }
    $receipt=@{schema='pilot-delivery-package-1';synthetic=$true;manifestSha256=$ManifestSha256;archive=$values;
        launcherSha256=(Get-FileHash -LiteralPath $launcherPath -Algorithm SHA256).Hash;files=$manifest.files.Count}
    Write-PilotNewJson (Join-Path $Output 'package.json') $receipt
    return $receipt
}

. (Join-Path $PSScriptRoot 'HostPackage.ps1')
. (Join-Path $PSScriptRoot 'HostSecurity.ps1')
New-PilotHostPackage ([IO.Path]::GetFullPath($Bundle)) $ManifestSha256 ([IO.Path]::GetFullPath($Output)) $PSScriptRoot | ConvertTo-Json -Depth 6
