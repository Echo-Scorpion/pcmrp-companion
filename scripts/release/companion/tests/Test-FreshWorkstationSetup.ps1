# Build the production desktop and installer in a disposable hosted VM. The VM only sees
# locally generated signing identities and an enrollment addressed to its own private IP.
#requires -Version 5.1
#requires -RunAsAdministrator
[CmdletBinding()]
param([switch]$EmployeeGateway)
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or !$env:RUNNER_TEMP) { throw 'Use a disposable GitHub Windows runner.' }
$release=Split-Path -Parent $PSScriptRoot
. (Join-Path $release 'ReleaseManifest.ps1')
$stage=Join-Path $env:RUNNER_TEMP ('setup-build-'+[guid]::NewGuid().ToString('N'))
$desktop=Join-Path $stage 'desktop'
$null=New-Item -ItemType Directory -Path $stage
$signer=New-SelfSignedCertificate -Type CodeSigningCert -Subject 'CN=Companion workstation setup CI' -CertStoreLocation Cert:\CurrentUser\My -KeyExportPolicy NonExportable -HashAlgorithm SHA256
. (Join-Path $PSScriptRoot 'EmployeeFixtureNetwork.ps1')
$address=if ($EmployeeGateway) { Get-EmployeeFixtureAddress } else { '192.168.255.254' }
$tlsStore=if ($EmployeeGateway) { 'Cert:\LocalMachine\My' } else { 'Cert:\CurrentUser\My' }
$tls=New-SelfSignedCertificate -Subject 'CN=PCMRP Companion TLS' -CertStoreLocation $tlsStore -KeyExportPolicy NonExportable -NotAfter (Get-Date).AddDays(2) -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.1',('2.5.29.17={text}IPAddress='+$address))
$certPath=Join-Path $stage 'server.cer'
[IO.File]::WriteAllBytes($certPath,$tls.RawData)
$certHash=(Get-FileHash -LiteralPath $certPath).Hash
& (Join-Path $release 'Build-CompanionRelease.ps1') -PublisherThumbprint $signer.Thumbprint -FeedBase ([uri]('https://'+$address+'/fixture')) -FeedCertificateSha256 $certHash -OutputDirectory $desktop
$d=Get-Content -Raw -LiteralPath (Join-Path $desktop 'desktop.json') | ConvertFrom-Json
# No backend archive is distributed. The desktop reads these CMS-signed installer fields.
$manifest=@{schema='pcmrp-companion-windows-x64-1';channel='stable';version=$d.version;installerBytes=$d.installerBytes;installerSha256=$d.installerSha256;executableSha256=$d.executableSha256;backendSha256=('A'*64);backendManifestSha256=('B'*64)}
Add-Type -AssemblyName System.Security
$cms=[Security.Cryptography.Pkcs.SignedCms]::new([Security.Cryptography.Pkcs.ContentInfo]::new([Text.Encoding]::UTF8.GetBytes(($manifest|ConvertTo-Json -Compress))))
$identity=[Security.Cryptography.Pkcs.CmsSigner]::new($signer)
$identity.DigestAlgorithm=[Security.Cryptography.Oid]::new('2.16.840.1.101.3.4.2.1')
$identity.IncludeOption=[Security.Cryptography.X509Certificates.X509IncludeOption]::EndCertOnly
$cms.ComputeSignature($identity)
$signed=Join-Path $stage 'signed-release.json'
[IO.File]::WriteAllText($signed,(@{signedRelease=[Convert]::ToBase64String($cms.Encode())}|ConvertTo-Json))
$instance=[guid]::NewGuid().ToString('D')
$connection=@{schema='companion-desktop-1';synthetic=$false;port=18449;serverAddress=$address;instanceId=$instance;vmAccount='TESTSERVER\employee';certificate=@{file='server.cer';sha256=$certHash};executable=@{file='PCMRP-Companion.exe';sha256=$d.executableSha256}}
$authority=Join-Path $stage 'authority.json'
[IO.File]::WriteAllText($authority,($connection|ConvertTo-Json -Depth 4))
$kit=Join-Path $stage 'kit'
& (Join-Path $release 'New-CompanionWorkstationKit.ps1') -DesktopDirectory $desktop -SignedRelease $signed -Channel stable -AuthorityManifest $authority -AuthoritySha256 (Get-FileHash -LiteralPath $authority).Hash -PublisherThumbprint $signer.Thumbprint -OutputDirectory $kit
$setupDir=Join-Path $stage 'one-file'
& (Join-Path $release 'New-CompanionSetup.ps1') -Archive ($kit+'.zip') -ExpectedSha256 (Get-FileHash -LiteralPath ($kit+'.zip')).Hash -PublisherThumbprint $signer.Thumbprint -OutputDirectory $setupDir -MakeNsis (Join-Path ${env:ProgramFiles(x86)} 'NSIS\makensis.exe')
$built=Join-Path $setupDir 'Setup.exe'
$fixture=Join-Path $env:RUNNER_TEMP 'signed-workstation-fixture'
$null=New-Item -ItemType Directory -Path $fixture
Copy-Item -LiteralPath $built -Destination $fixture
$expected=@{instance=$instance;address=$address;certificateSha256=$certHash;tlsThumbprint=$tls.Thumbprint;desktopSha256=$d.executableSha256;version=$d.version;setupSha256=(Get-FileHash -LiteralPath $built).Hash}
[IO.File]::WriteAllText((Join-Path $fixture 'fixture.json'),($expected|ConvertTo-Json))
