#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$DesktopDirectory,
    [Parameter(Mandatory)][string]$SignedRelease,
    [Parameter(Mandatory)][ValidateSet('candidate','stable')][string]$Channel,
    [Parameter(Mandatory)][string]$AuthorityManifest,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-F]{64}$')][string]$AuthoritySha256,
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{40}$')][string]$PublisherThumbprint,
    [Parameter(Mandatory)][string]$OutputDirectory
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot 'ReleaseAuthenticode.ps1')
$signer=Get-Item -LiteralPath "Cert:\CurrentUser\My\$PublisherThumbprint"
$pin=Get-CompanionCertificatePin $signer
$release=Read-CompanionSignedRelease ([IO.File]::ReadAllText($SignedRelease)) $pin $Channel
$setupName=Get-CompanionInstallerName $release.version
$setup=Join-Path $DesktopDirectory $setupName
Assert-CompanionReleaseFile $setup $release.installerSha256 $release.installerBytes
Assert-CompanionAuthenticode $setup $pin
Assert-CompanionReleaseFile $AuthorityManifest $AuthoritySha256
$connection=Get-Content -Raw -LiteralPath $AuthorityManifest | ConvertFrom-Json
if ($connection.schema -cne 'companion-desktop-1' -or $connection.synthetic -ne $false -or
    $connection.executable.file -cne 'PCMRP-Companion.exe' -or $connection.certificate.file -cne 'server.cer') { throw 'Expected an approved Companion enrollment.' }
