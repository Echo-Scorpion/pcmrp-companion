# Build the install-owned workstation enrollment entry and all the code it can invoke.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{40}$')][string]$PublisherThumbprint
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot 'ReleaseAuthenticode.ps1')
$signer=Get-Item -LiteralPath "Cert:\CurrentUser\My\$PublisherThumbprint"
$pin=Get-CompanionCertificatePin $signer
$dir=[IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDirectory)).FullName
$files=[ordered]@{
    'Start-Desktop.ps1'=(Join-Path $PSScriptRoot '../../probes/policy-service/Start-PilotDesktop.ps1')
    'ReleaseManifest.ps1'=(Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
    'ReleaseAuthenticode.ps1'=(Join-Path $PSScriptRoot 'ReleaseAuthenticode.ps1')
}
foreach ($item in $files.GetEnumerator()) {
    $destination=Join-Path $dir $item.Key
    Copy-Item -LiteralPath $item.Value -Destination $destination -Force
    $null=Set-AuthenticodeSignature -FilePath $destination -Certificate $signer -HashAlgorithm SHA256
    Assert-CompanionAuthenticode $destination $pin
}
$template=[IO.File]::ReadAllText((Join-Path $PSScriptRoot 'Open-InstalledCompanion.template.ps1')).Replace('__PUBLISHER__',$pin)
foreach ($member in @{'__LAUNCHER__'='Start-Desktop.ps1';'__MANIFEST__'='ReleaseManifest.ps1';'__AUTHENTICODE__'='ReleaseAuthenticode.ps1'}.GetEnumerator()) {
    $template=$template.Replace($member.Key,(Get-FileHash -LiteralPath (Join-Path $dir $member.Value)).Hash)
}
$entry=Join-Path $dir 'Open-Companion.ps1'
[IO.File]::WriteAllText($entry,$template,[Text.UTF8Encoding]::new($true))
$null=Set-AuthenticodeSignature -FilePath $entry -Certificate $signer -HashAlgorithm SHA256
Assert-CompanionAuthenticode $entry $pin
