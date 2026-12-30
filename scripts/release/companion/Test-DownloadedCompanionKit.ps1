# Confirm that the actual, registered workstation can check an Internet-marked offline kit.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Archive,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-F]{64}$')][string]$ExpectedSha256,
    [Parameter(Mandatory)][string]$EvidenceDirectory
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
Assert-CompanionReleaseFile $Archive $ExpectedSha256
$root=[IO.Path]::GetFullPath($EvidenceDirectory)
if (Test-Path -LiteralPath $root) { throw 'Use an unused local evidence directory.' }
$null=[IO.Directory]::CreateDirectory($root)
$download=Join-Path $root 'download.zip'
[IO.File]::Copy([IO.Path]::GetFullPath($Archive),$download)
$zone="[ZoneTransfer]`r`nZoneId=3"
Set-Content -LiteralPath $download -Stream Zone.Identifier -Value $zone -Encoding Ascii
$kit=Join-Path $root 'workstation kit'
Add-Type -AssemblyName System.IO.Compression.FileSystem
$zip=[IO.Compression.ZipFile]::OpenRead($download)
try {
    $names=@($zip.Entries.FullName)
    $installer=@($names | Where-Object { $_ -cmatch '^PCMRP-Companion-\d+\.\d+\.\d+-x64\.exe$' })
    $allowed=@('Check installation.cmd','Open Companion.cmd','Sign in and open Companion.cmd','package.json',
               'server.cer','publisher.cer','signed-enrollment.json','signed-release.json','Read me first.txt') + $installer
    if ($installer.Count -ne 1 -or (Compare-Object @($allowed|Sort-Object) @($names|Sort-Object) -CaseSensitive)) {
        throw 'Unexpected downloaded kit membership.'
    }
} finally { $zip.Dispose() }
[IO.Compression.ZipFile]::ExtractToDirectory($download,$kit)
$members=@(Get-ChildItem -LiteralPath $kit -File)
foreach ($member in $members) {
    Set-Content -LiteralPath $member.FullName -Stream Zone.Identifier -Value $zone -Encoding Ascii
}
$runner=Join-Path $kit 'Check installation.cmd'
$lines=& $runner
if ($LASTEXITCODE -ne 0) { throw 'The marked kit could not verify the installed enrollment entry.' }
$check=($lines -join [Environment]::NewLine)|ConvertFrom-Json
if ($check.packageVerified -ne $true -or $check.trustChanges -ne 0 -or $check.networkCalls -ne 0 -or $check.passwordPrompts -ne 0) {
    throw 'Unexpected workstation CheckOnly result.'
}
foreach ($member in @((Get-Item -LiteralPath $download)) + $members) {
    if ((Get-Content -Raw -LiteralPath $member.FullName -Stream Zone.Identifier) -notmatch '(?m)^ZoneId=3\s*$') {
        throw 'A download origin mark disappeared.'
    }
}
$receipt=[ordered]@{archiveSha256=$ExpectedSha256;markedMembers=$members.Count;check=$check}
[IO.File]::WriteAllText((Join-Path $root 'verified.json'),($receipt|ConvertTo-Json -Depth 4))
$receipt|ConvertTo-Json -Depth 4
