#requires -Version 5.1
<#
Prepared synthetic bridge only. Install creates stopped resources; Start is explicit.
No feature servicing, reboot, production-site edits, SQL/DBF access or new SAM account.
Disable retains artifacts and verifies the owned site, pool and service are stopped.
#>
[CmdletBinding()]
param(
    [ValidateSet('Install','Start','Disable','Status')][string]$Mode = 'Status',
    [Parameter(Mandatory)][ipaddress]$ExpectedAddress,
    [ipaddress]$ClientAddress,
    [string]$AllowedSid,
    [Parameter(Mandatory)][ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$ExpectedManifestSha256
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$siteName = 'PCMRP-Python-Bridge-Proof'
$serviceName = 'PCMRPBridgeProof'
$allowName = 'PCMRP-Python-Bridge-Allow'
$blockName = 'PCMRP-Python-Bridge-BlockOthers'
$publicPort = 18445
$root = Join-Path $env:ProgramData 'PCMRPPythonBridgeProof'
$statePath = Join-Path $root 'ownership.json'
$adminSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
if (-not $principal.IsInRole($adminSid) -or -not [Environment]::Is64BitProcess) { throw 'Run in 64-bit Administrator PowerShell on the intended VM.' }
if ($ExpectedAddress.AddressFamily -ne 'InterNetwork' -or -not (Get-NetIPAddress -AddressFamily IPv4 | Where-Object IPAddress -eq $ExpectedAddress.IPAddressToString)) { throw 'Expected VM address is not assigned locally.' }
Add-Type -Path (Join-Path $env:windir 'System32\inetsrv\Microsoft.Web.Administration.dll')

function Assert-NormalPath([string]$Path) {
    $item = Get-Item -LiteralPath $Path -Force
    while ($null -ne $item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Reparse points are not accepted in proof paths.' }
        $item = if ($item -is [IO.FileInfo]) { $item.Directory } else { $item.Parent }
    }
}

function Set-PrivateAcl([string]$Path, [hashtable]$Grants = @{}) {
    Assert-NormalPath $Path
    $directory = (Get-Item -LiteralPath $Path).PSIsContainer
    $acl = if ($directory) { [Security.AccessControl.DirectorySecurity]::new() } else { [Security.AccessControl.FileSecurity]::new() }
    $inheritance = if ($directory) { 'ContainerInherit,ObjectInherit' } else { 'None' }
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetOwner($adminSid)
    foreach ($sid in @($adminSid,$systemSid)) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl',$inheritance,'None','Allow'))
    }
    foreach ($entry in $Grants.GetEnumerator()) {
        $sid = [Security.Principal.SecurityIdentifier]::new($entry.Key)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,$entry.Value,$inheritance,'None','Allow'))
    }
    Set-Acl -LiteralPath $Path -AclObject $acl
}

function Assert-PrivateAcl([string]$Path, [hashtable]$Grants = @{}) {
    Assert-NormalPath $Path
    $acl = Get-Acl -LiteralPath $Path
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($adminSid.Value,$systemSid.Value)) { throw 'Proof path owner changed.' }
    if (-not $acl.AreAccessRulesProtected) { throw 'Proof path inherits unreviewed permissions.' }
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -ne 'Allow' -or $rule.IdentityReference.Value -in @($adminSid.Value,$systemSid.Value)) { continue }
        $sid = $rule.IdentityReference.Value
        if (-not $Grants.ContainsKey($sid)) { throw 'Unexpected proof path grant.' }
        $maximum = [Security.AccessControl.FileSystemRights]$Grants[$sid] -bor [Security.AccessControl.FileSystemRights]::Synchronize
        if (($rule.FileSystemRights -band (-bnot $maximum)) -ne 0) { throw 'Proof path grant is too broad.' }
    }
}

function New-BridgeManager { return [Microsoft.Web.Administration.ServerManager]::new() }

function Read-Package([string]$PackageDirectory = $PSScriptRoot) {
    $path = Join-Path $PackageDirectory 'payload-manifest.json'
    Assert-NormalPath $path
    if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $ExpectedManifestSha256) { throw 'Package manifest differs from reviewed identity.' }
    $manifest = Get-Content -LiteralPath $path -Raw | ConvertFrom-Json
    if ($manifest.schema -ne 'bridge-package-1' -or $manifest.synthetic -ne $true -or $manifest.files.Count -lt 3) { throw 'Invalid proof package manifest.' }
    $seen = @{}
    foreach ($file in $manifest.files) {
        if ($file.path -notmatch '^(worker|service|site/bin)/[A-Za-z0-9_./-]+$' -or
            @($file.path.Split('/') | Where-Object { $_ -in @('','..','.') }).Count -ne 0 -or
            $seen.ContainsKey($file.path) -or $file.sha256 -notmatch '^[A-F0-9]{64}$') { throw 'Invalid package member.' }
        $seen[$file.path] = $true
        $source = Join-Path (Join-Path $PackageDirectory 'payload') $file.path
        Assert-NormalPath $source
        if ((Get-Item -LiteralPath $source).Length -ne $file.bytes -or (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash -ne $file.sha256) { throw 'Package file differs from reviewed identity.' }
    }
    if (@(Get-ChildItem -LiteralPath (Join-Path $PackageDirectory 'payload') -Recurse -File -Force).Count -ne $seen.Count) { throw 'Unlisted package files.' }
    return $manifest
}

