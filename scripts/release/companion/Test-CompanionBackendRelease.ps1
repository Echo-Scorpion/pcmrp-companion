[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$SignedRelease,
    [Parameter(Mandatory)][string]$BackendArchive,
    [Parameter(Mandatory)][ValidateSet('candidate','stable')][string]$Channel,
    [Parameter(Mandatory)][ValidatePattern('^[A-F0-9]{64}$')][string]$PublisherSha256
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
$release=Read-CompanionSignedRelease ([IO.File]::ReadAllText([IO.Path]::GetFullPath($SignedRelease))) $PublisherSha256 $Channel
$guard=[IO.File]::Open($BackendArchive,'Open','Read','Read')
try {
    Assert-CompanionReleaseFile $BackendArchive $release.backendSha256
    . (Join-Path $PSScriptRoot 'BackendArchive.ps1')
    $members=Confirm-CompanionBackendArchive $BackendArchive $release.backendManifestSha256
} finally { $guard.Dispose() }
[ordered]@{verified=$true;version=$release.version;backendSha256=$release.backendSha256;backendManifestSha256=$release.backendManifestSha256;members=$members}|ConvertTo-Json
