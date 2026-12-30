[CmdletBinding()]
param([Parameter(Mandatory)][string]$SignedDirectory)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot '../release/companion/ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot '../release/companion/ReleaseAuthenticode.ps1')

# Only admit artifacts built by the same publisher as the installed desktop.
$desktop = Join-Path $env:LOCALAPPDATA 'PCMRP Companion/PCMRP-Companion.exe'
$signer = (Get-AuthenticodeSignature -LiteralPath $desktop).SignerCertificate
if (-not $signer) { throw 'An enrolled, signed Companion desktop is required.' }
$pin = Get-CompanionCertificatePin $signer
Assert-CompanionAuthenticode $desktop $pin
$source = [IO.Path]::GetFullPath($SignedDirectory)
$binary = 'Companion.Vault.dll'
$manifest = 'Companion.Vault.vcet.config'
$parent = Join-Path $env:ProgramData 'Autodesk/Vault 2027/Extensions'
$target = Join-Path $parent 'UTEM Companion'
$knownManifest = (Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $manifest)).Hash

function Confirm-LocalFolder([string]$Directory) {
    $path = [IO.Path]::GetFullPath($Directory)
    if (-not $path.StartsWith(([IO.Path]::GetPathRoot($env:SystemRoot)),[StringComparison]::OrdinalIgnoreCase)) {
        throw 'Use a local folder on the Windows system volume.'
    }
    while ($path) {
        $item = Get-Item -LiteralPath $path -Force
        if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'The extension cannot be installed from or through a redirected directory.'
        }
        $path = [IO.Path]::GetDirectoryName($path)
    }
}

function Confirm-VaultExtension([string]$Directory) {
    Confirm-LocalFolder $Directory
    foreach ($leaf in @($binary,$manifest)) {
        $file = Get-Item -LiteralPath (Join-Path $Directory $leaf) -Force
        if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Expected an ordinary extension file.' }
    }
    Assert-CompanionAuthenticode (Join-Path $Directory $binary) $pin
    if ((Get-FileHash -LiteralPath (Join-Path $Directory $manifest)).Hash -cne $knownManifest) {
        throw 'The registered Vault extension differs from the reviewed manifest.'
    }
}

$client = Join-Path $env:ProgramFiles 'Autodesk/Vault Client 2027/Explorer'
if (-not (Test-Path -LiteralPath (Join-Path $client 'Autodesk.Connectivity.Explorer.Extensibility.dll') -PathType Leaf)) {
    throw 'Install the Autodesk Vault 2027 desktop client first.'
}
Confirm-LocalFolder $parent
Confirm-VaultExtension $source
if (Test-Path -LiteralPath $target) {
    Confirm-VaultExtension $target
    if ((Get-FileHash -LiteralPath (Join-Path $target $binary)).Hash -cne (Get-FileHash -LiteralPath (Join-Path $source $binary)).Hash) {
        throw 'A different extension is installed. Close Vault and retain the current installation before replacing it.'
    }
    Write-Output 'The same signed Vault extension is already installed.'
    return
}
if (Get-Process -Name 'Connectivity.Vault','Connectivity.VaultPro' -ErrorAction SilentlyContinue) {
    throw 'Close Vault before installing the extension.'
}
# Grant write access on this new folder only to the operator, administrators
# and SYSTEM. Do not alter Autodesk folders or other extension permissions.
$identity = [Security.Principal.WindowsIdentity]::GetCurrent().User
$security = [Security.AccessControl.DirectorySecurity]::new()
$security.SetAccessRuleProtection($true,$false)
$security.SetOwner($identity)
foreach($subject in @($identity,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'),[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544'))) {
    $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($subject,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
}
$security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
    [Security.Principal.SecurityIdentifier]::new('S-1-5-32-545'),'ReadAndExecute','ContainerInherit,ObjectInherit','None','Allow'))
$null = New-Item -ItemType Directory -Path $target
Confirm-LocalFolder $target
Set-Acl -LiteralPath $target -AclObject $security
if (-not (Get-Acl -LiteralPath $target).AreAccessRulesProtected -or @(Get-ChildItem -LiteralPath $target -Force).Count) {
    throw 'Could not prepare the private extension directory.'
}
# Copy the manifest last. Never copy Autodesk binaries or dependencies.
foreach ($leaf in @($binary,$manifest)) {
    $from = Join-Path $source $leaf
    $to = Join-Path $target $leaf
    [IO.File]::Copy($from,$to,$false)
    if ((Get-FileHash -LiteralPath $from).Hash -cne (Get-FileHash -LiteralPath $to).Hash) { throw 'Copy verification failed.' }
}
Confirm-VaultExtension $target
Write-Output 'Installed the signed Vault 2027 metadata browser and verified the installed files.'