function Assert-InstalledPayload {
    foreach ($file in $package.files) {
        $path = Join-Path $root $file.path
        Assert-NormalPath $path
        if ((Get-Item -LiteralPath $path).Length -ne $file.bytes -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $file.sha256) { throw 'Installed payload differs from reviewed package.' }
    }
    foreach ($directory in @('service','worker','site/bin')) {
        $expected = @($package.files | Where-Object { $_.path.StartsWith($directory + '/') }).Count
        if (@(Get-ChildItem -LiteralPath (Join-Path $root $directory) -Recurse -File -Force).Count -ne $expected) { throw 'Unlisted installed payload file.' }
    }
}

function Get-DirectoryGrants([string]$Group) {
    $grants = @{}
    if ($Group -eq 'site') { $grants[$state.poolSid] = 'ReadAndExecute' }
    elseif ($Group -eq 'runtime') { $grants[$state.serviceSid] = 'Modify'; $grants[$state.poolSid] = 'ReadAndExecute' }
    else { $grants[$state.serviceSid] = 'ReadAndExecute' }
    return $grants
}

function Save-State {
    $temporary = Join-Path $root 'ownership.next.json'
    $state | ConvertTo-Json -Depth 12 | Set-Content -LiteralPath $temporary -Encoding UTF8
    Set-PrivateAcl $temporary
    Move-Item -LiteralPath $temporary -Destination $statePath -Force
}

function Read-Layout {
    # Store hashes rather than connection strings or raw global configuration.
    $path = Join-Path $env:windir 'System32\inetsrv\config\applicationHost.config'
    $settings = [Xml.XmlReaderSettings]::new(); $settings.DtdProcessing = 'Prohibit'; $settings.XmlResolver = $null
    $reader = [Xml.XmlReader]::Create($path, $settings)
    try { $document = [Xml.XmlDocument]::new(); $document.XmlResolver = $null; $document.Load($reader) } finally { $reader.Dispose() }
    $result = @{}
    $sha = [Security.Cryptography.SHA256]::Create()
    try {
        foreach ($kind in @('sites/site','applicationPools/add')) {
            foreach ($node in $document.SelectNodes('/configuration/system.applicationHost/' + $kind)) {
                if ($node.GetAttribute('name') -eq $siteName) { continue }
                $result[$kind + ':' + $node.GetAttribute('name')] = [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($node.OuterXml))).Replace('-','')
            }
        }
    } finally { $sha.Dispose() }
    return $result
}

function Assert-Layout {
    $observed = Read-Layout
    foreach ($entry in $state.existingLayout.PSObject.Properties) {
        if (-not $observed.ContainsKey($entry.Name) -or $observed[$entry.Name] -ne $entry.Value) { throw 'Existing IIS layout changed; no global restore is attempted.' }
    }
}

function Get-OtherAddresses([ipaddress]$Address) {
    $bytes = $Address.GetAddressBytes(); [array]::Reverse($bytes); $value = [BitConverter]::ToUInt32($bytes,0)
    function Format-Address([uint32]$Value) { $part = [BitConverter]::GetBytes($Value); [array]::Reverse($part); ([ipaddress]::new($part)).IPAddressToString }
    if ($value -gt 0) { '0.0.0.0-' + (Format-Address ($value - 1)) }
    if ($value -lt [uint32]::MaxValue) { (Format-Address ($value + 1)) + '-255.255.255.255' }
}

