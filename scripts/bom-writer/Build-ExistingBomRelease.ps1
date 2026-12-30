#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[A-Fa-f0-9]{40}$')][string]$PublisherThumbprint,
    [Parameter(Mandatory)][string]$ProviderDll,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot '../release/companion/ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot '../release/companion/ReleaseAuthenticode.ps1')
if (Test-Path -LiteralPath $OutputDirectory) { throw 'Select a new package directory.' }
$signer = Get-Item -LiteralPath "Cert:\CurrentUser\My\$PublisherThumbprint"
if (-not $signer.HasPrivateKey) { throw 'The release publisher has no signing key.' }
$built = & (Join-Path $PSScriptRoot 'Build-PracticeBomWriter.ps1') -ProviderDll $ProviderDll -OutputDirectory $OutputDirectory
$pin = Get-CompanionCertificatePin $signer
$null = Set-AuthenticodeSignature -LiteralPath $built.writer -Certificate $signer -HashAlgorithm SHA256
Assert-CompanionAuthenticode $built.writer $pin
[pscustomobject]@{
    writer=$built.writer
    writer_sha256=(Get-FileHash -LiteralPath $built.writer).Hash
    provider_sha256=$built.provider_sha256
    publisher_sha256=$pin
}
