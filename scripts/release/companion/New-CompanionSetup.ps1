#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Archive,
    [Parameter(Mandatory)][ValidatePattern('^[A-F0-9]{64}$')][string]$ExpectedSha256,
    [Parameter(Mandatory)][ValidatePattern('^[A-Fa-f0-9]{40}$')][string]$PublisherThumbprint,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$MakeNsis = (Join-Path $env:LOCALAPPDATA 'tauri\NSIS\makensis.exe')
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot 'ReleaseAuthenticode.ps1')
Add-Type -AssemblyName System.IO.Compression,System.IO.Compression.FileSystem

$signer = Get-Item -LiteralPath "Cert:\CurrentUser\My\$PublisherThumbprint"
if (-not $signer.HasPrivateKey) { throw 'The workstation publisher needs its Windows signing key.' }
$pin = Get-CompanionCertificatePin $signer
$archiveFile = Get-Item -LiteralPath $Archive
$output = [IO.Path]::GetFullPath($OutputDirectory)
if (Test-Path -LiteralPath $output) { throw 'Use a new output directory.' }
$compiler = (Get-Item -LiteralPath $MakeNsis).FullName
$stage = [IO.Directory]::CreateDirectory((Join-Path ([IO.Path]::GetTempPath()) ('companion-build-'+[guid]::NewGuid().ToString('N')))).FullName
Push-Location -LiteralPath $stage
try {
    $inputStream = [IO.File]::Open($archiveFile.FullName, 'Open', 'Read', 'Read')
    try {
        Assert-CompanionReleaseFile $archiveFile.FullName $ExpectedSha256
        $zip = [IO.Compression.ZipArchive]::new($inputStream, [IO.Compression.ZipArchiveMode]::Read)
        try {
            # Only extract known flat names. No launcher or instructions from the ZIP are executed.
            function Copy-KitFile([string]$Name, [long]$Limit, [string]$Destination) {
                $entry = @($zip.Entries | Where-Object FullName -CEQ $Name)
                if ($entry.Count -ne 1 -or $entry[0].Length -lt 1 -or $entry[0].Length -gt $Limit) {
                    throw "Missing, duplicated, or oversized workstation file: $Name"
                }
                [IO.Compression.ZipFileExtensions]::ExtractToFile($entry[0], (Join-Path $stage $Destination))
            }
            foreach ($name in @('signed-release.json','signed-enrollment.json','package.json','server.cer')) {
                Copy-KitFile $name 65536 $name
            }
            $release = Read-CompanionSignedRelease ([IO.File]::ReadAllText((Join-Path $stage 'signed-release.json'))) $pin 'stable'
            $approval = Read-CompanionSignedPayload ([IO.File]::ReadAllText((Join-Path $stage 'signed-enrollment.json'))) $pin
            if ($approval.schema -cne 'pcmrp-companion-workstation-enrollment-1') { throw 'Unexpected enrollment schema.' }
            Assert-CompanionReleaseFile (Join-Path $stage 'package.json') $approval.connectionSha256
            $config = Get-Content -Raw -LiteralPath (Join-Path $stage 'package.json') | ConvertFrom-Json
            if ($config.schema -cne 'companion-desktop-1' -or $config.synthetic -ne $false -or
                $config.executable.file -cne 'PCMRP-Companion.exe' -or $config.executable.sha256 -cne $release.executableSha256 -or
                $config.certificate.file -cne 'server.cer' -or $config.vmAccount -cnotmatch '^[A-Za-z0-9_.-]+\\[A-Za-z0-9_.-]+$') {
                throw 'The workstation enrollment and desktop release do not match.'
            }
            Assert-CompanionReleaseFile (Join-Path $stage 'server.cer') $config.certificate.sha256
            $desktop = Join-Path $stage 'DesktopInstaller.exe'
            Copy-KitFile (Get-CompanionInstallerName $release.version) $release.installerBytes 'DesktopInstaller.exe'
            Assert-CompanionReleaseFile $desktop $release.installerSha256 $release.installerBytes
            Assert-CompanionAuthenticode $desktop $pin
        } finally { $zip.Dispose() }
    } finally { $inputStream.Dispose() }

    $runner = Join-Path $stage 'Setup-Companion.ps1'
    $source = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Setup-Companion.template.ps1')).Replace('__PUBLISHER__', $pin)
    foreach ($library in @('ReleaseManifest','ReleaseAuthenticode','SetupWindowsSignIn')) {
        $source = $source.Replace("# @include-$library", [IO.File]::ReadAllText((Join-Path $PSScriptRoot ($library+'.ps1'))))
    }
    [IO.File]::WriteAllText($runner, $source, [Text.UTF8Encoding]::new($true))
    $null = Set-AuthenticodeSignature -FilePath $runner -Certificate $signer -HashAlgorithm SHA256
    Assert-CompanionAuthenticode $runner $pin

    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'WorkstationSetup.nsi') -Destination $stage
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot '../../../apps/aerial-book-builder/src-tauri/icons/icon.ico') -Destination $stage
    $server = $config.vmAccount.Split('\')[0]
    & $compiler /V2 /NOCD ("/DPRODUCT_VERSION="+$release.version) ("/DSERVER_NAME="+$server) 'WorkstationSetup.nsi'
    if ($LASTEXITCODE -ne 0) { throw "NSIS returned $LASTEXITCODE." }
    $setup = Join-Path $stage 'Setup.exe'
    $null = Set-AuthenticodeSignature -FilePath $setup -Certificate $signer -HashAlgorithm SHA256
    Assert-CompanionAuthenticode $setup $pin
    $null = [IO.Directory]::CreateDirectory($output)
    $target = Join-Path $output 'Setup.exe'
    [IO.File]::Copy($setup, $target)
    Assert-CompanionReleaseFile $target (Get-FileHash -LiteralPath $setup).Hash
    $receipt = [ordered]@{version=$release.version; kitSha256=$ExpectedSha256; publisherSha256=$pin;
        setupSha256=(Get-FileHash -LiteralPath $target).Hash; installerSha256=$release.installerSha256; runnerSha256=(Get-FileHash -LiteralPath $runner).Hash}
    [IO.File]::WriteAllText((Join-Path $output 'setup-verification.json'), ($receipt | ConvertTo-Json))
    [pscustomobject]$receipt
} finally {
    Pop-Location
    foreach ($owned in [IO.Directory]::EnumerateFiles($stage)) { [IO.File]::Delete($owned) }
    [IO.Directory]::Delete($stage, $false)
}