function Get-OwnedService {
    $service = Get-CimInstance Win32_Service -Filter "Name='$serviceName'"
    if ($null -ne $service -and ($service.PathName -ne ('"' + (Join-Path $root 'service\Pcmrp.BridgeService.exe') + '"') -or
        $service.StartName -ne ('NT SERVICE\' + $serviceName))) { throw 'Service name is not owned by this proof.' }
    return $service
}

function Assert-OwnedIis($Manager) {
    $site = $Manager.Sites[$siteName]; $pool = $Manager.ApplicationPools[$siteName]
    if ($null -ne $site) {
        if ($null -eq $pool -or $site.Applications.Count -ne 1 -or $site.Applications['/'].ApplicationPoolName -ne $siteName -or
            $site.Applications['/'].VirtualDirectories.Count -ne 1 -or $site.Applications['/'].VirtualDirectories['/'].PhysicalPath -ne (Join-Path $root 'site') -or
            $site.Bindings.Count -ne 1 -or $site.Bindings[0].Protocol -ne 'https' -or $site.Bindings[0].BindingInformation -ne ($state.address + ':' + $publicPort + ':')) { throw 'IIS proof ownership changed.' }
        $hash = $site.Bindings[0].CertificateHash
        if ($null -ne $hash -and $hash.Length -gt 0 -and [BitConverter]::ToString($hash).Replace('-','') -ne $state.publicCertificate) { throw 'Proof TLS binding changed.' }
    }
    foreach ($other in $Manager.Sites) {
        foreach ($application in $other.Applications) {
            if ($other.Name -ne $siteName -and $application.ApplicationPoolName -eq $siteName) { throw 'Proof pool is shared with another site.' }
        }
    }
}

function Assert-OwnedRule([string]$Name, [string]$Action, [string[]]$Remote) {
    $found = 0
    foreach ($store in @('PersistentStore','ActiveStore')) {
        $rules = @(Get-NetFirewallRule -PolicyStore $store | Where-Object Name -eq $Name)
        if ($rules.Count -eq 0) { continue }
        if ($rules.Count -ne 1) { throw 'Ambiguous proof firewall name.' }
        $rule = $rules[0]; $ports = $rule | Get-NetFirewallPortFilter; $addresses = $rule | Get-NetFirewallAddressFilter
        $program = $rule | Get-NetFirewallApplicationFilter; $service = $rule | Get-NetFirewallServiceFilter
        if ($rule.Description -ne $state.token -or $rule.Direction -ne 'Inbound' -or $rule.Action -ne $Action -or $rule.Profile -ne 'Any' -or
            $program.Program -ne 'Any' -or $service.Service -ne 'Any' -or $ports.Protocol -ne 'TCP' -or [string]$ports.LocalPort -ne [string]$publicPort -or
            [string]$ports.RemotePort -ne 'Any' -or [string]$addresses.LocalAddress -ne $state.address -or
            (@($addresses.RemoteAddress | Sort-Object) -join ',') -ne (@($Remote | Sort-Object) -join ',')) { throw 'Proof firewall ownership changed.' }
        $found++
    }
    if ($found -eq 1) { throw 'Proof firewall effective and persistent policies differ.' }
    return $found -eq 2
}

function Disable-Bridge {
    $failures = [Collections.Generic.List[string]]::new()
    try {
        if (Assert-OwnedRule $allowName 'Allow' @($state.client)) { Disable-NetFirewallRule -Name $allowName -PolicyStore PersistentStore | Out-Null }
    } catch { $failures.Add('allow rule containment') }
    $manager = $null
    try {
        $manager = New-BridgeManager
        Assert-OwnedIis $manager
        if ($manager.Sites[$siteName]) {
            try { $manager.Sites[$siteName].ServerAutoStart = $false; $manager.CommitChanges() } catch { $failures.Add('site automatic start') }
            try { if ($manager.Sites[$siteName].State -ne 'Stopped') { $manager.Sites[$siteName].Stop() | Out-Null } } catch { $failures.Add('site stop') }
        }
        if ($manager.ApplicationPools[$siteName]) {
            try { if ($manager.ApplicationPools[$siteName].State -ne 'Stopped') { $manager.ApplicationPools[$siteName].Stop() | Out-Null } } catch { $failures.Add('pool stop') }
        }
    } catch { $failures.Add('IIS ownership/availability') } finally { if ($null -ne $manager) { $manager.Dispose() } }
    try {
        $service = Get-OwnedService
        if ($null -ne $service) {
            try { Set-Service -Name $serviceName -StartupType Disabled } catch { $failures.Add('service startup disable') }
            try {
                $control = Get-Service -Name $serviceName
                if ($control.Status -ne 'Stopped') { $control.Stop(); $control.WaitForStatus('Stopped', [TimeSpan]::FromSeconds(20)) }
            } catch { $failures.Add('service stop') }
        }
    } catch { $failures.Add('service stop/disable') }
    if ($failures.Count -ne 0) { throw ('Containment needs inspection: ' + ($failures -join ', ')) }
}

function Fail-BridgeOperation($OriginalError) {
    # Containment is independent of writable evidence storage.
    try { Disable-Bridge } catch { Write-Warning $_.Exception.Message }
    $state.phase = 'failed-inspect-before-retry'
    try { Save-State } catch { Write-Warning 'Failure state could not be saved; inspect retained resources.' }
    throw $OriginalError
}

function Read-Status {
    $manager = New-BridgeManager
    try {
        Assert-OwnedIis $manager
        $site = $manager.Sites[$siteName]; $pool = $manager.ApplicationPools[$siteName]; $service = Get-OwnedService
        $allowEnabled = @(Get-NetFirewallRule -PolicyStore ActiveStore | Where-Object { $_.Name -eq $allowName -and $_.Enabled -eq 'True' }).Count -ne 0
        $layout = $true; try { Assert-Layout } catch { $layout = $false }
        $listeners = @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object Port -in @(18444,18445))
        $supervisor = $null
        if (Test-Path -LiteralPath (Join-Path $root 'runtime\supervisor.json')) {
            try {
                $report=Join-Path $root 'runtime\supervisor.json'
                Assert-NormalPath $report
                if ((Get-Item -LiteralPath $report).Length -gt 2048) { throw 'Invalid supervisor report size.' }
                $value=Get-Content -LiteralPath $report -Raw | ConvertFrom-Json
                if ($value.synthetic -ne $true -or $value.phase -notin @('running','stopped','startup_failed') -or
                    $value.jobEmpty -isnot [bool] -or $value.forcedStop -isnot [bool]) { throw 'Invalid supervisor report.' }
                $supervisor=@{phase=$value.phase; jobEmpty=$value.jobEmpty; forcedStop=$value.forcedStop; bootToken=$value.bootToken}
            } catch { $supervisor = @{ phase='unreadable'; jobEmpty=$false } }
        }
        $processesVerified = Test-ProcessCleanup $supervisor
        $disabled = $processesVerified -and ($null -eq $site -or ($site.State -eq 'Stopped' -and -not $site.ServerAutoStart)) -and
            ($null -eq $pool -or $pool.State -eq 'Stopped') -and ($null -eq $service -or ($service.State -eq 'Stopped' -and $service.StartMode -eq 'Disabled')) -and
            -not $allowEnabled -and $listeners.Count -eq 0
        [ordered]@{
            phase = $state.phase; disabledVerified = $disabled; existingLayoutUnchanged = $layout
            endpoint = ('https://' + $state.address + ':' + $publicPort)
            siteState = $(if ($site) { [string]$site.State } else { $null })
            poolState = $(if ($pool) { [string]$pool.State } else { $null })
            serviceState = $(if ($service) { $service.State } else { $null })
            serviceStart = $(if ($service) { $service.StartMode } else { $null })
            processCleanupVerified = $processesVerified
            supervisor = $supervisor
            scope = 'Owned synthetic bridge only; no application or SQL access'
        }
    } finally { $manager.Dispose() }
}

function Test-ProcessCleanup($Supervisor) {
    # A fresh install has never launched a worker. Every attempted boot after
    # that requires its own successful receipt, never an old boot's status.
    if ($state.bootToken -eq '') { return $true }
    return $null -ne $Supervisor -and $Supervisor.ContainsKey('bootToken') -and
        $Supervisor.bootToken -eq $state.bootToken -and $Supervisor.phase -in @('stopped','startup_failed') -and
        $Supervisor.jobEmpty -eq $true
}

function Get-WebConfig {
    $audiencePath = [Security.SecurityElement]::Escape((Join-Path $root 'runtime\audience.txt'))
    @"
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <appSettings>
    <add key="ProofPublicAuthority" value="$($state.address):18445" />
    <add key="ProofBackendOrigin" value="https://127.0.0.1:18444/" />
    <add key="ProofBackendCertificateSha256" value="$($state.backendCertificate)" />
    <add key="ProofSigningCertificate" value="$($state.signingCertificate)" />
    <add key="ProofBootAudiencePath" value="$audiencePath" />
  </appSettings>
  <runtime><assemblyBinding xmlns="urn:schemas-microsoft-com:asm.v1">
    <dependentAssembly><assemblyIdentity name="System.Buffers" publicKeyToken="cc7b13ffcd2ddd51" culture="neutral" /><bindingRedirect oldVersion="0.0.0.0-4.0.5.0" newVersion="4.0.5.0" /></dependentAssembly>
    <dependentAssembly><assemblyIdentity name="System.Memory" publicKeyToken="cc7b13ffcd2ddd51" culture="neutral" /><bindingRedirect oldVersion="0.0.0.0-4.0.5.0" newVersion="4.0.5.0" /></dependentAssembly>
    <dependentAssembly><assemblyIdentity name="System.Numerics.Vectors" publicKeyToken="b03f5f7f11d50a3a" culture="neutral" /><bindingRedirect oldVersion="0.0.0.0-4.1.6.0" newVersion="4.1.6.0" /></dependentAssembly>
    <dependentAssembly><assemblyIdentity name="System.Runtime.CompilerServices.Unsafe" publicKeyToken="b03f5f7f11d50a3a" culture="neutral" /><bindingRedirect oldVersion="0.0.0.0-6.0.3.0" newVersion="6.0.3.0" /></dependentAssembly>
  </assemblyBinding></runtime>
  <system.web>
    <authentication mode="Windows" /><identity impersonate="false" />
    <compilation debug="false" targetFramework="4.8.1" /><customErrors mode="On" />
    <httpRuntime targetFramework="4.8.1" executionTimeout="10" maxRequestLength="1" enableVersionHeader="false" />
  </system.web>
  <system.webServer>
    <handlers><clear /><add name="SyntheticPythonBridge" path="*" verb="*" type="Pcmrp.BridgeProof.BridgeHandler, Pcmrp.BridgeProof" resourceType="Unspecified" preCondition="integratedMode" /></handlers>
    <security><requestFiltering><requestLimits maxAllowedContentLength="1024" maxUrl="128" maxQueryString="128" /></requestFiltering></security>
    <httpErrors errorMode="Custom" existingResponse="PassThrough" />
    <urlCompression doStaticCompression="false" doDynamicCompression="false" />
  </system.webServer>
</configuration>
"@
}

function Assert-Prerequisites {
    if ((Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full' -Name Release) -lt 533320) { throw 'Required Framework runtime is missing; no installation attempted.' }
    foreach ($name in @('IIS-WebServerRole','IIS-WindowsAuthentication','IIS-ASPNET45','IIS-NetFxExtensibility45')) {
        if ((Get-WindowsOptionalFeature -Online -FeatureName $name).State -ne 'Enabled') { throw 'Required IIS feature is missing; no feature servicing attempted.' }
    }
    foreach ($profile in Get-NetFirewallProfile -PolicyStore ActiveStore) {
        if ($profile.Enabled -ne 'True' -or $profile.DefaultInboundAction -ne 'Block' -or $profile.AllowInboundRules -ne 'True' -or $profile.AllowLocalFirewallRules -ne 'True') { throw 'Firewall policy does not match the isolated proof prerequisites.' }
    }
}

function Invoke-OwnedExecutable([string]$Path, [string]$Arguments, [int]$Seconds) {
    $process = [Diagnostics.Process]::new()
    try {
        $process.StartInfo.FileName = $Path; $process.StartInfo.Arguments = $Arguments
        $process.StartInfo.UseShellExecute = $false; $process.StartInfo.CreateNoWindow = $true
        if (-not $process.Start()) { throw 'Owned preparation process did not start.' }
        if (-not $process.WaitForExit($Seconds * 1000)) {
            $process.Kill(); $process.WaitForExit(5000) | Out-Null
            throw 'Owned preparation process exceeded its deadline.'
        }
        if ($process.ExitCode -ne 0) { throw ('Owned preparation process failed with exit code ' + $process.ExitCode) }
    } finally { $process.Dispose() }
}

function New-KeySecurity([Security.Principal.SecurityIdentifier]$Reader) {
    $security = [Security.AccessControl.FileSecurity]::new()
    $security.SetAccessRuleProtection($true,$false); $security.SetOwner($adminSid)
    foreach ($sid in @($adminSid,$systemSid)) { $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','Allow')) }
    if ($null -ne $Reader) { $security.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($Reader,'Read','Allow')) }
    return $security
}

function Install-Bridge {
    Assert-Prerequisites
    if ($null -eq $ClientAddress -or $ClientAddress.AddressFamily -ne 'InterNetwork' -or
        $AllowedSid -notmatch '^S-1-5-21-(?:[0-9]{1,10}-){3}[0-9]{1,10}$') { throw 'Explicit client address and personal SID are required.' }
    # Resolve the already-existing personal account; do not create or alter one.
    $person = [Security.Principal.SecurityIdentifier]::new($AllowedSid)
    $null = $person.Translate([Security.Principal.NTAccount])
    if (Test-Path -LiteralPath $root) { throw 'Proof root already exists; no automatic adoption or repair.' }
    if (@(Get-Service | Where-Object Name -eq $serviceName).Count -ne 0 -or
        @(Get-NetFirewallRule | Where-Object Name -in @($allowName,$blockName)).Count -ne 0) { throw 'Prospective service or firewall name is already used.' }
    if (@([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object Port -in @(18444,18445)).Count -ne 0) { throw 'Prospective proof port is occupied.' }
    $ssl = & (Join-Path $env:windir 'System32\netsh.exe') http show sslcert 2>&1
    if ($LASTEXITCODE -ne 0 -or ($ssl -join "`n") -match ':18445(\s|$)') { throw 'Cannot establish a free public TLS registration.' }
    $manager = New-BridgeManager
    try {
        if ($manager.Sites[$siteName] -or $manager.ApplicationPools[$siteName]) { throw 'Prospective IIS names already exist.' }
        foreach ($site in $manager.Sites) {
            if (@($site.Bindings | Where-Object { $null -ne $_.EndPoint -and $_.EndPoint.Port -eq $publicPort }).Count) { throw 'An existing IIS binding reserves the proof port.' }
        }
    } finally { $manager.Dispose() }
    New-Item -ItemType Directory -Path $root | Out-Null
    Set-PrivateAcl $root
    $script:state = [pscustomobject]@{
        schema='bridge-owner-1'; token=[guid]::NewGuid().ToString('N'); phase='installing'
        address=$ExpectedAddress.IPAddressToString; client=$ClientAddress.IPAddressToString; allowedSid=$AllowedSid
        packageIdentity=$ExpectedManifestSha256.ToUpperInvariant(); existingLayout=[pscustomobject](Read-Layout)
        publicCertificate=''; publicSha256=''; signingCertificate=''; signingKeyPath=''; backendCertificate=''
        poolSid=''; serviceSid=''; configurationFiles=@(); bootToken=''
    }
    Save-State
    try {
        foreach ($name in @('service','worker','site','site\bin','backend','runtime','runtime\temp')) {
            $path = Join-Path $root $name; New-Item -ItemType Directory -Path $path -Force | Out-Null; Set-PrivateAcl $path
        }
        foreach ($file in $package.files) {
            $destination = Join-Path $root $file.path
            $parent = Split-Path -Parent $destination
            if (-not (Test-Path -LiteralPath $parent)) { New-Item -ItemType Directory -Path $parent -Force | Out-Null }
            Copy-Item -LiteralPath (Join-Path (Join-Path $PSScriptRoot 'payload') $file.path) -Destination $destination
        }
        Assert-InstalledPayload
        Invoke-OwnedExecutable (Join-Path $root 'service\Pcmrp.BridgeService.exe') '--register' 15
        $service = Get-OwnedService
        if ($null -eq $service -or $service.StartMode -ne 'Disabled' -or $service.State -ne 'Stopped') { throw 'New service was not created disabled/stopped.' }
        $state.serviceSid = ([Security.Principal.NTAccount]::new('NT SERVICE\' + $serviceName)).Translate([Security.Principal.SecurityIdentifier]).Value
        $manager = New-BridgeManager
        try {
            $pool = $manager.ApplicationPools.Add($siteName)
            $pool.AutoStart = $false; $pool.ManagedRuntimeVersion = 'v4.0'; $pool.ManagedPipelineMode = 'Integrated'
            $pool.ProcessModel.IdentityType = 'ApplicationPoolIdentity'; $pool.ProcessModel.MaxProcesses = 1
            $pool.ProcessModel.LoadUserProfile = $false; $pool.ProcessModel.IdleTimeout = [TimeSpan]::Zero
            $pool.Enable32BitAppOnWin64 = $false; $pool.QueueLength = 10; $pool.Recycling.DisallowOverlappingRotation = $true
            $manager.CommitChanges()
        } finally { $manager.Dispose() }
        $poolSid = ([Security.Principal.NTAccount]::new('IIS AppPool\' + $siteName)).Translate([Security.Principal.SecurityIdentifier])
        $state.poolSid = $poolSid.Value; Save-State
        $signing = New-SelfSignedCertificate -Type Custom -Subject 'CN=PCMRP bridge assertion signing' -CertStoreLocation 'Cert:\LocalMachine\My' -Provider 'Microsoft Software Key Storage Provider' -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyExportPolicy NonExportable -KeyUsage DigitalSignature -NotAfter (Get-Date).AddDays(7) -FriendlyName ('PCMRP bridge signing ' + $state.token) -SecurityDescriptor (New-KeySecurity $poolSid)
        $state.signingCertificate = $signing.Thumbprint
        $signingKey = [Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($signing)
        try {
            if ($signingKey -isnot [Security.Cryptography.RSACng]) { throw 'Expected machine CNG signing key.' }
            $state.signingKeyPath = Join-Path (Join-Path $env:ProgramData 'Microsoft\Crypto\Keys') $signingKey.Key.UniqueName
        } finally { $signingKey.Dispose() }
        [IO.File]::WriteAllBytes((Join-Path $root 'signing-public.cer'), $signing.Export('Cert'))
        Save-State
        Invoke-OwnedExecutable (Join-Path $root 'worker\BridgePythonWorker.exe') ('--initialize --root "' + $root + '" --allowed-sid ' + $state.allowedSid) 30
        $pem = [IO.File]::ReadAllText((Join-Path $root 'backend\tls.pem'))
        $der = [Convert]::FromBase64String(($pem -replace '-----BEGIN CERTIFICATE-----|-----END CERTIFICATE-----|\s',''))
        $sha = [Security.Cryptography.SHA256]::Create()
        try { $state.backendCertificate = [BitConverter]::ToString($sha.ComputeHash($der)).Replace('-','') } finally { $sha.Dispose() }
        $certificate = New-SelfSignedCertificate -Type Custom -Subject 'CN=PCMRP isolated Python bridge' -CertStoreLocation 'Cert:\LocalMachine\My' -Provider 'Microsoft Software Key Storage Provider' -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyExportPolicy NonExportable -KeyUsage DigitalSignature,KeyEncipherment -NotAfter (Get-Date).AddDays(7) -FriendlyName ('PCMRP bridge TLS ' + $state.token) -SecurityDescriptor (New-KeySecurity $null) -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.1',('2.5.29.17={text}IPAddress=' + $state.address))
        $state.publicCertificate = $certificate.Thumbprint
        [IO.File]::WriteAllBytes((Join-Path $root 'server.cer'),$certificate.Export('Cert'))
        $state.publicSha256 = (Get-FileHash -LiteralPath (Join-Path $root 'server.cer') -Algorithm SHA256).Hash
        [IO.File]::WriteAllText((Join-Path $root 'site\web.config'),(Get-WebConfig),[Text.UTF8Encoding]::new($false))
        foreach ($group in @('service','worker','backend','site','runtime')) {
            $grants = Get-DirectoryGrants $group
            $path = Join-Path $root $group
            Set-PrivateAcl $path $grants
            foreach ($item in Get-ChildItem -LiteralPath $path -Recurse -Force) { Set-PrivateAcl $item.FullName $grants }
        }
        Set-PrivateAcl (Join-Path $root 'runtime\temp') @{ $state.serviceSid = 'Modify' }
        Set-PrivateAcl $root @{ $state.serviceSid = 'ReadAndExecute'; $state.poolSid = 'ReadAndExecute' }
        foreach ($name in @('server.cer','signing-public.cer')) { Set-PrivateAcl (Join-Path $root $name) }
        $state.configurationFiles = @(foreach ($name in @('site/web.config','backend/backend.json','backend/signer-public.pem','backend/tls.pem','backend/tls-key.pem','server.cer','signing-public.cer')) {
            [pscustomobject]@{ path=$name; sha256=(Get-FileHash -LiteralPath (Join-Path $root $name) -Algorithm SHA256).Hash }
        })
        Save-State
        $manager = New-BridgeManager
        try {
            $site = $manager.Sites.Add($siteName,'https',($state.address + ':' + $publicPort + ':'),(Join-Path $root 'site'))
            $site.ServerAutoStart = $false; $site.Applications['/'].ApplicationPoolName = $siteName
            $site.Limits.MaxConnections = 8; $site.Limits.ConnectionTimeout = [TimeSpan]::FromSeconds(10)
            $config = $manager.GetApplicationHostConfiguration()
            $config.GetSection('system.webServer/security/authentication/anonymousAuthentication',$siteName)['enabled'] = $false
            $windows = $config.GetSection('system.webServer/security/authentication/windowsAuthentication',$siteName)
            $windows['enabled'] = $true; $windows['useKernelMode'] = $true
            $windows.GetChildElement('extendedProtection')['tokenChecking'] = 2
            $providers = $windows.GetCollection('providers'); $providers.Clear()
            foreach ($provider in @('Negotiate','NTLM')) { $entry=$providers.CreateElement('add'); $entry['value']=$provider; $providers.Add($entry) }
            $manager.CommitChanges()
        } finally { $manager.Dispose() }
        $appId = ([guid]::ParseExact($state.token,'N')).ToString('B')
        $null = & (Join-Path $env:windir 'System32\netsh.exe') http add sslcert ('ipport=' + $state.address + ':' + $publicPort) ('certhash=' + $state.publicCertificate) ('appid=' + $appId) certstorename=MY
        if ($LASTEXITCODE -ne 0) { throw 'Owned HTTP.sys TLS registration failed.' }
        New-NetFirewallRule -Name $blockName -DisplayName $blockName -Description $state.token -Direction Inbound -Action Block -Profile Any -Protocol TCP -LocalAddress $state.address -LocalPort $publicPort -RemoteAddress @(Get-OtherAddresses ([ipaddress]$state.client)) -Enabled True | Out-Null
        New-NetFirewallRule -Name $allowName -DisplayName $allowName -Description $state.token -Direction Inbound -Action Allow -Profile Any -Protocol TCP -LocalAddress $state.address -LocalPort $publicPort -RemoteAddress $state.client -Enabled False | Out-Null
        Assert-Layout
        $state.phase = 'disabled'; Save-State
        $status = Read-Status
        if (-not $status.disabledVerified) { throw 'New proof resources are not verified disabled.' }
        return $status
    } catch {
        Fail-BridgeOperation $_
    }
}

function Assert-StartEnrollment {
    if ($state.phase -ne 'disabled') { throw 'Activation requires a verified disabled enrollment.' }
    Assert-Prerequisites
    Assert-Layout
    Assert-InstalledPayload
    if (-not (Read-Status).disabledVerified) { throw 'Owned resources are not disabled.' }
    Assert-PrivateAcl $root @{ $state.serviceSid='ReadAndExecute'; $state.poolSid='ReadAndExecute' }
    Assert-PrivateAcl $statePath
    foreach ($group in @('service','worker','backend','site','runtime')) {
        $path = Join-Path $root $group; $grants = Get-DirectoryGrants $group
        Assert-PrivateAcl $path $grants
        if ($group -ne 'runtime') {
            foreach ($item in Get-ChildItem -LiteralPath $path -Recurse -Force) { Assert-PrivateAcl $item.FullName $grants }
        }
    }
    Assert-PrivateAcl (Join-Path $root 'runtime\temp') @{ $state.serviceSid='Modify' }
    foreach ($file in $state.configurationFiles) {
        $path = Join-Path $root $file.path
        Assert-NormalPath $path
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -ne $file.sha256) { throw 'Enrolled configuration changed.' }
    }
    foreach ($kind in @('signing','TLS')) {
        $thumbprint = if ($kind -eq 'signing') { $state.signingCertificate } else { $state.publicCertificate }
        $certificate = Get-Item -LiteralPath ('Cert:\LocalMachine\My\' + $thumbprint)
        if (-not $certificate.HasPrivateKey -or $certificate.FriendlyName -ne ('PCMRP bridge ' + $kind + ' ' + $state.token) -or
            $certificate.NotBefore -gt (Get-Date) -or $certificate.NotAfter -lt (Get-Date).AddMinutes(35)) { throw 'Enrolled certificate is unavailable or expired.' }
    }
    Assert-PrivateAcl $state.signingKeyPath @{ $state.poolSid='Read' }
    if (-not (Assert-OwnedRule $allowName 'Allow' @($state.client)) -or
        -not (Assert-OwnedRule $blockName 'Block' @(Get-OtherAddresses ([ipaddress]$state.client)))) { throw 'Required proof firewall rules are missing.' }
    foreach ($store in @('PersistentStore','ActiveStore')) {
        $rules = @(Get-NetFirewallRule -PolicyStore $store | Where-Object Name -in @($allowName,$blockName))
        if (@($rules | Where-Object { ($_.Name -eq $allowName -and $_.Enabled -ne 'False') -or ($_.Name -eq $blockName -and $_.Enabled -ne 'True') }).Count) { throw 'Proof firewall state changed.' }
    }
    $manager = New-BridgeManager
    try {
        Assert-OwnedIis $manager
        $site = $manager.Sites[$siteName]; $pool = $manager.ApplicationPools[$siteName]
        if ($null -eq $site -or $null -eq $pool -or $null -eq (Get-OwnedService)) { throw 'Owned host resources are missing.' }
        $binding = $site.Bindings[0]
        if ($null -eq $binding.CertificateHash -or [BitConverter]::ToString($binding.CertificateHash).Replace('-','') -ne $state.publicCertificate -or
            $binding.CertificateStoreName -ne 'MY' -or [int]$binding.SslFlags -ne 0) { throw 'Enrolled public TLS binding changed.' }
        if ($pool.AutoStart -or $pool.ManagedRuntimeVersion -ne 'v4.0' -or $pool.ManagedPipelineMode -ne 'Integrated' -or
            $pool.ProcessModel.IdentityType -ne 'ApplicationPoolIdentity' -or $pool.ProcessModel.MaxProcesses -ne 1 -or
            $pool.ProcessModel.LoadUserProfile -or $pool.ProcessModel.IdleTimeout -ne [TimeSpan]::Zero -or $pool.Enable32BitAppOnWin64 -or
            $pool.QueueLength -ne 10 -or -not $pool.Recycling.DisallowOverlappingRotation -or $site.Limits.MaxConnections -ne 8 -or
            $site.Limits.ConnectionTimeout -ne [TimeSpan]::FromSeconds(10)) { throw 'Enrolled IIS process limits changed.' }
        $configuration = $manager.GetApplicationHostConfiguration()
        $anonymous = $configuration.GetSection('system.webServer/security/authentication/anonymousAuthentication',$siteName)
        $windows = $configuration.GetSection('system.webServer/security/authentication/windowsAuthentication',$siteName)
        if ($anonymous['enabled'] -or -not $windows['enabled'] -or -not $windows['useKernelMode'] -or
            [int]$windows.GetChildElement('extendedProtection')['tokenChecking'] -ne 2 -or
            (@($windows.GetCollection('providers') | ForEach-Object { [string]$_['value'] }) -join ',') -ne 'Negotiate,NTLM') { throw 'Enrolled Windows authentication changed.' }
    } finally { $manager.Dispose() }
}

function Clear-OwnedRuntime {
    # The service must be stopped and disabled before this routine is called.
    # Reject unknown children; remove only these individual generated files.
    $runtime = (Resolve-Path -LiteralPath (Join-Path $root 'runtime')).ProviderPath
    $names = @('ready.json','ready.json.next','audience.txt','audience.txt.next','stop.request','supervisor.json','supervisor.json.next','supervisor.launch','boot.id')
    $items = @(Get-ChildItem -LiteralPath $runtime -Force)
    foreach ($item in $items) {
        Assert-NormalPath $item.FullName
        if (-not $item.PSIsContainer -and $item.DirectoryName -ne $runtime) { throw 'Unexpected runtime path.' }
        if ($item.PSIsContainer) {
            if ($item.Name -ne 'temp' -or @(Get-ChildItem -LiteralPath $item.FullName -Force).Count) { throw 'Unexpected runtime directory contents; inspect before retry.' }
        } elseif ($item.Name -notin $names) { throw 'Unexpected runtime file; inspect before retry.' }
    }
    foreach ($item in $items | Where-Object { -not $_.PSIsContainer }) { Remove-Item -LiteralPath $item.FullName }
}

function Prepare-OwnedBoot {
    Clear-OwnedRuntime
    $state.bootToken=[guid]::NewGuid().ToString('N')
    $path=Join-Path $root 'runtime\boot.id'
    [IO.File]::WriteAllText($path,$state.bootToken,[Text.UTF8Encoding]::new($false))
    Set-PrivateAcl $path @{ $state.serviceSid='Read' }
    $state.phase = 'starting'; Save-State
}

function Start-Bridge {
    Assert-StartEnrollment
    Prepare-OwnedBoot
    try {
        Set-Service -Name $serviceName -StartupType Manual
        $control = Get-Service -Name $serviceName
        $control.Start(); $control.WaitForStatus('Running',[TimeSpan]::FromSeconds(25))
        $ready = Get-Content -LiteralPath (Join-Path $root 'runtime\ready.json') -Raw | ConvertFrom-Json
        if ($ready.endpoint -ne 'https://127.0.0.1:18444/' -or $ready.certificate_sha256 -ne $state.backendCertificate -or
            $ready.audience -notmatch '^urn:pcmrp:python-bridge-proof:[a-f0-9]{32}$') { throw 'Private worker readiness differs from enrollment.' }
        $manager = New-BridgeManager
        try {
            Assert-OwnedIis $manager
            $manager.ApplicationPools[$siteName].Start() | Out-Null
            $manager.Sites[$siteName].Start() | Out-Null
        } finally { $manager.Dispose() }
        Enable-NetFirewallRule -Name $allowName -PolicyStore PersistentStore | Out-Null
        $state.phase = 'ready-for-client-verification'; Save-State
        $settling=[Diagnostics.Stopwatch]::StartNew()
        do {
            $status = Read-Status
            if (-not $status.existingLayoutUnchanged) { throw 'Existing IIS layout changed during activation.' }
            $running=$status.serviceState -eq 'Running' -and $status.siteState -eq 'Started' -and $status.poolState -eq 'Started'
            if ($running) { break }
            Start-Sleep -Milliseconds 250
        } while ($settling.Elapsed.TotalSeconds -lt 10)
        if (-not $running) { throw 'Activated host state did not settle.' }
        [ordered]@{
            status=$state.phase; endpoint=$status.endpoint; certificateSha256=$state.publicSha256
            publicCertificateBase64=[Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $root 'server.cer')))
            allowedSid=$state.allowedSid; serviceIdentity=('NT SERVICE\' + $serviceName)
            workerLifetimeMinutes=30; automaticStart=$false
            next='Run the prepared client verification, then Mode Disable. No application or SQL access.'
        }
    } catch {
        Fail-BridgeOperation $_
    }
}

# Tests extract these functions from the AST without executing this preamble.
# Containment remains available even if a payload file is missing or damaged.
if ($Mode -in @('Install','Start')) { $package = Read-Package }
if ($Mode -ne 'Install') {
    Assert-PrivateAcl $statePath
    $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    if ($state.schema -ne 'bridge-owner-1' -or $state.address -ne $ExpectedAddress.IPAddressToString -or
        $state.packageIdentity -ne $ExpectedManifestSha256.ToUpperInvariant()) { throw 'Ownership enrollment differs from reviewed package/host.' }
    if ($Mode -eq 'Status') { Read-Status | ConvertTo-Json -Depth 8; exit }
    if ($Mode -eq 'Disable') {
        Disable-Bridge
        for ($attempt = 0; $attempt -lt 40; $attempt++) {
            $status = Read-Status
            if ($status.disabledVerified) { break }
            Start-Sleep -Milliseconds 250
        }
        if (-not $status.disabledVerified) { throw 'Owned containment remains unverified. Run Status.' }
        $state.phase = 'disabled'; Save-State
        Read-Status | ConvertTo-Json -Depth 8
        exit
    }
}
if ($Mode -eq 'Install') { Install-Bridge | ConvertTo-Json -Depth 8 }
elseif ($Mode -eq 'Start') { Start-Bridge | ConvertTo-Json -Depth 8 }
