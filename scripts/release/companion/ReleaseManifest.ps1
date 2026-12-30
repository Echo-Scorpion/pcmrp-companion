# Shared by the workstation and the release publisher. CMS signs the exact UTF-8 bytes.
function Get-CompanionCertificatePin($Certificate) {
    $algorithm = [Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($algorithm.ComputeHash($Certificate.RawData)).Replace('-', '') }
    finally { $algorithm.Dispose() }
}

function Read-CompanionSignedPayload([string]$Envelope, [string]$Publisher) {
    $ErrorActionPreference = 'Stop'
    if ($Envelope.Length -gt 65536 -or $Publisher -cnotmatch '^[A-F0-9]{64}$') { throw 'Invalid release envelope or publisher.' }
    Add-Type -AssemblyName System.Security
    $outer = $Envelope | ConvertFrom-Json
    if ($outer.signedRelease -isnot [string]) { throw 'Missing signed release.' }
    $cms = New-Object Security.Cryptography.Pkcs.SignedCms
    $cms.Decode([Convert]::FromBase64String($outer.signedRelease))
    if ($cms.SignerInfos.Count -ne 1) { throw 'Expected one release signer.' }
    $signer = $cms.SignerInfos[0]
    if ($signer.DigestAlgorithm.Value -ne '2.16.840.1.101.3.4.2.1' -or
        (Get-CompanionCertificatePin $signer.Certificate) -cne $Publisher) { throw 'Unrecognized release signer.' }
    $cms.CheckSignature($true)
    $now = [DateTime]::UtcNow
    if ($now -lt $signer.Certificate.NotBefore.ToUniversalTime() -or $now -gt $signer.Certificate.NotAfter.ToUniversalTime()) { throw 'Release signer is outside its validity period.' }
    return [Text.UTF8Encoding]::new($false, $true).GetString($cms.ContentInfo.Content) | ConvertFrom-Json
}

function Read-CompanionSignedRelease([string]$Envelope, [string]$Publisher, [string]$Channel) {
    $release = Read-CompanionSignedPayload $Envelope $Publisher
    if ($release.schema -cne 'pcmrp-companion-windows-x64-1' -or $release.channel -cne $Channel -or
        $release.version -isnot [string] -or $release.version -cnotmatch '^(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})\.(0|[1-9]\d{0,3})$' -or
        $release.installerSha256 -cnotmatch '^[A-F0-9]{64}$' -or $release.executableSha256 -cnotmatch '^[A-F0-9]{64}$' -or
        $release.backendSha256 -cnotmatch '^[A-F0-9]{64}$' -or $release.backendManifestSha256 -cnotmatch '^[A-F0-9]{64}$' -or
        ($release.installerBytes -isnot [int] -and $release.installerBytes -isnot [long]) -or
        $release.installerBytes -lt 1 -or $release.installerBytes -gt 1073741824) {
        throw 'The signed release does not match this product, channel or artifact format.'
    }
    return $release
}

function Assert-CompanionReleaseFile([string]$Path, [string]$Sha256, [long]$Length = -1) {
    $file = Get-Item -Force -LiteralPath $Path -ErrorAction Stop
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        ($Length -ge 0 -and $file.Length -ne $Length) -or (Get-FileHash -LiteralPath $file.FullName).Hash -cne $Sha256) {
        throw 'Release file length or SHA-256 differs.'
    }
}

function Get-CompanionInstallerName([string]$Version) { return "PCMRP-Companion-$Version-x64.exe" }

function Get-CompanionTaskHostDigest([string]$SignedWorker) {
    $declared = [regex]::Match([IO.File]::ReadAllText($SignedWorker),'(?m)^\$taskHostHash = ''([A-F0-9]{64})''\r?$')
    if (!$declared.Success) { throw 'The update worker does not declare its scheduled program digest.' }
    return $declared.Groups[1].Value
}

function Assert-CompanionPublicationMatches($Expected,$Actual) {
    foreach ($field in 'channel','version','installerSha256','installerBytes','executableSha256','backendSha256','backendManifestSha256') {
        if ([string]$Expected.$field -cne [string]$Actual.$field) { throw "The published stable release differs in $field." }
    }
}

function Get-CompanionDeliveryReceiptPath($Configuration) {
    Join-Path $Configuration.ReleasesDirectory 'stable-workstation-delivery.json'
}
