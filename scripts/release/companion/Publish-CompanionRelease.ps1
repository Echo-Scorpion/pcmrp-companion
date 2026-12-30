# Run against the private Companion feed directory on its server or an authorized writable share.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$SignedRelease,
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$FeedDirectory,
    [Parameter(Mandatory)][ValidateSet('candidate','stable')][string]$Channel,
    [Parameter(Mandatory)][ValidatePattern('^[A-F0-9]{64}$')][string]$PublisherSha256,
    [string]$SetupConfigurationPath
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'CompanionPublication.ps1')
$writeFeed = {
    & (Join-Path $PSScriptRoot 'Write-CompanionReleaseFeed.ps1') -SignedRelease $SignedRelease -Installer $Installer -FeedDirectory $FeedDirectory -Channel $Channel -PublisherSha256 $PublisherSha256
}
Invoke-CompanionPublication -SignedRelease $SignedRelease -Installer $Installer -Channel $Channel -PublisherSha256 $PublisherSha256 -SetupConfigurationPath $SetupConfigurationPath -WriteFeed $writeFeed
