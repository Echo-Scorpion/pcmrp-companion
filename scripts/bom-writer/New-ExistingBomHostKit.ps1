#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$TestedBinaries,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-F]{64}$')][string]$WriterSha256,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-F]{64}$')][string]$RelaySha256,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{40}$')][string]$PublisherThumbprint,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../release/companion/ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot '../release/companion/ReleaseAuthenticode.ps1')
$signer=Get-Item -LiteralPath "Cert:\CurrentUser\My\$PublisherThumbprint"
$pin=Get-CompanionCertificatePin $signer
if (Test-Path -LiteralPath $OutputDirectory) {throw 'Use an unused host kit directory.'}
$hashes=[ordered]@{'Pcmrp.BomWriter.exe'=$WriterSha256;'Pcmrp.BomRelay.exe'=$RelaySha256;'vfpoledb.dll'='6C246C39A0DE062C6E238B788B050B226B8B1E03EDFD834C9010F3A1E5727BD5'}
foreach($leaf in $hashes.Keys){
    $from=Join-Path $TestedBinaries $leaf
    Assert-CompanionReleaseFile $from $hashes[$leaf]
    if ($leaf.EndsWith('.exe')){Assert-CompanionAuthenticode $from $pin}
}
$null=New-Item -ItemType Directory -Path $OutputDirectory
$binaryDirectory=[IO.Directory]::CreateDirectory((Join-Path $OutputDirectory 'binary')).FullName
foreach($leaf in $hashes.Keys) {
    $to=Join-Path $binaryDirectory $leaf
    [IO.File]::Copy((Join-Path $TestedBinaries $leaf),$to,$false)
    Assert-CompanionReleaseFile $to $hashes[$leaf]
}
$scripts=Split-Path -Parent $PSScriptRoot
$members=@(
    'bom-writer/Install-ExistingBomRelay.ps1','bom-writer/Set-ExistingBomReleaseWindow.ps1',
    'bom-writer/Backup-ExistingBomRelease.ps1','bom-writer/ExistingBomHost.ps1','bom-writer/ProductionRelease.md',
    'bom-relay/Set-CompanionBomPeer.ps1','bom-relay/BomPeerIdentity.ps1','probes/policy-service/HostPackage.ps1',
    'probes/policy-service/HostSecurity.ps1','release/companion/ReleaseManifest.ps1','release/companion/ReleaseAuthenticode.ps1'
)
foreach($member in $members){
    $to=Join-Path $OutputDirectory ('scripts/'+$member)
    $null=[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($to))
    [IO.File]::Copy((Join-Path $scripts $member),$to,$false)
    if($member.EndsWith('.ps1')){
        $null=Set-AuthenticodeSignature -LiteralPath $to -Certificate $signer -HashAlgorithm SHA256
        Assert-CompanionAuthenticode $to $pin
    }
}
$items=@(Get-ChildItem -LiteralPath $OutputDirectory -Recurse -File | Sort-Object FullName | ForEach-Object {
    [ordered]@{file=$_.FullName.Substring(([IO.Path]::GetFullPath($OutputDirectory).TrimEnd('\')).Length+1).Replace('\','/');sha256=(Get-FileHash -LiteralPath $_.FullName).Hash;bytes=$_.Length}
})
$manifest=[ordered]@{schema='companion-existing-bom-host-kit-1';files=$items}
$bytes=[Text.Encoding]::UTF8.GetBytes(($manifest|ConvertTo-Json -Depth 5 -Compress))
$cms=[Security.Cryptography.Pkcs.SignedCms]::new([Security.Cryptography.Pkcs.ContentInfo]::new($bytes))
$identity=[Security.Cryptography.Pkcs.CmsSigner]::new($signer)
$identity.IncludeOption=[Security.Cryptography.X509Certificates.X509IncludeOption]::EndCertOnly
$identity.DigestAlgorithm=[Security.Cryptography.Oid]::new('2.16.840.1.101.3.4.2.1')
$cms.ComputeSignature($identity)
$envelope=@{signedRelease=[Convert]::ToBase64String($cms.Encode())}|ConvertTo-Json -Compress
$actual=Read-CompanionSignedPayload $envelope $pin
if ($actual.schema -cne $manifest.schema -or $actual.files.Count -ne $items.Count){throw 'Kit signature readback failed.'}
foreach($item in $actual.files){Assert-CompanionReleaseFile (Join-Path $OutputDirectory $item.file) $item.sha256 $item.bytes}
$envelopePath=Join-Path $OutputDirectory 'signed-host-kit.json'
[IO.File]::WriteAllText($envelopePath,$envelope,[Text.UTF8Encoding]::new($false))
[pscustomobject]@{path=$OutputDirectory;publisher=$pin;files=$items.Count;signed_manifest_sha256=(Get-FileHash -LiteralPath $envelopePath).Hash}
