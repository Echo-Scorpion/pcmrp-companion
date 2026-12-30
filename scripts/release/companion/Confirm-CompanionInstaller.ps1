# Verify the actual NSIS contents. Tauri restores the unsigned Cargo build output after bundling.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Setup,
    [Parameter(Mandatory)][string]$SignedWorker,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [Parameter(Mandatory)][string]$Version,
    [string]$OfflinePackSha256,
    [Parameter(Mandatory)][string]$PublisherThumbprint
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot 'ReleaseAuthenticode.ps1')
. (Join-Path $PSScriptRoot 'ReleaseLanguagePack.ps1')
$signer=Get-Item -LiteralPath "Cert:\CurrentUser\My\$PublisherThumbprint"
$pin=Get-CompanionCertificatePin $signer
$output=[IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDirectory)).FullName
$name=Get-CompanionInstallerName $Version
if (Test-Path -LiteralPath (Join-Path $output $name)) { throw 'Choose an unused release output directory.' }
$extract=Join-Path $output 'verified-members'
if (Test-Path -LiteralPath $extract) { throw 'Use a fresh installer verification directory.' }
$size=(Get-Item -LiteralPath $Setup).Length
if ($size -lt 1 -or $size -gt 1073741824) { throw 'Installer exceeds the supported delivery size.' }
$sevenZip=Join-Path $env:ProgramFiles '7-Zip/7z.exe'
$enrollmentFiles=@('Open-Companion.ps1','Start-Desktop.ps1','ReleaseManifest.ps1','ReleaseAuthenticode.ps1')
$selection=@('PCMRP-Companion.exe','CompanionUpdate.ps1','CompanionTask.b64') + @($enrollmentFiles | ForEach-Object { 'workstation\'+$_ })
$selection+='translation\*'
& $sevenZip x $Setup "-o$extract" @selection -y | Out-Null
if ($LASTEXITCODE) { throw 'Could not extract the signed desktop and updater.' }
Assert-CompanionInstalledLanguagePack $extract $OfflinePackSha256 $pin
$binary=Join-Path $extract 'PCMRP-Companion.exe'
$worker=Join-Path $extract 'CompanionUpdate.ps1'
Assert-CompanionReleaseFile $worker (Get-FileHash -LiteralPath $SignedWorker).Hash
$taskHost=Join-Path $extract 'CompanionTask.exe'
[IO.File]::WriteAllBytes($taskHost,[Convert]::FromBase64String([IO.File]::ReadAllText((Join-Path $extract 'CompanionTask.b64'))))
Assert-CompanionReleaseFile $taskHost (Get-CompanionTaskHostDigest $worker)
Assert-CompanionReleaseFile $taskHost (Get-FileHash -LiteralPath (Join-Path (Split-Path -Parent $SignedWorker) 'CompanionTask.exe')).Hash
$enrollmentDirectory=Join-Path (Split-Path -Parent $SignedWorker) 'workstation'
foreach ($member in $enrollmentFiles) {
    $expected=Join-Path $enrollmentDirectory $member
    $packaged=Join-Path (Join-Path $extract 'workstation') $member
    Assert-CompanionReleaseFile $packaged (Get-FileHash -LiteralPath $expected).Hash
    Assert-CompanionAuthenticode $packaged $pin
}
$info=(Get-Item -LiteralPath $binary).VersionInfo
if ($info.ProductName -cne 'PCMRP Companion' -or $info.ProductVersion -cne $Version) { throw 'Windows binary identity differs from the installer version.' }
foreach ($artifact in @($Setup,$binary,$worker,$taskHost)) {
    Assert-CompanionAuthenticode $artifact $pin
}
[IO.File]::Copy($Setup,(Join-Path $output $name))
[IO.File]::WriteAllBytes((Join-Path $output 'publisher.cer'),$signer.RawData)
$receipt=[ordered]@{version=$Version;installer=$name;installerBytes=(Get-Item -LiteralPath $Setup).Length;installerSha256=(Get-FileHash -LiteralPath $Setup).Hash;
    executableSha256=(Get-FileHash -LiteralPath $binary).Hash;updaterSha256=(Get-FileHash -LiteralPath $worker).Hash;publisherSha256=$pin}
if ($OfflinePackSha256) { $receipt['offlinePackSha256']=$OfflinePackSha256.ToLowerInvariant() }
[IO.File]::WriteAllText((Join-Path $output 'desktop.json'),($receipt|ConvertTo-Json))
$receipt|ConvertTo-Json
