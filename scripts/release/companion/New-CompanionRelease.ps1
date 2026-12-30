# Prepare the signed, channel-specific release. The same envelope authenticates the backend ZIP.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$DesktopDirectory,
    [Parameter(Mandatory)][string]$BackendArchive,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-F]{64}$')][string]$ExpectedBackendManifest,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{40}$')][string]$PublisherThumbprint,
    [Parameter(Mandatory)][ValidateSet('candidate','stable')][string]$Channel,
    [Parameter(Mandatory)][string]$OutputFile
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot 'ReleaseAuthenticode.ps1')
Add-Type -AssemblyName System.Security
Add-Type -AssemblyName System.IO.Compression.FileSystem
$signer=Get-Item -LiteralPath "Cert:\CurrentUser\My\$PublisherThumbprint"
$pin=Get-CompanionCertificatePin $signer
$desktop=Get-Content -Raw -LiteralPath (Join-Path $DesktopDirectory 'desktop.json') | ConvertFrom-Json
if ($desktop.publisherSha256 -cne $pin -or $desktop.installer -cne (Get-CompanionInstallerName $desktop.version)) { throw 'Desktop and release signing identities differ.' }
$setup=Join-Path $DesktopDirectory $desktop.installer
Assert-CompanionReleaseFile $setup $desktop.installerSha256 $desktop.installerBytes
Assert-CompanionAuthenticode $setup $pin
$guard=[IO.File]::Open($BackendArchive,'Open','Read','Read')
try {
    . (Join-Path $PSScriptRoot 'BackendArchive.ps1')
    $null=Confirm-CompanionBackendArchive $BackendArchive $ExpectedBackendManifest
    $body=[ordered]@{schema='pcmrp-companion-windows-x64-1';channel=$Channel;version=$desktop.version;
        installerBytes=$desktop.installerBytes;installerSha256=$desktop.installerSha256;executableSha256=$desktop.executableSha256;
        backendSha256=(Get-FileHash -LiteralPath $BackendArchive).Hash;backendManifestSha256=$ExpectedBackendManifest}
} finally { $guard.Dispose() }
$bytes=[Text.Encoding]::UTF8.GetBytes(($body|ConvertTo-Json -Compress))
$cms=[Security.Cryptography.Pkcs.SignedCms]::new([Security.Cryptography.Pkcs.ContentInfo]::new($bytes))
$identity=[Security.Cryptography.Pkcs.CmsSigner]::new($signer)
$identity.IncludeOption=[Security.Cryptography.X509Certificates.X509IncludeOption]::EndCertOnly
$identity.DigestAlgorithm=[Security.Cryptography.Oid]::new('2.16.840.1.101.3.4.2.1')
$cms.ComputeSignature($identity,$true)
$envelope=@{signedRelease=[Convert]::ToBase64String($cms.Encode())}|ConvertTo-Json -Compress
$verified=Read-CompanionSignedRelease $envelope $pin $Channel
if ($verified.backendSha256 -cne $body.backendSha256 -or $verified.installerSha256 -cne $desktop.installerSha256) { throw 'Local release signature verification failed.' }
$stream=[IO.File]::Open($OutputFile,'CreateNew','Write','None')
try { $encoded=[Text.Encoding]::UTF8.GetBytes($envelope); $stream.Write($encoded,0,$encoded.Length); $stream.Flush($true) }
finally { $stream.Dispose() }
$verified|ConvertTo-Json
