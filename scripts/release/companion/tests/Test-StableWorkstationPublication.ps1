#requires -Version 5.1
# Creates tiny signed installers and local feeds. Nothing in this test installs an app.
[CmdletBinding()]
param(
    [string]$MakeNsis = (Join-Path $env:LOCALAPPDATA 'tauri\NSIS\makensis.exe'),
    [string]$SevenZip = (Join-Path $env:ProgramFiles '7-Zip\7z.exe')
)
$ErrorActionPreference = 'Stop'
$releaseTools = Split-Path -Parent $PSScriptRoot
. (Join-Path $releaseTools 'ReleaseManifest.ps1')
. (Join-Path $releaseTools 'ReleaseAuthenticode.ps1')
Add-Type -AssemblyName System.Security

function Write-FixtureManifest($Payload, [string]$File) {
    $body = [Text.Encoding]::UTF8.GetBytes(($Payload | ConvertTo-Json -Compress))
    $cms = [Security.Cryptography.Pkcs.SignedCms]::new([Security.Cryptography.Pkcs.ContentInfo]::new($body))
    $identity = [Security.Cryptography.Pkcs.CmsSigner]::new($signer)
    $identity.DigestAlgorithm = [Security.Cryptography.Oid]::new('2.16.840.1.101.3.4.2.1')
    $identity.IncludeOption = 'EndCertOnly'
    $cms.ComputeSignature($identity, $true)
    [IO.File]::WriteAllText($File, (@{signedRelease=[Convert]::ToBase64String($cms.Encode())} | ConvertTo-Json -Compress))
}

function New-FixtureRelease([string]$Version) {
    $dir = [IO.Directory]::CreateDirectory((Join-Path $scratch "source-$Version")).FullName
    $name = Get-CompanionInstallerName $Version
    $installer = Join-Path $dir $name
    $desktop = Join-Path $dir 'PCMRP-Companion.exe'
    $class = 'DesktopFixture' + $Version.Replace('.', '_')
    Add-Type -TypeDefinition "public static class $class { public static void Main() {} }" -OutputType WindowsApplication -OutputAssembly $desktop
    $null = Set-AuthenticodeSignature -FilePath $desktop -Certificate $signer -HashAlgorithm SHA256
    $nsi = Join-Path $dir 'fixture.nsi'
    [IO.File]::WriteAllLines($nsi, @('Unicode true', 'Name "Local publication fixture"', "OutFile ""$name""",
        'RequestExecutionLevel user', 'Section', 'File "PCMRP-Companion.exe"', 'SectionEnd'))
    & $MakeNsis /V2 $nsi | Out-Null
    if ($LASTEXITCODE) { throw 'Could not build the tiny installation fixture.' }
    $null = Set-AuthenticodeSignature -FilePath $installer -Certificate $signer -HashAlgorithm SHA256
    $body = [ordered]@{schema='pcmrp-companion-windows-x64-1';version=$Version;channel='stable';
        installerBytes=(Get-Item -LiteralPath $installer).Length;installerSha256=(Get-FileHash -LiteralPath $installer).Hash;
        executableSha256=(Get-FileHash -LiteralPath $desktop).Hash;backendSha256=('A'*64);backendManifestSha256=('B'*64)}
    $manifest = Join-Path $dir 'stable.json'
    Write-FixtureManifest $body $manifest
    [pscustomobject]@{Installer=$installer; Manifest=$manifest; Body=$body}
}

function Invoke-FixturePublication($Release, [string]$Channel='stable', [string]$Config=$configPath) {
    $params = @{SignedRelease=$Release.Manifest;Installer=$Release.Installer;FeedDirectory=$feed;
        Channel=$Channel;PublisherSha256=$pin;SetupConfigurationPath=$Config}
    (& (Join-Path $releaseTools 'Publish-CompanionRelease.ps1') @params | Out-String) | ConvertFrom-Json
}

function Assert-Rejected([string]$Scenario, [scriptblock]$Action) {
    try { $null = & $Action }
    catch { return }
    throw "Expected publication to fail: $Scenario"
}