$certificate=Join-Path (Split-Path -Parent $AuthorityManifest) $connection.certificate.file
Assert-CompanionReleaseFile $certificate $connection.certificate.sha256
$dir=[IO.Path]::GetFullPath($OutputDirectory)
$archive=$dir+'.zip'
if ((Test-Path -LiteralPath $dir) -or (Test-Path -LiteralPath $archive)) { throw 'Supply an unused workstation kit location.' }
$null=[IO.Directory]::CreateDirectory($dir)
Copy-Item -LiteralPath $setup,$certificate -Destination $dir
Copy-Item -LiteralPath $SignedRelease -Destination (Join-Path $dir 'signed-release.json')
[IO.File]::WriteAllBytes((Join-Path $dir 'publisher.cer'),$signer.RawData)
$connection.executable.sha256=$release.executableSha256
[IO.File]::WriteAllText((Join-Path $dir 'package.json'),($connection|ConvertTo-Json -Depth 8),[Text.UTF8Encoding]::new($false))
$approved=[ordered]@{schema='pcmrp-companion-workstation-enrollment-1';connectionSha256=(Get-FileHash -LiteralPath (Join-Path $dir 'package.json')).Hash}
$bytes=[Text.Encoding]::UTF8.GetBytes(($approved|ConvertTo-Json -Compress))
$cms=[Security.Cryptography.Pkcs.SignedCms]::new([Security.Cryptography.Pkcs.ContentInfo]::new($bytes))
$identity=[Security.Cryptography.Pkcs.CmsSigner]::new($signer)
$identity.IncludeOption=[Security.Cryptography.X509Certificates.X509IncludeOption]::EndCertOnly
$identity.DigestAlgorithm=[Security.Cryptography.Oid]::new('2.16.840.1.101.3.4.2.1')
$cms.ComputeSignature($identity)
$envelope=@{signedRelease=[Convert]::ToBase64String($cms.Encode())}|ConvertTo-Json -Compress
$check=Read-CompanionSignedPayload $envelope $pin
if ($check.schema -cne $approved.schema -or $check.connectionSha256 -cne $approved.connectionSha256) { throw 'Signed connection data differs.' }
[IO.File]::WriteAllText((Join-Path $dir 'signed-enrollment.json'),$envelope,[Text.UTF8Encoding]::new($false))
# Only the NSIS-installed entry executes PowerShell. The downloaded folder supplies data.
$launch='$ErrorActionPreference=''Stop''; $r=Get-ItemProperty -LiteralPath ''HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCMRP Companion''; $entry=Join-Path $r.InstallLocation.Trim([char]34) ''workstation\Open-Companion.ps1''; & $entry -KitDirectory $env:PCMRP_WORKSTATION_KIT -Mode '
foreach ($command in @{'Open Companion.cmd'='Worker';'Sign in and open Companion.cmd'='Launch';'Check installation.cmd'='CheckOnly'}.GetEnumerator()) {
    $flags=if ($command.Value -ceq 'Launch') { '' } else { '-NonInteractive ' }
    $line=@('@echo off','setlocal DisableDelayedExpansion','set "PCMRP_WORKSTATION_KIT=%~dp0."',
        ('"%SystemRoot%\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile '+$flags+'-ExecutionPolicy RemoteSigned -Command "'+$launch+$command.Value+'"'),
        'if errorlevel 1 exit /b 1','exit /b 0') -join [Environment]::NewLine
    [IO.File]::WriteAllText((Join-Path $dir $command.Key),$line,[Text.Encoding]::ASCII)
}
$instructions=@(
    "PCMRP Companion $($release.version) | $Channel workstation kit"
    ''
    'Extract the whole ZIP to a local folder. Use your normal Windows account.'
    'Keep your existing Aerial Book Builder installed. This setup adds PCMRP Companion alongside it and updates earlier copies of Companion.'
    "Run $setupName and keep the suggested PCMRP Companion folder. Setup also registers automatic Companion updates."
    'Open Companion.cmd enrolls this computer with the supplied service and uses your existing Windows sign-in.'
    'Check installation.cmd verifies the installed launcher and signed connection data without opening the app.'
    'If your workstation uses a separate server sign-in, use Sign in and open Companion.cmd. Enter your own server account name, then your password in the Windows prompt.'
    'After enrollment you can use the installed Companion shortcut with your saved Windows credential.'
    'Updates check at Windows sign-in and every 15 minutes. Close Companion when finished so Windows can apply a waiting update.'
    'Regular workstations use the stable release channel. Candidate enrollment is an explicit test-workstation setting.'
    ''
    'Switch back during the trial'
    'Open the original aerial-book-builder shortcut on your desktop or Start menu. You can keep both apps open.'
    'Check whether a print or PDF already finished before running it again in the other app. Book history is separate.'
    'To return to the trial, open PCMRP Companion using your enrolled shortcut.'
    'Settings > Users lets authorized employees grant access. Assigning an existing type, adding or removing types, and managing users are separate permissions.'
    'Settings > Printing sets the preferred printer and copies for this workstation.'
    ''
    "Installer SHA-256 $($release.installerSha256)"
    "Company publisher certificate SHA-256 $pin"
)
[IO.File]::WriteAllLines((Join-Path $dir 'Read me first.txt'),$instructions,[Text.UTF8Encoding]::new($false))
Add-Type -AssemblyName System.IO.Compression.FileSystem
[IO.Compression.ZipFile]::CreateFromDirectory($dir,$archive,[IO.Compression.CompressionLevel]::NoCompression,$false)
$zip=[IO.Compression.ZipFile]::OpenRead($archive)
try {
    $expected=@(Get-ChildItem -LiteralPath $dir -File)
    if (Compare-Object @($expected.Name | Sort-Object) @($zip.Entries.FullName | Sort-Object)) { throw 'Workstation kit archive membership differs.' }
    foreach ($member in $zip.Entries) {
        $stream=$member.Open()
        $sha=[Security.Cryptography.SHA256]::Create()
        try { $digest=[BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','') }
        finally { $sha.Dispose(); $stream.Dispose() }
        Assert-CompanionReleaseFile (Join-Path $dir $member.FullName) $digest $member.Length
    }
} finally { $zip.Dispose() }
[pscustomobject]@{version=$release.version;channel=$Channel;archive=$archive;kitSha256=(Get-FileHash -LiteralPath $archive).Hash;verifiedMembers=$expected.Count}
