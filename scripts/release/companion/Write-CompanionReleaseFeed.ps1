# Internal feed transaction used by the local and SSH publication entry points.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$SignedRelease,
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$FeedDirectory,
    [Parameter(Mandatory)][ValidateSet('candidate','stable')][string]$Channel,
    [Parameter(Mandatory)][ValidatePattern('^[A-F0-9]{64}$')][string]$PublisherSha256
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
$envelope=[IO.File]::ReadAllText([IO.Path]::GetFullPath($SignedRelease))
$release=Read-CompanionSignedRelease $envelope $PublisherSha256 $Channel
Assert-CompanionReleaseFile $Installer $release.installerSha256 $release.installerBytes
$base=Get-Item -LiteralPath $FeedDirectory -Force
if (-not $base.PSIsContainer -or ($base.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'A dedicated ordinary Companion feed directory is required.' }
$directory=[IO.Directory]::CreateDirectory((Join-Path $base.FullName $Channel))
if ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected channel directory.' }
$lock=[IO.File]::Open((Join-Path $directory.FullName 'publish.lock'),'OpenOrCreate','ReadWrite','None')
try {
    $current=Join-Path $directory.FullName 'current.json'
    $existing=$null
    if ([IO.File]::Exists($current)) {
        $existing=Read-CompanionSignedRelease ([IO.File]::ReadAllText($current)) $PublisherSha256 $Channel
        if ([version]$existing.version -gt [version]$release.version) { throw 'A newer version is already published.' }
        if ($existing.version -ceq $release.version -and ($existing.installerSha256 -cne $release.installerSha256 -or
            $existing.executableSha256 -cne $release.executableSha256 -or $existing.backendSha256 -cne $release.backendSha256 -or
            $existing.installerBytes -ne $release.installerBytes -or $existing.backendManifestSha256 -cne $release.backendManifestSha256)) { throw 'This version already names different release bytes.' }
    }
    $target=Join-Path $directory.FullName (Get-CompanionInstallerName $release.version)
    if (-not [IO.File]::Exists($target)) {
        $partial=Join-Path $directory.FullName (([guid]::NewGuid().ToString('N'))+'.partial')
        try {
            [IO.File]::Copy([IO.Path]::GetFullPath($Installer),$partial)
            Assert-CompanionReleaseFile $partial $release.installerSha256 $release.installerBytes
            [IO.File]::Move($partial,$target)
        } finally { [IO.File]::Delete($partial) }
    }
    Assert-CompanionReleaseFile $target $release.installerSha256 $release.installerBytes
    if (-not $existing -or $existing.version -cne $release.version) {
        $partial=Join-Path $directory.FullName (([guid]::NewGuid().ToString('N'))+'.partial')
        try {
            [IO.File]::WriteAllText($partial,$envelope,[Text.UTF8Encoding]::new($false))
            if ([IO.File]::Exists($current)) { [IO.File]::Replace($partial,$current,[Management.Automation.Language.NullString]::Value) }
            else { [IO.File]::Move($partial,$current) }
        } finally { [IO.File]::Delete($partial) }
    }
    $verified=Read-CompanionSignedRelease ([IO.File]::ReadAllText($current)) $PublisherSha256 $Channel
    if ($verified.installerSha256 -cne $release.installerSha256) { throw 'Published manifest differs.' }
    [ordered]@{channel=$Channel;version=$verified.version;installerSha256=$verified.installerSha256;backendSha256=$verified.backendSha256;backendManifestSha256=$verified.backendManifestSha256;executableSha256=$verified.executableSha256;installerBytes=$verified.installerBytes}|ConvertTo-Json
} finally { $lock.Dispose() }