function Start-FixtureFeed($Release) {
    Start-Job -ArgumentList $tls.Thumbprint,$pointer,$Release.Installer,$portFile -ScriptBlock {
        param($Thumbprint,$Pointer,$Installer,$PortFile)
        $ErrorActionPreference = 'Stop'
        $cert = Get-Item -LiteralPath ("Cert:\CurrentUser\My\"+$Thumbprint)
        $listener = [Net.Sockets.TcpListener]::new([Net.IPAddress]::Loopback, 0)
        $listener.Start()
        try {
            [IO.File]::WriteAllText($PortFile+'.tmp', $listener.LocalEndpoint.Port)
            [IO.File]::Move($PortFile+'.tmp', $PortFile)
            while ($true) {
                if (!$listener.Pending()) { Start-Sleep -Milliseconds 30; continue }
                $client = $listener.AcceptTcpClient()
                $client.ReceiveTimeout = $client.SendTimeout = 5000
                $stream = [Net.Security.SslStream]::new($client.GetStream())
                try {
                    $stream.AuthenticateAsServer($cert, $false, [Security.Authentication.SslProtocols]::Tls12, $false)
                    $reader = [IO.StreamReader]::new($stream, [Text.Encoding]::ASCII, $false, 1024, $true)
                    try {
                        $url = $reader.ReadLine().Split(' ')[1]
                        while ($reader.ReadLine()) {}
                    } finally { $reader.Dispose() }
                    if ($url -ceq '/stable/current.json') { $path = $Pointer }
                    elseif ($url -ceq ('/stable/'+[IO.Path]::GetFileName($Installer))) { $path = $Installer }
                    else { throw "Unexpected fixture request $url" }
                    $body = [IO.File]::ReadAllBytes($path)
                    $header = [Text.Encoding]::ASCII.GetBytes(("HTTP/1.1 200 OK{0}Content-Length: {1}{0}Connection: close{0}{0}" -f "`r`n", $body.Length))
                    $stream.Write($header, 0, $header.Length)
                    $stream.Write($body, 0, $body.Length)
                } finally { $stream.Dispose(); $client.Dispose() }
            }
        } finally { $listener.Stop(); $cert.Dispose() }
    }
}

function Assert-Published($Release, $Receipt) {
    Assert-CompanionAuthenticode $setup $pin
    Assert-CompanionReleaseFile $setup $Receipt.workstationSetupSha256
    $current = Read-CompanionSignedRelease ([IO.File]::ReadAllText($pointer)) $pin 'stable'
    if ($current.version -cne $Release.Body.version -or $Receipt.version -cne $current.version) { throw 'Stable version differs.' }
    $extracted = Join-Path $scratch ('inspect-'+[guid]::NewGuid().ToString('N'))
    & $SevenZip x $setup "-o$extracted" -r 'signed-release.json' 'DesktopInstaller.exe' -y | Out-Null
    if ($LASTEXITCODE) { throw 'Could not inspect published Setup.exe.' }
    $inside = @(Get-ChildItem -LiteralPath $extracted -Filter 'signed-release.json' -Recurse -File)
    $desktop = @(Get-ChildItem -LiteralPath $extracted -Filter 'DesktopInstaller.exe' -Recurse -File)
    if ($inside.Count -ne 1 -or $desktop.Count -ne 1) { throw 'Unexpected Setup.exe contents.' }
    Assert-CompanionReleaseFile $inside[0].FullName (Get-FileHash -LiteralPath $pointer).Hash
    Assert-CompanionReleaseFile $desktop[0].FullName $Release.Body.installerSha256 $Release.Body.installerBytes
}

$tempRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
$id = [guid]::NewGuid().ToString('N')
$scratch = [IO.Directory]::CreateDirectory((Join-Path $tempRoot "Companion-PublishTest-$id")).FullName
$signer = $null
$tls = $null
$server = $null
$recoveryJob = $null
try {
    $signer = New-SelfSignedCertificate -Type CodeSigningCert -Subject "CN=Companion publication fixture $id" -CertStoreLocation Cert:\CurrentUser\My -KeyExportPolicy NonExportable
    $pin = Get-CompanionCertificatePin $signer
    $tls = New-SelfSignedCertificate -Subject 'CN=PCMRP Companion TLS' -CertStoreLocation Cert:\CurrentUser\My -KeyExportPolicy NonExportable -NotAfter (Get-Date).AddDays(2) -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.1','2.5.29.17={text}IPAddress=192.168.255.254&IPAddress=127.0.0.1')
    $public = Join-Path $scratch 'server.cer'
    [IO.File]::WriteAllBytes($public, $tls.RawData)
    $authority = Join-Path $scratch 'authority.json'
    $connection = @{schema='companion-desktop-1'; synthetic=$false; port=18449; serverAddress='192.168.255.254';
        instanceId=([guid]$id).ToString('D'); vmAccount='TESTSERVER\employee';
        certificate=@{file='server.cer';sha256=(Get-FileHash -LiteralPath $public).Hash};
        executable=@{file='PCMRP-Companion.exe';sha256=('C'*64)}}
    [IO.File]::WriteAllText($authority, ($connection | ConvertTo-Json -Depth 4))
    $feed = [IO.Directory]::CreateDirectory((Join-Path $scratch 'feed')).FullName
    $share = [IO.Directory]::CreateDirectory((Join-Path $scratch 'Installers')).FullName
    $releases = [IO.Directory]::CreateDirectory((Join-Path $scratch 'Releases')).FullName
    $configPath = Join-Path $scratch 'workstation.json'
    $config = [ordered]@{InstallersDirectory=$share;ReleasesDirectory=$releases;AuthorityManifest=$authority;
        AuthoritySha256=(Get-FileHash -LiteralPath $authority).Hash; PublisherSha256=$pin; MakeNsis=$MakeNsis; SevenZip=$SevenZip}
    [IO.File]::WriteAllText($configPath, ($config|ConvertTo-Json))
    $setup = Join-Path $share 'Setup.exe'
    $pointer = Join-Path $feed 'stable\current.json'
    $first = New-FixtureRelease '1.0.9'
    $next = New-FixtureRelease '1.0.10'
    $candidate = @{Manifest=(Join-Path $scratch 'candidate.json'); Installer=$next.Installer}
    $next.Body.channel = 'candidate'
    Write-FixtureManifest $next.Body $candidate.Manifest
    $next.Body.channel = 'stable'
    $missingConfig = Join-Path $scratch 'unconfigured-publisher.json'

    $null = Invoke-FixturePublication $candidate candidate $missingConfig
    if (Test-Path -LiteralPath $setup) { throw 'A candidate created shared Setup.exe.' }
    Assert-Rejected 'missing stable configuration' { Invoke-FixturePublication $first stable $missingConfig }
    if (Test-Path -LiteralPath $pointer) { throw 'Stable was published without workstation configuration.' }

    $initial = Invoke-FixturePublication $first
    Assert-Published $first $initial
    $original = $initial.workstationSetupSha256
    $mtime = [IO.File]::GetLastWriteTimeUtc($setup)
    $repeat = Invoke-FixturePublication $first
    $null = Invoke-FixturePublication $candidate candidate $missingConfig
    if ($repeat.workstationSetupSha256 -cne $original -or [IO.File]::GetLastWriteTimeUtc($setup) -ne $mtime) {
        throw 'Repeat stable or candidate publication changed the current shared installer.'
    }

    $invalid = Join-Path $scratch 'invalid-config.json'
    $config.AuthoritySha256 = '0'*64
    [IO.File]::WriteAllText($invalid, ($config|ConvertTo-Json))
    Assert-Rejected 'tampered enrollment authority' { Invoke-FixturePublication $next stable $invalid }
    Assert-CompanionReleaseFile $setup $original
    Assert-CompanionReleaseFile $pointer (Get-FileHash -LiteralPath $first.Manifest).Hash

    $wrong = @{Installer=$first.Installer;Manifest=$next.Manifest}
    Assert-Rejected 'installer mismatches signed release' { Invoke-FixturePublication $wrong }
    Assert-CompanionReleaseFile $setup $original

    $lock = [IO.File]::Open($setup, 'Open', 'Read', 'Read')
    try { Assert-Rejected 'busy shared installer' { Invoke-FixturePublication $next } }
    finally { $lock.Dispose() }
    Assert-CompanionReleaseFile $setup $original
    $promoted = Invoke-FixturePublication $next
    Assert-Published $next $promoted
    Assert-Rejected 'older version' { Invoke-FixturePublication $first }
    Assert-CompanionReleaseFile $setup $promoted.workstationSetupSha256

    $conflict = @{Manifest=(Join-Path $scratch 'conflicting.json');Installer=$next.Installer}
    $next.Body.backendManifestSha256 = 'E'*64
    Write-FixtureManifest $next.Body $conflict.Manifest
    Assert-Rejected 'conflicting same-version backend binding' { Invoke-FixturePublication $conflict }
    Assert-CompanionReleaseFile $setup $promoted.workstationSetupSha256
    $archive = Join-Path $releases '1.0.10\Workstation Setup\Setup.exe'
    Assert-CompanionReleaseFile $archive $promoted.workstationSetupSha256
    [IO.File]::Delete($setup)
    $repaired = Invoke-FixturePublication $next
    Assert-Published $next $repaired
    if ($repaired.workstationSetupSha256 -cne $promoted.workstationSetupSha256) { throw 'Repair did not use the released signed copy.' }

    [IO.File]::Delete($archive)
    $null = Invoke-FixturePublication $next
    Assert-CompanionReleaseFile $archive $promoted.workstationSetupSha256
    $damaged = [IO.File]::ReadAllBytes($setup)
    $middle = [int][Math]::Floor($damaged.Length/2)
    $damaged[$middle] = $damaged[$middle] -bxor 1
    [IO.File]::WriteAllBytes($setup, $damaged)
    $null = Invoke-FixturePublication $next
    Assert-CompanionReleaseFile $setup $promoted.workstationSetupSha256

    $foreign = Get-Content -Raw -LiteralPath $configPath | ConvertFrom-Json
    $foreign.AuthoritySha256 = (Get-FileHash -LiteralPath $authority).Hash
    $foreign.InstallersDirectory = [IO.Directory]::CreateDirectory((Join-Path $scratch 'unmanaged')).FullName
    $foreign.ReleasesDirectory = [IO.Directory]::CreateDirectory((Join-Path $scratch 'independent-cache')).FullName
    $foreignSetup = Join-Path $foreign.InstallersDirectory 'Setup.exe'
    [IO.File]::Copy($next.Installer,$foreignSetup)
    $foreignConfig = Join-Path $scratch 'foreign.json'
    [IO.File]::WriteAllText($foreignConfig, ($foreign|ConvertTo-Json))
    Assert-Rejected 'foreign file at an unmanaged destination' { Invoke-FixturePublication $next stable $foreignConfig }
    Assert-CompanionReleaseFile $foreignSetup $next.Body.installerSha256

    $cloud = Join-Path $scratch 'cloud-config.json'
    $config.AuthoritySha256 = (Get-FileHash -LiteralPath $authority).Hash
    $config.RequireCloudSync = $true
    $config.CloudSyncTimeoutSeconds = 1
    [IO.File]::WriteAllText($cloud, ($config|ConvertTo-Json))
    $deliveryReceipt = Join-Path $releases 'stable-workstation-delivery.json'
    $lastAcknowledged = (Get-FileHash -LiteralPath $deliveryReceipt).Hash
    Assert-Rejected 'local-only file cannot confirm cloud publication' { Invoke-FixturePublication $next stable $cloud }
    Assert-CompanionReleaseFile $deliveryReceipt $lastAcknowledged
    Assert-CompanionReleaseFile $setup $promoted.workstationSetupSha256

    $portFile = Join-Path $scratch 'feed-port'
    $server = Start-FixtureFeed $next
    $deadline = [datetime]::UtcNow.AddSeconds(15)
    while (![IO.File]::Exists($portFile) -and [datetime]::UtcNow -lt $deadline -and $server.State -in 'Running','NotStarted') {
        Start-Sleep -Milliseconds 50
    }
    if (![IO.File]::Exists($portFile)) { Receive-Job $server; throw 'Loopback recovery fixture failed to start.' }
    $config.FeedBase = 'https://127.0.0.1:'+ [IO.File]::ReadAllText($portFile)
    $config.FeedCertificateSha256 = (Get-FileHash -LiteralPath $public).Hash
    $config.RequireCloudSync = $false
    [IO.File]::WriteAllText($configPath, ($config|ConvertTo-Json))
    [IO.File]::Delete($setup)
    $reconcile = Join-Path $releaseTools 'Sync-CompanionStableSetup.ps1'
    $restored = & $reconcile -SetupConfigurationPath $configPath
    if ($restored.status -cne 'Verified' -or $restored.setupSha256 -cne $promoted.workstationSetupSha256) { throw 'Scheduled recovery did not restore the published bytes.' }
    Assert-CompanionReleaseFile $setup $promoted.workstationSetupSha256
    $unchanged = & $reconcile -SetupConfigurationPath $configPath
    if ($unchanged.status -cne 'Current' -or $unchanged.setupSha256 -cne $restored.setupSha256) { throw 'An unchanged release did not use the acknowledged receipt.' }

    $started = Join-Path $scratch 'verification-started'
    $recoveryJob = Start-Job -ArgumentList $reconcile,$configPath,$started -ScriptBlock {
        param($Script,$Configuration,$Started)
        $ErrorActionPreference = 'Stop'
        [IO.File]::WriteAllText($Started,'ready')
        & $Script -SetupConfigurationPath $Configuration -Verify
    }
    $deadline = [datetime]::UtcNow.AddSeconds(15)
    while (![IO.File]::Exists($started) -and [datetime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 50 }
    if (![IO.File]::Exists($started)) { throw 'Concurrent recovery process failed to start.' }
    Assert-Rejected 'stale publisher overlapping scheduled verification' { Invoke-FixturePublication $first }
    if (!(Wait-Job $recoveryJob -Timeout 60)) { throw 'Overlapping publishers timed out.' }
    $verified = Receive-Job $recoveryJob -ErrorAction Stop
    if ($verified.status -cne 'Verified' -or $verified.setupSha256 -cne $promoted.workstationSetupSha256) { throw 'Concurrent verification lost the latest release.' }
    Assert-CompanionReleaseFile $setup $promoted.workstationSetupSha256
    Assert-CompanionReleaseFile $pointer (Get-FileHash -LiteralPath $next.Manifest).Hash
    'PASS: stable promotion, candidate isolation, repeat, invalid inputs, interrupted delivery, downgrade, exact repair, cloud acknowledgement, scheduled recovery and concurrent publication'
} finally {
    if ($null -ne $recoveryJob) { Stop-Job $recoveryJob; Remove-Job $recoveryJob }
    if ($null -ne $server) { Stop-Job $server; Remove-Job $server }
    foreach ($cert in @($tls,$signer)) {
        if ($null -ne $cert) {
            Remove-Item -LiteralPath ("Cert:\CurrentUser\My\"+$cert.Thumbprint) -DeleteKey
            $cert.Dispose()
        }
    }
    $resolved = (Get-Item -LiteralPath $scratch).FullName
    if ((Split-Path -Parent $resolved) -cne $tempRoot -or (Split-Path -Leaf $resolved) -cne "Companion-PublishTest-$id") {
        throw 'Unexpected test directory during cleanup.'
    }
    Remove-Item -LiteralPath $resolved -Recurse -Force
}
