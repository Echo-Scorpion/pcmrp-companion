#requires -Version 5.1
[CmdletBinding(DefaultParameterSetName='Start')]
param(
    [Parameter(Mandatory,ParameterSetName='Start')][Parameter(Mandatory,ParameterSetName='Stop')][string]$Directory,
    [Parameter(ParameterSetName='Start')][Parameter(ParameterSetName='Stop')][string]$GatewayBin,
    [Parameter(ParameterSetName='Start')][Parameter(ParameterSetName='Stop')]
    [ValidateSet('16-10','48-10','48-32')][string]$IisProfile='16-10',
    [Parameter(Mandatory,ParameterSetName='Stop')][switch]$Stop,
    [Parameter(Mandatory,ParameterSetName='Preflight')][switch]$Preflight
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$repo = (Resolve-Path (Join-Path $PSScriptRoot '../../../..')).Path
foreach ($helper in 'HostPackage','HostSecurity','HostRuntime','HostIis') {
    . (Join-Path $repo ('scripts/probes/policy-service/' + $helper + '.ps1'))
}
. (Join-Path $PSScriptRoot 'DetachedCapacityHost.ps1')
if ($Stop) {
    if (!(Test-DetachedNativeAdministrator)) { throw 'Detached IIS cleanup requires a native Windows administrator process.' }
} else {
    $decision = Get-DetachedCapacityHostDecision
    if ($decision.status -ceq 'deferred') {
        $decision | ConvertTo-Json -Compress
        exit 75
    }
    if ($decision.status -cne 'standalone') { throw 'Unknown detached IIS host decision.' }
    if ($Preflight) { $decision | ConvertTo-Json -Compress; return }
}
$root = Get-Item -LiteralPath $Directory
if (!$root.PSIsContainer -or $root.Name -notmatch '^companion-capacity-[a-zA-Z0-9_-]+$' -or
    $root.FullName -notmatch '^[a-zA-Z]:\\' -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Expected a detached local capacity fixture.'
}
$metadata = Get-Content -LiteralPath (Join-Path $root.FullName 'gateway.json') -Raw | ConvertFrom-Json
$instance = ([guid]$metadata.instance).ToString('N')
$name = 'Companion-Capacity-' + $instance
$sitePath = Join-Path $root.FullName 'site'
$maxConnections,$queueLength = [int[]]$IisProfile.Split('-')
$marker = Join-Path $root.FullName 'owned-iis.json'
$port = [int]$metadata.publicPort
$backendPort = [int]$metadata.backendPort
if ($port -lt 49152 -or $port -gt 65535 -or $backendPort -lt 1024 -or $backendPort -gt 65535 -or
    $port -eq $backendPort -or $backendPort -in @(18449,18450) -or
    $metadata.signerThumbprint -cnotmatch '^[0-9A-F]{40}$' -or
    $metadata.publicThumbprint -cnotmatch '^[0-9A-F]{40}$' -or
    $metadata.signerThumbprint -ceq $metadata.publicThumbprint -or
    $metadata.backendCertificateSha256 -cnotmatch '^[0-9A-F]{64}$') { throw 'Invalid test enrollment.' }
$binding = '127.0.0.1:' + $port + ':'
$endpoint = '127.0.0.1:' + $port
$testAppId = ([guid]$instance).ToString('B')
# IIS can publish its own AppId when it starts a site. This GUID is shared by
# IIS sites, so it only identifies the application, never the test fixture.
$iisAppId = '{4dc3e181-e14b-4a21-b022-59fc669b0914}'
$witness = Join-Path $root.FullName 'verified-iis-binding.json'
$utf8 = [Text.UTF8Encoding]::new($false)

function ConvertFrom-TestTlsBinding([string]$Text) {
    $address = [regex]::Match($Text,'(?im)^\s*IP:port\s*:\s*(\S+)\s*$')
    $hash = [regex]::Match($Text,'(?im)^\s*Certificate Hash\s*:\s*([0-9a-f]{40})\s*$')
    $app = [regex]::Match($Text,'(?im)^\s*Application ID\s*:\s*(\{[0-9a-f-]{36}\})\s*$')
    $store = [regex]::Match($Text,'(?im)^\s*Certificate Store Name\s*:\s*(\S+)\s*$')
    if (!$address.Success -or !$hash.Success -or !$app.Success -or !$store.Success) { throw 'Unexpected HTTP.sys certificate registration.' }
    [pscustomobject]@{Endpoint=$address.Groups[1].Value; Thumbprint=$hash.Groups[1].Value.ToUpperInvariant()
        AppId=([guid]$app.Groups[1].Value).ToString('B'); Store=$store.Groups[1].Value.ToUpperInvariant()}
}
function Invoke-TestNetsh([string[]]$Arguments) {
    $lines = & (Join-Path $env:SystemRoot 'System32/netsh.exe') @Arguments 2>&1
    [pscustomobject]@{Code=$LASTEXITCODE; Text=($lines -join [Environment]::NewLine)}
}
function Get-TestTlsBinding([string]$Endpoint) {
    $result = Invoke-TestNetsh @('http','show','sslcert',('ipport=' + $Endpoint))
    if ($result.Code -ne 0) {
        if ($result.Text -match 'cannot find|not found|Error: 2\b') { return $null }
        throw 'Could not inspect HTTP.sys certificate registrations.'
    }
    ConvertFrom-TestTlsBinding $result.Text
}
function Assert-TestTlsOwner($Registration,[switch]$AllowIis,[switch]$AllowResidual) {
    if (!$Registration -or $Registration.Endpoint -cne $endpoint -or $Registration.Thumbprint -cne $metadata.publicThumbprint -or
        $Registration.Store -cne 'MY' -or ($Registration.AppId -ine $testAppId -and !($AllowIis -and $Registration.AppId -ieq $iisAppId))) {
        throw 'Test TLS registration belongs to a different application, certificate or store.'
    }
    if ($Registration.AppId -ieq $iisAppId) { Confirm-TestIisBinding -AllowResidual:$AllowResidual }
}
function Assert-TestCertificateConsumers([int]$ExpectedPublicBindings) {
    $all = Invoke-TestNetsh @('http','show','sslcert')
    if ($all.Code -or $all.Text -notmatch '(?im)^\s*SSL Certificate bindings:\s*$') { throw 'Cannot verify HTTP.sys certificate consumers.' }
    $labels = [regex]::Matches($all.Text,'(?im)^\s*(?:IP:port|Hostname:port|Central Certificate Store|Scoped Central Certificate Store)\s*:')
    $hashes = [regex]::Matches($all.Text,'(?im)^\s*Certificate Hash\s*:\s*([0-9a-f]{40})\s*$')
    $hashLabels = [regex]::Matches($all.Text,'(?im)^\s*Certificate Hash\s*:')
    if ($labels.Count -ne $hashes.Count -or $hashLabels.Count -ne $hashes.Count -or
        $all.Text -match '(?im)^\s*(?:(?:Scoped )?Central Certificate Store|CCS|Scoped CCS)[^:]*:') {
        throw 'Unresolved HTTP.sys certificate consumer.'
    }
    $pins = @($hashes | ForEach-Object { $_.Groups[1].Value.ToUpperInvariant() })
    if (@($pins | Where-Object { $_ -ceq $metadata.publicThumbprint }).Count -ne $ExpectedPublicBindings -or $metadata.signerThumbprint -cin $pins) {
        throw 'Another HTTP.sys binding references a fixture certificate.'
    }
}
function Assert-TestProofAccess([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Test registration proof is a reparse point.' }
    $acl = Get-Acl -LiteralPath $Path
    $sidType = [Security.Principal.SecurityIdentifier]
    $trusted = @([Security.Principal.WindowsIdentity]::GetCurrent().User.Value,'S-1-5-18','S-1-5-32-544')
    if ($acl.GetOwner($sidType).Value -notin $trusted) { throw 'Foreign registration proof owner.' }
    foreach ($ace in $acl.GetAccessRules($true,$true,$sidType)) {
        if ($ace.AccessControlType -ne 'Allow' -or $ace.IdentityReference.Value -in ($trusted + @('S-1-3-4'))) { continue }
        if (($ace.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly) -and $ace.IdentityReference.Value -eq 'S-1-3-0') { continue }
        # Write, delete, change permissions or take ownership.
        if ([long]$ace.FileSystemRights -band 0x500D0156) { throw 'Foreign writer on registration proof.' }
    }
}
function Confirm-TestIisBinding([switch]$AllowResidual) {
    Assert-TestProofAccess $root.FullName
    Assert-TestProofAccess $marker
    $record = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
    if ($record.instance -cne $instance -or $record.directory -ine $root.FullName -or
        $record.appId -ine $testAppId -or $record.endpoint -cne $endpoint -or $record.publicThumbprint -cne $metadata.publicThumbprint) {
        throw 'IIS registration has no matching run enrollment.'
    }
    $cert = Get-Item -LiteralPath ('Cert:\LocalMachine\My\' + $metadata.publicThumbprint)
    $sha = [Security.Cryptography.SHA256]::Create()
    try { $digest = [BitConverter]::ToString($sha.ComputeHash($cert.RawData)).Replace('-','') } finally { $sha.Dispose() }
    if ($cert.Thumbprint -cne $metadata.publicThumbprint -or $cert.FriendlyName -cne $name -or $digest -cne $metadata.backendCertificateSha256) {
        throw 'IIS registration has no matching owned certificate.'
    }
    Assert-TestCertificateConsumers 1
    $manager = New-PilotIisManager
    try {
        $site = $manager.Sites[$name]
        $pool = $manager.ApplicationPools[$name]
        foreach ($other in $manager.Sites) {
            if ($other.Name -ceq $name) { continue }
            foreach ($app in $other.Applications) {
                if ($app.ApplicationPoolName -ieq $name) { throw 'Another site uses the test pool.' }
            }
            foreach ($b in $other.Bindings) {
                if ($b.Protocol -in @('http','https') -and $b.EndPoint.Port -eq $port) { throw 'Another IIS site binds the test port.' }
            }
        }
        if ($site) {
            if (!$pool -or $site.Applications.Count -ne 1 -or $site.Applications['/'].VirtualDirectories.Count -ne 1 -or
                $site.Applications['/'].VirtualDirectories['/'].PhysicalPath -ine $sitePath -or $site.Applications['/'].ApplicationPoolName -cne $name -or
                $site.Bindings.Count -ne 1 -or $site.Bindings[0].Protocol -cne 'https' -or $site.Bindings[0].BindingInformation -cne $binding -or
                [int]$site.Bindings[0].SslFlags -ne 0 -or $site.Bindings[0].CertificateStoreName -ine 'MY' -or
                !$site.Bindings[0].CertificateHash -or
                [BitConverter]::ToString($site.Bindings[0].CertificateHash).Replace('-','') -cne $metadata.publicThumbprint) {
                throw 'IIS registration has no matching dedicated site, pool and TLS leaf.'
            }
        } elseif (!$AllowResidual -or $pool -or !(Test-Path -LiteralPath $witness)) {
            throw 'IIS registration has no earlier proof of exclusive site ownership.'
        }
    } finally { $manager.Dispose() }
    # A stopped site can leave the HTTP.sys mapping behind. Preserve the tuple
    # verified while the site existed so interrupted cleanup can validate it.
    $proof = [ordered]@{instance=$instance;endpoint=$endpoint;appId=$iisAppId;store='MY';certificateSha256=$digest;site=$sitePath}
    if (Test-Path -LiteralPath $witness) {
        Assert-TestProofAccess $witness
        $saved = Get-Content -LiteralPath $witness -Raw | ConvertFrom-Json
        foreach ($field in $proof.Keys) {
            if ($saved.$field -cne $proof[$field]) { throw 'Earlier IIS registration proof does not match.' }
        }
    } else {
        $out = [IO.File]::Open($witness,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
        try { $bytes = $utf8.GetBytes(($proof | ConvertTo-Json -Compress)); $out.Write($bytes,0,$bytes.Length) } finally { $out.Dispose() }
    }
}
function Register-TestTls {
    if (Get-TestTlsBinding $endpoint) { throw 'Test TLS endpoint is already registered.' }
    $result = Invoke-TestNetsh @('http','add','sslcert',('ipport=' + $endpoint),('certhash=' + $metadata.publicThumbprint),('appid=' + $testAppId),'certstorename=MY')
    if ($result.Code) { throw "Could not register the detached loopback TLS endpoint (netsh exit $($result.Code))." }
    $registered = Get-TestTlsBinding $endpoint
    if (!$registered) { throw 'Test TLS registration is missing.' }
    Assert-TestTlsOwner $registered
}
function Import-TestOwnedCertificate([string]$Package,[securestring]$Password,[string]$Store,[string]$Thumbprint,[string]$Owner) {
    $inspect = Get-PfxData -FilePath $Package -Password $Password
    if ($inspect.EndEntityCertificates.Count -ne 1 -or $inspect.EndEntityCertificates[0].Thumbprint -cne $Thumbprint -or
        $inspect.EndEntityCertificates[0].FriendlyName -cne $Owner -or @($inspect.OtherCertificates | Where-Object { $_ }).Count -ne 0) {
        throw 'Unexpected test certificate or fixture owner in PFX.'
    }
    $entry = Join-Path $Store $Thumbprint
    if (Test-Path -LiteralPath $entry) { throw 'Certificate already exists.' }
    $null = Import-PfxCertificate -FilePath $Package -Password $Password -CertStoreLocation $Store
    # Import-PfxCertificate returns a detached object. Bind the private key only
    # after a fresh store read proves the ownership label was persisted.
    $stored = Get-Item -LiteralPath $entry
    if ($stored.Thumbprint -cne $Thumbprint -or $stored.FriendlyName -cne $Owner -or !$stored.HasPrivateKey) {
        throw 'New test certificate did not retain its fixture owner and key.'
    }
    return $stored
}
function Remove-TestTls($PreviouslyVerified) {
    $registered = Get-TestTlsBinding $endpoint
    if (!$registered) { return }
    if (!$PreviouslyVerified -or $PreviouslyVerified.AppId -ine $registered.AppId -or $PreviouslyVerified.Thumbprint -cne $registered.Thumbprint -or
        $PreviouslyVerified.Endpoint -cne $registered.Endpoint -or $PreviouslyVerified.Store -cne $registered.Store) { throw 'Test TLS registration changed during cleanup.' }
    Assert-TestTlsOwner $registered -AllowIis -AllowResidual
    $result = Invoke-TestNetsh @('http','delete','sslcert',('ipport=' + $endpoint))
    if ($result.Code -or (Get-TestTlsBinding $endpoint)) { throw 'Test TLS binding remains registered.' }
}
function Stop-TestIisPool($Manager,$Pool) {
    $workers = [Collections.Generic.List[Diagnostics.Process]]::new()
    try {
        foreach ($entry in @($Manager.WorkerProcesses | Where-Object AppPoolName -ceq $name)) {
            $workerId = $entry.ProcessId
            $process = Get-Process -Id $workerId -ErrorAction SilentlyContinue
            if (!$process) { continue }
            try {
                # Pin the process before asking WAS to stop it. Its numeric PID
                # can otherwise disappear or be reused before WaitForExit runs.
                $null = $process.Handle
            } catch {
                $process.Dispose()
                if (Get-Process -Id $workerId -ErrorAction SilentlyContinue) { throw }
                continue
            }
            $workers.Add($process)
        }
        if ($Pool.State -eq 'Started') { $null = $Pool.Stop() }
        foreach ($worker in $workers) {
            if (!$worker.HasExited -and !$worker.WaitForExit(20000)) {
                throw 'Detached IIS worker is still stopping; retain its pool and recovery folder.'
            }
        }
    } finally { foreach ($worker in $workers) { $worker.Dispose() } }
}
function Grant-TestGatewayAccess([string]$PrivateRoot,[string]$Site,[string]$SignerKey,[string]$PoolSid) {
    # The exact root may be traversed. Its operational data and credentials
    # stay outside the readable site subtree.
    & icacls.exe $PrivateRoot /grant ('*' + $PoolSid + ':(X)') | Out-Null
    if ($LASTEXITCODE) { throw 'Unable to grant traversal to the detached site.' }
    & icacls.exe $Site /grant ('*' + $PoolSid + ':(OI)(CI)(RX)') | Out-Null
    if ($LASTEXITCODE) { throw 'Unable to grant access to the detached site.' }
    & icacls.exe $SignerKey /grant ('*' + $PoolSid + ':(R)') | Out-Null
    if ($LASTEXITCODE) { throw 'Unable to grant access to the detached signer.' }
}
function Write-TestEffectiveLimits {
    # Read back with a new manager after startup, independently of the objects
    # used to configure the site. A report is only meaningful for this binding.
    $manager = New-PilotIisManager
    try {
        $site = $manager.Sites[$name]
        $pool = $manager.ApplicationPools[$name]
        if (!$site -or !$pool -or $site.Applications['/'].ApplicationPoolName -cne $name -or
            $site.Bindings.Count -ne 1 -or $site.Bindings[0].Protocol -cne 'https' -or
            $site.Bindings[0].BindingInformation -cne $binding) { throw 'Cannot verify detached IIS limits for this site.' }
        $actual = [ordered]@{
            instance=$instance; port=$port
            max_connections=[int]$site.Limits.MaxConnections; queue_length=[int]$pool.QueueLength
            max_processes=[int]$pool.ProcessModel.MaxProcesses; connection_timeout_seconds=$site.Limits.ConnectionTimeout.TotalSeconds
        }
        if ($actual.max_connections -ne $maxConnections -or $actual.queue_length -ne $queueLength -or
            $actual.max_processes -ne 1 -or $actual.connection_timeout_seconds -ne 40) {
            throw 'Effective detached IIS limits differ from the selected profile.'
        }
        $actual.connection_timeout_seconds = [int]$actual.connection_timeout_seconds
    } finally { $manager.Dispose() }
    $receipt = Join-Path $root.FullName 'effective-limits.json'
    $out = [IO.File]::Open($receipt,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try {
        $bytes = $utf8.GetBytes(($actual | ConvertTo-Json -Compress))
        $out.Write($bytes,0,$bytes.Length)
    } finally { $out.Dispose() }
}
function Clear-TestGateway {
    if (!(Test-Path -LiteralPath $marker)) { return }
    Assert-TestProofAccess $root.FullName
    Assert-TestProofAccess (Join-Path $root.FullName 'gateway.json')
    Assert-TestProofAccess $marker
    $owned = Get-Content -LiteralPath $marker -Raw | ConvertFrom-Json
    if ($owned.instance -cne $instance -or $owned.directory -ine $root.FullName) { throw 'Test ownership changed.' }
    $legacy = $null -eq $owned.PSObject.Properties['appId']
    if (!$legacy -and ($owned.appId -ine $testAppId -or $owned.endpoint -cne $endpoint -or
        $owned.publicThumbprint -cne $metadata.publicThumbprint)) { throw 'Test registration ownership changed.' }
    foreach ($thumb in @($metadata.signerThumbprint,$metadata.publicThumbprint)) {
        $entry = 'Cert:\LocalMachine\My\' + $thumb
        if ((Test-Path -LiteralPath $entry) -and (Get-Item -LiteralPath $entry).FriendlyName -cne $name) {
            throw 'Test certificate ownership mismatch.'
        }
    }
    $registered = Get-TestTlsBinding $endpoint
    if ($registered) {
        Assert-TestTlsOwner $registered -AllowIis -AllowResidual
        if ($legacy -and !(Test-Path -LiteralPath ('Cert:\LocalMachine\My\' + $metadata.publicThumbprint))) {
            throw 'Previous test registration has no matching certificate.'
        }
    }
    $manager = New-PilotIisManager
    try {
        $site = $manager.Sites[$name]
        $pool = $manager.ApplicationPools[$name]
        # This fixture commits its site, pool and locations together. A lone
        # pool or location cannot be attributed to an interrupted commit.
        $cfg = $manager.GetApplicationHostConfiguration()
        $locations = @($cfg.GetLocationPaths() | Where-Object { $_ -ieq $name -or $_ -like ($name+'/*') })
        if ([bool]$site -ne [bool]$pool -or (!$site -and $locations.Count) -or
            @($locations | Where-Object { $_ -notin @($name,($name+'/employee')) }).Count) {
            throw 'Detached IIS resources no longer match the fixture registration.'
        }
        foreach ($other in $manager.Sites) {
            if ($other.Name -ceq $name) { continue }
            foreach ($application in $other.Applications) {
                if ($application.ApplicationPoolName -ceq $name) { throw 'Another site uses the test pool.' }
            }
        }
        if ($site) {
            if ($site.Applications.Count -ne 1 -or $site.Applications['/'].VirtualDirectories['/'].PhysicalPath -ine $sitePath -or
                $site.Applications['/'].ApplicationPoolName -cne $name -or $site.Bindings.Count -ne 1 -or
                $site.Bindings[0].Protocol -cne 'https' -or $site.Bindings[0].BindingInformation -cne $binding) { throw 'Test site no longer matches its enrollment.' }
            if ($site.State -eq 'Started') { $null = $site.Stop() }
        }
        if ($pool) { Stop-TestIisPool $manager $pool }
        foreach ($location in @(($name + '/employee'), $name)) {
            if ($locations -contains $location) { $cfg.RemoveLocationPath($location) }
        }
        if ($site) {
            $manager.Sites.Remove($site)
            $manager.ApplicationPools.Remove($pool)
            $manager.CommitChanges()
        }
    } finally { $manager.Dispose() }
    Remove-TestTls $registered
    Assert-TestCertificateConsumers 0
    foreach ($thumb in @($metadata.signerThumbprint,$metadata.publicThumbprint)) {
        $entry = 'Cert:\LocalMachine\My\' + $thumb
        if (Test-Path -LiteralPath $entry) {
            $cert = Get-Item -LiteralPath $entry
            if ($cert.FriendlyName -cne $name) { throw 'Test certificate ownership mismatch.' }
            Remove-Item -LiteralPath $entry -DeleteKey
        }
    }
    $verify = New-PilotIisManager
    try {
        if ($verify.Sites[$name] -or $verify.ApplicationPools[$name] -or
            @($verify.WorkerProcesses | Where-Object AppPoolName -ceq $name).Count -or
            (Test-Path -LiteralPath ('Cert:\LocalMachine\My\'+$metadata.publicThumbprint)) -or
            (Test-Path -LiteralPath ('Cert:\LocalMachine\My\'+$metadata.signerThumbprint))) {
            throw 'Detached gateway cleanup is incomplete.'
        }
    } finally { $verify.Dispose() }
    Remove-Item -LiteralPath $marker
}
if ($Stop) { Clear-TestGateway; return }
foreach ($ip in '0.0.0.0','127.0.0.1') {
    if (Get-TestTlsBinding ($ip + ':' + $port)) { throw 'Test port already has a TLS registration.' }
}
if (!$GatewayBin -or !(Test-Path -LiteralPath (Join-Path $GatewayBin 'Pcmrp.BridgeProof.dll'))) { throw 'Compiled gateway required.' }
$manager = New-PilotIisManager
try {
    if ($manager.Sites[$name] -or $manager.ApplicationPools[$name] -or (Test-Path -LiteralPath $marker)) { throw 'Duplicate fixture.' }
    foreach ($site in $manager.Sites) {
        foreach ($candidate in $site.Bindings) {
            if ($candidate.EndPoint -and $candidate.EndPoint.Port -eq $port) { throw 'Test port already belongs to an IIS site.' }
        }
    }
} finally { $manager.Dispose() }
foreach ($thumb in @($metadata.signerThumbprint,$metadata.publicThumbprint)) {
    if (Test-Path -LiteralPath ('Cert:\LocalMachine\My\' + $thumb)) { throw 'Certificate already exists.' }
}
$null = New-Item -ItemType Directory -Path $sitePath
$bin = New-Item -ItemType Directory -Path (Join-Path $sitePath 'bin')
Get-ChildItem -LiteralPath $GatewayBin -File -Filter '*.dll' | Copy-Item -Destination $bin.FullName
[IO.File]::WriteAllText($marker,(@{instance=$instance; directory=$root.FullName; appId=$testAppId
    endpoint=$endpoint; publicThumbprint=$metadata.publicThumbprint} | ConvertTo-Json),$utf8)
try {
    $password = ConvertTo-SecureString ([IO.File]::ReadAllText((Join-Path $root.FullName 'gateway.password')).Trim()) -AsPlainText -Force
    foreach ($purpose in 'sign','tls') {
        $thumb = if ($purpose -eq 'sign') { $metadata.signerThumbprint } else { $metadata.publicThumbprint }
        $pfx = Join-Path $root.FullName ('gateway-' + $purpose + '.pfx')
        $cert = Import-TestOwnedCertificate $pfx $password 'Cert:\LocalMachine\My' $thumb $name
        if ($purpose -eq 'sign') {
            $key = [Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($cert)
            try {
                if ($key -is [Security.Cryptography.RSACng]) {
                    $keyPath = Join-Path $env:ProgramData ('Microsoft/Crypto/Keys/' + $key.Key.UniqueName)
                } elseif ($key -is [Security.Cryptography.RSACryptoServiceProvider]) {
                    $keyPath = Join-Path $env:ProgramData ('Microsoft/Crypto/RSA/MachineKeys/' + $key.CspKeyContainerInfo.UniqueKeyContainerName)
                } else { throw 'Unsupported fixture signing key.' }
            } finally { $key.Dispose() }
        }
    }
    $enrollment = @{address='192.0.2.1'; backendCertificate=$metadata.backendCertificateSha256; signingCertificate=$metadata.signerThumbprint}
    $config = Get-PilotWebConfig $root.FullName $enrollment 'companion'
    $config = $config.Replace('192.0.2.1:18449',('127.0.0.1:' + $port)).Replace('127.0.0.1:18450',('127.0.0.1:' + $backendPort))
    [IO.File]::WriteAllText((Join-Path $sitePath 'web.config'),$config,$utf8)
    [IO.File]::WriteAllText((Join-Path $sitePath 'audience.txt'),('urn:pcmrp:companion:' + $instance),$utf8)
    Register-TestTls
    $manager = New-PilotIisManager
    try {
        $pool = $manager.ApplicationPools.Add($name)
        $pool.AutoStart = $false
        $pool.ManagedRuntimeVersion = 'v4.0'
        $pool.ManagedPipelineMode = 'Integrated'
        $pool.ProcessModel.IdentityType = 'ApplicationPoolIdentity'
        $pool.QueueLength = $queueLength
        $pool.Recycling.DisallowOverlappingRotation = $true
        $pool.ProcessModel.MaxProcesses = 1
        $site = $manager.Sites.Add($name,'https',$binding,$sitePath)
        $site.Applications['/'].ApplicationPoolName = $name
        $site.ServerAutoStart = $false
        $site.Limits.MaxConnections = $maxConnections
        $site.Limits.ConnectionTimeout = [TimeSpan]::FromSeconds(40)
        # HTTP.sys already has the certificate. Starting this site can cause IIS
        # to publish the same endpoint and leaf under its shared application ID.
        $site.Bindings[0].SslFlags = 0
        $prefix = 'system.webServer/security/authentication/'
        $configuration = $manager.GetApplicationHostConfiguration()
        foreach ($location in $name,($name + '/employee')) {
            $employee = $location.EndsWith('/employee')
            $anonymous = $configuration.GetSection($prefix+'anonymousAuthentication',$location)
            $anonymous['enabled'] = $employee
            if ($employee) {
                # IIS can otherwise use its machine-wide IUSR identity for the
                # anonymous portion of the request before the handler runs.
                $anonymous['userName'] = ''
                $anonymous['password'] = ''
            }
            $configuration.GetSection($prefix+'windowsAuthentication',$location)['enabled'] = !$employee
        }
        $manager.CommitChanges()
    } finally { $manager.Dispose() }
    $sid = ([Security.Principal.NTAccount]::new('IIS AppPool',$name)).Translate([Security.Principal.SecurityIdentifier])
    Grant-TestGatewayAccess $root.FullName $sitePath $keyPath $sid.Value
    $manager = New-PilotIisManager
    try {
        $null = $manager.ApplicationPools[$name].Start()
        $null = $manager.Sites[$name].Start()
    } finally { $manager.Dispose() }
    Assert-TestTlsOwner (Get-TestTlsBinding $endpoint) -AllowIis
    Write-TestEffectiveLimits
} catch { Clear-TestGateway; throw }
