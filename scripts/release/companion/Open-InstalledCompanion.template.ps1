#requires -Version 5.1
param(
    [Parameter(Mandatory)][string]$KitDirectory,
    [ValidateSet('CheckOnly','Launch','Worker')][string]$Mode='Worker',
    [ValidateSet('default','software')][string]$Rendering='default'
)
$ErrorActionPreference='Stop'
foreach ($module in @('Microsoft.PowerShell.Management','Microsoft.PowerShell.Utility','Microsoft.PowerShell.Security')) {
    Import-Module "$PSHOME\Modules\$module\$module.psd1" -ErrorAction Stop
}
$publisher='__PUBLISHER__'
# These three scripts are local NSIS resources. The kit supplies only signed connection data.
foreach ($member in @{
    'Start-Desktop.ps1'='__LAUNCHER__'
    'ReleaseManifest.ps1'='__MANIFEST__'
    'ReleaseAuthenticode.ps1'='__AUTHENTICODE__'
}.GetEnumerator()) {
    $file=Get-Item -Force -LiteralPath (Join-Path $PSScriptRoot $member.Key)
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        (Get-FileHash -LiteralPath $file.FullName).Hash -cne $member.Value) { throw 'The installed enrollment helper has changed.' }
}
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
$kit=(Get-Item -LiteralPath $KitDirectory -Force).FullName
$file=Get-Item -LiteralPath (Join-Path $kit 'signed-enrollment.json') -Force
if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Length -gt 65536) {
    throw 'Invalid signed enrollment data.'
}
$approval=Read-CompanionSignedPayload ([IO.File]::ReadAllText($file.FullName)) $publisher
if ($approval.schema -cne 'pcmrp-companion-workstation-enrollment-1' -or $approval.connectionSha256 -cnotmatch '^[0-9A-F]{64}$') {
    throw 'A signed Companion workstation enrollment is required.'
}
& (Join-Path $PSScriptRoot 'Start-Desktop.ps1') -Mode $Mode -Profile companion -Rendering $Rendering -InstalledCompanionPublisher $publisher -InstalledKitDirectory $kit -ManifestPath (Join-Path $kit 'package.json') -ExpectedManifestSha256 $approval.connectionSha256 -WrapperPath $PSCommandPath
