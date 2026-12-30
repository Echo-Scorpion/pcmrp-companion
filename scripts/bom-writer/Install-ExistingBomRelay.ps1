#requires -Version 4.0
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ExpectedComputerName,
    [Parameter(Mandatory)][string]$SignedPackageDirectory,
    [Parameter(Mandatory)][ValidatePattern('^[A-F0-9]{64}$')][string]$PublisherSha256,
    [Parameter(Mandatory)][ValidatePattern('^[A-F0-9]{64}$')][string]$ServerCertificateSha256,
    [Parameter(Mandatory)][ValidatePattern('^[A-F0-9]{64}$')][string]$PeerCertificateSha256,
    [Parameter(Mandatory)][ipaddress]$BindAddress,
    [Parameter(Mandatory)][ipaddress]$PeerAddress,
    [Parameter(Mandatory)][ValidateRange(1024,65535)][int]$Port
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'ExistingBomHost.ps1')
. (Join-Path $PSScriptRoot '../release/companion/ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot '../release/companion/ReleaseAuthenticode.ps1')
$principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
if ($env:COMPUTERNAME -ne $ExpectedComputerName -or -not [Environment]::Is64BitProcess -or
    -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run elevated on the named data host.' }
foreach ($ip in @($BindAddress,$PeerAddress)) {
    $bytes = $ip.GetAddressBytes()
    if ($ip.AddressFamily -ne 'InterNetwork' -or $bytes[0] -eq 0 -or $bytes[0] -ge 224) { throw 'Expected a single IPv4 unicast endpoint.' }
}
if (-not @(Get-NetIPAddress -AddressFamily IPv4 | Where-Object IPAddress -eq $BindAddress.IPAddressToString).Count -or
    [ipaddress]::IsLoopback($BindAddress) -ne [ipaddress]::IsLoopback($PeerAddress) -or $PeerCertificateSha256 -ceq $ServerCertificateSha256) {
    throw 'Invalid peer/server pairing or bind address.'
}
$service='PCMRPCompanionBomRelease'
$firewall='PCMRPCompanionBomRelease-Peer'
$root=Join-Path $env:ProgramData 'PCMRPCompanionService'
$backend=Join-Path $root 'backend'
$directory=Join-Path $backend 'bom-writer'
$exe=Join-Path $directory 'Pcmrp.BomRelay.exe'
$manifest=Join-Path $backend 'bom-release-production.json'
$settings=Join-Path $backend 'bom-relay.json'
if (Test-Path -LiteralPath $manifest) { throw 'Close the native release window before staging the relay.' }
# Verify the package, endpoint and key before installing anything.
foreach ($leaf in @('Pcmrp.BomRelay.exe','Pcmrp.BomWriter.exe')) {
    $member=Join-Path $SignedPackageDirectory $leaf
    Assert-BomFixedPath $member
    Assert-CompanionAuthenticode $member $PublisherSha256
}
if ((Get-FileHash -LiteralPath (Join-Path $SignedPackageDirectory 'vfpoledb.dll')).Hash -cne '6C246C39A0DE062C6E238B788B050B226B8B1E03EDFD834C9010F3A1E5727BD5') { throw 'Unexpected FoxPro provider.' }
$certs = @(Get-ChildItem Cert:\LocalMachine\My | Where-Object {(Get-CompanionCertificatePin $_) -ceq $ServerCertificateSha256})
if ($certs.Count -ne 1 -or -not $certs[0].HasPrivateKey -or $certs[0].NotAfter -le [DateTime]::Now -or $certs[0].NotBefore -gt [DateTime]::Now -or
    '1.3.6.1.5.5.7.3.1' -notin @($certs[0].EnhancedKeyUsageList.ObjectId)) { throw 'Expected the pinned, current LocalMachine server-authentication certificate.' }
$key = $certs[0].PrivateKey
if ($key -isnot [Security.Cryptography.RSACryptoServiceProvider] -or -not $key.CspKeyContainerInfo.MachineKeyStore -or $key.CspKeyContainerInfo.Exportable) {
    throw 'Expected a dedicated nonexportable machine RSA CSP key for the supported data-host runtime.'
}
$keyLeaf=$key.CspKeyContainerInfo.UniqueKeyContainerName
if ($keyLeaf -notmatch '^[a-z0-9_-]+$') { throw 'Unknown machine key container.' }
$keyPath=Join-Path $env:ProgramData ('Microsoft\Crypto\RSA\MachineKeys\'+$keyLeaf)
Assert-BomFixedPath $keyPath
$svc=Get-CimInstance -ClassName Win32_Service -Filter "Name='$service'"
if ($svc -and ($svc.StartName -ne "NT SERVICE\$service" -or $svc.PathName.Trim('"') -ne $exe -or $svc.StartMode -ne 'Manual' -or $svc.State -ne 'Stopped')) {
    throw 'An unexpected or active service already occupies the relay identity.'
}
# Windows derives a virtual service SID from the service name, even before registration.
$sha=[Security.Cryptography.SHA1]::Create()
try { $bytes=$sha.ComputeHash([Text.Encoding]::Unicode.GetBytes($service.ToUpperInvariant())) }
finally { $sha.Dispose() }
$sid='S-1-5-80-'+((0..4 | ForEach-Object { [BitConverter]::ToUInt32($bytes,4*$_) }) -join '-')
foreach ($dir in @($root,$backend)) {
    if (-not (Test-Path -LiteralPath $dir)) { New-BomPrivateDirectory $dir $sid 'ReadAndExecute' }
    Assert-BomFixedPath $dir
    Assert-BomPrivateDirectory $dir $sid 'ReadAndExecute'
}
if (-not $svc) {
    & (Join-Path $env:SystemRoot 'System32\sc.exe') create $service 'binPath=' ('"'+$exe+'"') 'type=' own 'start=' demand 'obj=' "NT SERVICE\$service" | Out-Null
    if ($LASTEXITCODE -ne 0) { throw 'SCM registration failed.' }
}
if ((New-Object Security.Principal.NTAccount("NT SERVICE\$service")).Translate([Security.Principal.SecurityIdentifier]).Value -cne $sid) { throw 'Incorrect SCM service identity.' }
$null=& (Join-Path $PSScriptRoot 'Set-ExistingBomReleaseWindow.ps1') -Stage -Backend $backend -SignedPackageDirectory $SignedPackageDirectory -PublisherSha256 $PublisherSha256 -ServiceName $service
$from=Join-Path $SignedPackageDirectory 'Pcmrp.BomRelay.exe'
Install-BomVerifiedMember $from $exe (Get-FileHash -LiteralPath $from).Hash $PublisherSha256
$acl=Get-Acl -LiteralPath $keyPath
$acl.AddAccessRule((New-Object Security.AccessControl.FileSystemAccessRule((New-Object Security.Principal.SecurityIdentifier($sid)),'Read','Allow')))
Set-Acl -LiteralPath $keyPath -AclObject $acl
$config=[ordered]@{schema='companion-bom-relay-1';bind_address=$BindAddress.IPAddressToString;port=$Port;server_certificate_sha256=$ServerCertificateSha256;client_certificate_sha256=$PeerCertificateSha256}
$content=$config|ConvertTo-Json -Compress
if (Test-Path -LiteralPath $settings) {
    Assert-BomFixedPath $settings
    if ([IO.File]::ReadAllText($settings) -cne $content) { throw 'Archive the old relay settings during the approved rotation before staging the replacement.' }
} else {
    $temp=Join-Path $backend ([Guid]::NewGuid().ToString('N')+'.new')
    [IO.File]::WriteAllText($temp,$content,(New-Object Text.UTF8Encoding($false)))
    [IO.File]::Move($temp,$settings)
}
if (-not [ipaddress]::IsLoopback($BindAddress)) {
    $rule=Get-NetFirewallRule -Name $firewall -ErrorAction SilentlyContinue
    if (-not $rule) {
        $rule=New-NetFirewallRule -Name $firewall -DisplayName 'Companion BOM release from the enrolled shared service' -Direction Inbound -Action Allow -Protocol TCP -LocalPort $Port -LocalAddress $BindAddress.IPAddressToString -RemoteAddress $PeerAddress.IPAddressToString -Program $exe -Enabled False -Profile Any
    }
    $addr=$rule | Get-NetFirewallAddressFilter
    $program=$rule | Get-NetFirewallApplicationFilter
    $ports=$rule | Get-NetFirewallPortFilter
    if ($rule.Direction -ne 'Inbound' -or $rule.Action -ne 'Allow' -or $rule.Enabled -ne 'False' -or $addr.LocalAddress -ne $BindAddress.IPAddressToString -or
        $addr.RemoteAddress -ne $PeerAddress.IPAddressToString -or $program.Program -ne $exe -or $ports.Protocol -ne 'TCP' -or $ports.LocalPort -ne [string]$Port) {
        throw 'The staged network rule does not match the disabled, one-peer rule.'
    }
}
[pscustomobject]@{state='staged_stopped';service=$service;service_sid=$sid;firewall_rule=$firewall;bind=$BindAddress.IPAddressToString;port=$Port;peer=$PeerAddress.IPAddressToString}
