#requires -Version 5.1
<#
Synthetic IIS proof only. Run locally as Administrator on the intended VM.
Install -EnableMissingFeatures explicitly permits Windows feature servicing, which may recycle IIS.
No automatic reboot, SQL/data access, production-site edit, global restore, or feature removal.
Disable stops only the verified owned site/pool and disables its allow rule; artifacts are retained.
#>
[CmdletBinding()]
param(
    [ValidateSet('Install','RepairQueueLength','RepairTlsBinding','Resume','Status','Disable')][string]$Mode = 'Status',
    [Parameter(Mandatory)][ipaddress]$ExpectedAddress,
    [ipaddress]$ClientAddress,
    [string]$AllowedAccount,
    [switch]$EnableMissingFeatures
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$siteName = 'PCMRP-Identity-Proof'
$poolName = 'PCMRP-Identity-Proof'
$port = 18443
$root = Join-Path $env:ProgramData 'PCMRPIdentityProof'
$content = Join-Path $root 'site'
$statePath = Join-Path $root 'ownership.json'
$configPath = Join-Path $env:windir 'System32\inetsrv\config\applicationHost.config'
$allowRule = 'PCMRP-Identity-Proof-Allow'
$blockRule = 'PCMRP-Identity-Proof-BlockOthers'
$features = @('IIS-WindowsAuthentication','IIS-ASPNET45','IIS-NetFxExtensibility45')
$adminSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole($adminSid) -or -not [Environment]::Is64BitProcess) {
    throw 'Run in 64-bit Administrator PowerShell inside the intended VM.'
}
if ($ExpectedAddress.AddressFamily -ne 'InterNetwork' -or
    ($Mode -in @('Install','RepairQueueLength','RepairTlsBinding','Resume') -and -not (Get-NetIPAddress -AddressFamily IPv4 | Where-Object IPAddress -eq $ExpectedAddress.IPAddressToString))) {
    throw 'Expected VM address is not assigned locally. No changes made.'
}
Add-Type -Path (Join-Path $env:windir 'System32\inetsrv\Microsoft.Web.Administration.dll')
$machineGuid = Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid

function Set-ProofAcl([string]$Path, [Security.Principal.SecurityIdentifier]$Reader) {
    $directory = (Get-Item -LiteralPath $Path).PSIsContainer
    $acl = if ($directory) { [Security.AccessControl.DirectorySecurity]::new() } else { [Security.AccessControl.FileSecurity]::new() }
    $inheritance = if ($directory) { 'ContainerInherit,ObjectInherit' } else { 'None' }
    $acl.SetAccessRuleProtection($true,$false)
    $acl.SetOwner($adminSid)
    foreach ($sid in @($adminSid,$systemSid)) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl',$inheritance,'None','Allow'))
    }
    if ($Reader) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($Reader,'ReadAndExecute',$inheritance,'None','Allow'))
    }
    Set-Acl -LiteralPath $Path -AclObject $acl
}

function Assert-PrivatePath([string]$Path, [Security.Principal.SecurityIdentifier]$Reader) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Owned path is a reparse point.' }
    $acl = Get-Acl -LiteralPath $Path
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($adminSid.Value,$systemSid.Value)) { throw 'Untrusted ownership record owner.' }
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($adminSid.Value,$systemSid.Value)) {
            $readRights = [Security.AccessControl.FileSystemRights]::ReadAndExecute -bor [Security.AccessControl.FileSystemRights]::Synchronize
            if ($null -ne $Reader -and $rule.IdentityReference.Value -eq $Reader.Value -and
                ($rule.FileSystemRights -band (-bnot $readRights)) -eq 0) { continue }
            throw 'Ownership record permits another identity access.'
        }
    }
}

function Read-Layout {
    $document = [xml](Get-Content -LiteralPath $configPath -Raw)
    $result = @{}
    foreach ($kind in @('sites/site','applicationPools/add')) {
        foreach ($node in $document.SelectNodes('/configuration/system.applicationHost/' + $kind)) {
            $result[$kind + ':' + $node.GetAttribute('name')] = $node.OuterXml
        }
    }
    return $result
}

function Assert-ExistingLayout($Before) {
    $after = Read-Layout
    foreach ($entry in $Before.PSObject.Properties) {
        if (-not $after.ContainsKey($entry.Name) -or $after[$entry.Name] -ne $entry.Value) {
            throw 'An existing IIS site or pool configuration changed. Inspect the protected backup; no global restore was attempted.'
        }
    }
}

function Save-State {
    $temporary = Join-Path $root 'ownership.next.json'
    $state | ConvertTo-Json -Depth 8 | Set-Content -LiteralPath $temporary -Encoding UTF8
    Set-ProofAcl $temporary
    Move-Item -LiteralPath $temporary -Destination $statePath -Force
}

function Get-OtherAddresses([ipaddress]$Address) {
    $bytes = $Address.GetAddressBytes()
    [array]::Reverse($bytes)
    $value = [BitConverter]::ToUInt32($bytes,0)
    function Format-Address([uint32]$Number) {
        $octets = [BitConverter]::GetBytes($Number)
        [array]::Reverse($octets)
        return ([ipaddress]::new($octets)).IPAddressToString
    }
    if ($value -gt 0) { '0.0.0.0-' + (Format-Address ($value - 1)) }
    if ($value -lt [uint32]::MaxValue) { (Format-Address ($value + 1)) + '-255.255.255.255' }
}

function Assert-ProofSite($Manager, [switch]$AllowMissingCertificate) {
    $site = $Manager.Sites[$siteName]
    if ($null -eq $site) { return }
    $binding = @($site.Bindings)
    if ($site.Applications.Count -ne 1 -or $site.Applications['/'].ApplicationPoolName -ne $poolName -or
        $site.Applications['/'].VirtualDirectories.Count -ne 1 -or
        $site.Applications['/'].VirtualDirectories['/'].PhysicalPath -ne $content -or
        $binding.Count -ne 1 -or $binding[0].Protocol -ne 'https' -or
        $binding[0].BindingInformation -ne ($state.address + ':' + $port + ':')) {
        throw 'Existing proof-name site does not match its ownership record. No site changes made.'
    }
    $certificateHash = $binding[0].CertificateHash
    if ($null -eq $certificateHash -or $certificateHash.Length -eq 0) {
        if (-not $AllowMissingCertificate) { throw 'Proof HTTPS certificate registration is missing. Activation refused.' }
    } elseif ([BitConverter]::ToString($certificateHash).Replace('-','') -ne $state.certificate) {
        throw 'Existing proof-name site certificate does not match its ownership record. No site changes made.'
    }
    foreach ($other in $Manager.Sites) {
        foreach ($application in $other.Applications) {
            if ($other.Name -ne $siteName -and $application.ApplicationPoolName -eq $poolName) {
                throw 'Another site uses the proof pool. No pool changes made.'
            }
        }
    }
}

function Assert-ProofRule([string]$Name, [string]$Action, [string[]]$Remote) {
    $found = 0
    foreach ($store in @('PersistentStore','ActiveStore')) {
        $rules = @(Get-NetFirewallRule -PolicyStore $store | Where-Object Name -eq $Name)
        if ($rules.Count -eq 0) { continue }
        if ($rules.Count -ne 1) { throw 'Ambiguous proof firewall rule.' }
        $found++
        $rule = $rules[0]
        $ports = $rule | Get-NetFirewallPortFilter
        $addresses = $rule | Get-NetFirewallAddressFilter
        $application = $rule | Get-NetFirewallApplicationFilter
        $service = $rule | Get-NetFirewallServiceFilter
        if ($rule.Description -ne $state.token -or $rule.Direction -ne 'Inbound' -or $rule.Action -ne $Action -or
            $rule.Profile -ne 'Any' -or $application.Program -ne 'Any' -or $service.Service -ne 'Any' -or
            $ports.Protocol -ne 'TCP' -or [string]$ports.LocalPort -ne [string]$port -or [string]$ports.RemotePort -ne 'Any' -or
            [string]$addresses.LocalAddress -ne $state.address -or
            (@($addresses.RemoteAddress | Sort-Object) -join ',') -ne (@($Remote | Sort-Object) -join ',')) {
            throw 'Proof firewall rule differs from its ownership record.'
        }
    }
    if ($found -eq 1) { throw 'Proof firewall rule is not present in both effective and persistent policy.' }
    return $found -eq 2
}

function Assert-FreeTlsPort {
    $result = Invoke-ProofNetsh @('http','show','sslcert')
    if ($result.exitCode -ne 0) { throw 'Cannot inspect HTTP.sys certificate bindings.' }
    if ($result.output -match (':' + $port + '(\s|$)')) { throw 'An HTTP.sys certificate binding already reserves the proof port.' }
}

function Invoke-ProofNetsh([string[]]$Arguments) {
    $output = & (Join-Path $env:windir 'System32\netsh.exe') @Arguments 2>&1
    return [pscustomobject]@{exitCode=$LASTEXITCODE; output=($output -join "`n")}
}

function Add-ProofTlsRegistration {
    # Add refuses an existing registration; never update or delete a shared binding.
    $applicationId = ([guid]::ParseExact($state.token,'N')).ToString('B')
    $result = Invoke-ProofNetsh @('http','add','sslcert',('ipport=' + $state.address + ':' + $port),
        ('certhash=' + $state.certificate),('appid=' + $applicationId),'certstorename=MY')
    if ($result.exitCode -ne 0) { throw ('HTTP.sys certificate registration failed: ' + $result.output) }
}

function New-ProofManager { return [Microsoft.Web.Administration.ServerManager]::new() }

function Get-ProofPoolSid {
    return ([Security.Principal.NTAccount]::new('IIS AppPool\' + $poolName)).Translate([Security.Principal.SecurityIdentifier])
}

function Set-ProofPoolSettings($Pool) {
    $Pool.ManagedRuntimeVersion = 'v4.0'
    $Pool.ManagedPipelineMode = 'Integrated'
    $Pool.ProcessModel.IdentityType = 'ApplicationPoolIdentity'
    $Pool.ProcessModel.MaxProcesses = 1
    $Pool.Enable32BitAppOnWin64 = $false
    $Pool.QueueLength = 10
}

function Assert-RepairEnrollment {
    if ($EnableMissingFeatures -or $state.phase -ne 'failed-inspect-before-retry' -or
        $state.client -ne $ClientAddress.IPAddressToString -or $state.allowedSid -ne $allowedSid) {
        throw 'Queue repair requires the recorded failed enrollment and does not permit feature servicing.'
    }
}

function Assert-NoProofIisResources($Manager) {
    if ($Manager.Sites[$siteName] -or $Manager.ApplicationPools[$poolName]) {
        throw 'Proof site/pool names already exist; no adoption or queue repair after IIS commit.'
    }
}

function Get-RepairCertificate([Security.Principal.SecurityIdentifier]$ContentReader) {
    if ($state.certificate -notmatch '^[A-Fa-f0-9]{40}$') { throw 'No recorded proof certificate to reuse.' }
    foreach ($path in @($content,(Join-Path $content 'bin'),(Join-Path $content 'bin\Pcmrp.AuthProof.dll'),
        (Join-Path $content 'web.config'))) { Assert-PrivatePath $path $ContentReader }
    Assert-PrivatePath (Join-Path $root 'server.cer')
    if ((Get-FileHash -LiteralPath (Join-Path $content 'bin\Pcmrp.AuthProof.dll') -Algorithm SHA256).Hash -ne
        (Get-FileHash -LiteralPath $dll -Algorithm SHA256).Hash) { throw 'Retained handler differs from the repair package.' }
    $saved = Get-Item -LiteralPath ('Cert:\LocalMachine\My\' + $state.certificate)
    if ($saved.Thumbprint -ne $state.certificate -or -not $saved.HasPrivateKey -or
        $saved.FriendlyName -ne ('PCMRP identity proof ' + $state.token) -or
        $saved.Subject -ne 'CN=PCMRP isolated identity proof' -or $saved.Issuer -ne $saved.Subject -or
        $saved.NotBefore -gt (Get-Date) -or $saved.NotAfter -le (Get-Date)) {
        throw 'Retained certificate does not match the owned, valid proof certificate.'
    }
    $hash = [Security.Cryptography.SHA256]::Create()
    try { $actual = [BitConverter]::ToString($hash.ComputeHash($saved.RawData)).Replace('-','') }
    finally { $hash.Dispose() }
    if ($actual -ne (Get-FileHash -LiteralPath (Join-Path $root 'server.cer') -Algorithm SHA256).Hash) {
        throw 'Saved public certificate differs from the recorded certificate.'
    }
    return $saved
}

function Disable-Proof {
    $failures = [Collections.Generic.List[string]]::new()
    try {
        if (Assert-ProofRule $allowRule 'Allow' @($state.client)) {
            Disable-NetFirewallRule -PolicyStore PersistentStore -Name $allowRule | Out-Null
        }
    } catch { $failures.Add('Firewall disable: ' + $_.Exception.Message) }
    $manager = $null
    try {
        $manager = New-ProofManager
        # Missing TLS registration prevents activation, but not stopping an otherwise
        # exact owned site. A different certificate or shared pool still refuses cleanup.
        Assert-ProofSite $manager -AllowMissingCertificate
        if ($manager.Sites[$siteName]) {
            # Independent cleanup after ownership verification: a failed firewall/commit/stop
            # must not prevent the remaining owned resource from being disabled.
            try {
                $manager.Sites[$siteName].ServerAutoStart = $false
                $manager.CommitChanges()
            } catch { $failures.Add('Disable automatic start: ' + $_.Exception.Message) }
            try {
                if ($manager.Sites[$siteName].State -ne 'Stopped') { $manager.Sites[$siteName].Stop() | Out-Null }
            } catch { $failures.Add('Site stop: ' + $_.Exception.Message) }
            try {
                if ($manager.ApplicationPools[$poolName].State -ne 'Stopped') { $manager.ApplicationPools[$poolName].Stop() | Out-Null }
            } catch { $failures.Add('Pool stop: ' + $_.Exception.Message) }
        }
    } catch { $failures.Add('IIS ownership/availability: ' + $_.Exception.Message) }
    finally { if ($manager) { $manager.Dispose() } }
    if ($failures.Count) { throw ($failures -join '; ') }
}

function Read-ProofStatus {
    $manager = New-ProofManager
    try {
        $site = $manager.Sites[$siteName]
        $pool = $manager.ApplicationPools[$poolName]
        $siteReport = if ($null -ne $site) {
            [ordered]@{
                state=[string]$site.State; automaticStart=$site.ServerAutoStart
                bindings=@(foreach ($binding in $site.Bindings) {
                    $hash = if ($binding.Protocol -eq 'https') { $binding.CertificateHash } else { $null }
                    [ordered]@{
                        protocol=$binding.Protocol; address=$binding.BindingInformation
                        certificateHash=if ($null -ne $hash -and $hash.Length -gt 0) { [BitConverter]::ToString($hash).Replace('-','') } else { $null }
                        certificateStore=if ($binding.Protocol -eq 'https') { $binding.CertificateStoreName } else { $null }
                    }
                })
            }
        } else { $null }
        $poolReport = if ($null -ne $pool) {
            [ordered]@{state=[string]$pool.State; queueLength=$pool.QueueLength; identity=[string]$pool.ProcessModel.IdentityType}
        } else { $null }
        $rules = @(foreach ($store in @('PersistentStore','ActiveStore')) {
            foreach ($rule in @(Get-NetFirewallRule -PolicyStore $store | Where-Object Name -in @($allowRule,$blockRule))) {
                [ordered]@{store=$store; name=$rule.Name; enabled=[string]$rule.Enabled; action=[string]$rule.Action; owned=($rule.Description -eq $state.token)}
            }
        })
        $layoutUnchanged = $true
        try { Assert-ExistingLayout $state.existingLayout } catch { $layoutUnchanged = $false }
        $disabled = ($null -eq $siteReport -or ($siteReport.state -eq 'Stopped' -and -not $siteReport.automaticStart)) -and
            ($null -eq $poolReport -or $poolReport.state -eq 'Stopped') -and
            @($rules | Where-Object { $_.name -eq $allowRule -and $_.enabled -ne 'False' }).Count -eq 0
        return [ordered]@{
            phase=$state.phase; disabledVerified=$disabled; existingLayoutUnchanged=$layoutUnchanged
            endpoint=('https://' + $state.address + ':' + $port); expectedCertificate=$state.certificate
            site=$siteReport; pool=$poolReport; firewall=$rules
            scope='Owned synthetic proof metadata only; no SQL/application access'
        }
    } finally { $manager.Dispose() }
}

function Wait-ProofDisabled {
    # Stop can return before the pool finishes shutting down. Re-read both IIS
    # and effective firewall state; never turn a pending stop into saved success.
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        $report = Read-ProofStatus
        if ($report.disabledVerified) { return $report }
        if ($attempt -lt 39) { Start-Sleep -Milliseconds 250 }
    }
    throw ('Containment could not be verified after the bounded shutdown checks. Last observed status: ' +
        ($report | ConvertTo-Json -Depth 6 -Compress))
}

function Assert-ProofFirewallState([bool]$AllowEnabled) {
    if (-not (Assert-ProofRule $allowRule 'Allow' @($state.client)) -or
        -not (Assert-ProofRule $blockRule 'Block' @(Get-OtherAddresses ([ipaddress]$state.client)))) {
        throw 'Both owned proof firewall rules must exist in effective and persistent policy.'
    }
    foreach ($store in @('PersistentStore','ActiveStore')) {
        foreach ($name in @($allowRule,$blockRule)) {
            $rule = @(Get-NetFirewallRule -PolicyStore $store | Where-Object Name -eq $name)
            $expected = if ($name -eq $allowRule) { [string]$AllowEnabled } else { 'True' }
            if ($rule.Count -ne 1 -or [string]$rule[0].Enabled -ne $expected) { throw 'Proof firewall enablement differs from the required state.' }
        }
    }
}

function Assert-DisabledProofState($Manager, [switch]$AllowMissingCertificate) {
    if ($EnableMissingFeatures -or $state.phase -ne 'disabled' -or $state.client -ne $ClientAddress.IPAddressToString -or
        $state.allowedSid -ne $allowedSid) { throw 'Proof activation requires the same disabled enrollment and no feature servicing.' }
    Assert-ProofSite $Manager -AllowMissingCertificate:$AllowMissingCertificate
    $site = $Manager.Sites[$siteName]
    $pool = $Manager.ApplicationPools[$poolName]
    if ($null -eq $site -or $null -eq $pool -or $site.State -ne 'Stopped' -or $site.ServerAutoStart -or $pool.State -ne 'Stopped') {
        throw 'Proof activation requires the existing site and pool stopped with site automatic start off.'
    }
    $binding = $site.Bindings[0]
    if ([int]$binding.SslFlags -ne 0) { throw 'Proof TLS flags changed.' }
    if ($pool.ManagedRuntimeVersion -ne 'v4.0' -or $pool.ManagedPipelineMode -ne 'Integrated' -or
        $pool.ProcessModel.IdentityType -ne 'ApplicationPoolIdentity' -or $pool.ProcessModel.MaxProcesses -ne 1 -or
        $pool.Enable32BitAppOnWin64 -or $pool.QueueLength -ne 10 -or $site.Limits.MaxConnections -ne 4 -or
        $site.Limits.ConnectionTimeout -ne [TimeSpan]::FromSeconds(10)) { throw 'Proof pool/site limits differ from the prepared configuration.' }
    foreach ($other in $Manager.Sites) {
        if ($other.Name -eq $siteName) { continue }
        if (@($other.Bindings | Where-Object { $null -ne $_.EndPoint -and $_.EndPoint.Port -eq $port }).Count) {
            throw 'Another IIS site uses the proof port.'
        }
    }
    $config = $Manager.GetApplicationHostConfiguration()
    $anonymous = $config.GetSection('system.webServer/security/authentication/anonymousAuthentication',$siteName)
    $windows = $config.GetSection('system.webServer/security/authentication/windowsAuthentication',$siteName)
    # IIS returns this schema enum as Int32: None=0, Allow=1, Require=2.
    $tokenChecking = $windows.GetChildElement('extendedProtection')['tokenChecking']
    if ($anonymous['enabled'] -ne $false -or $windows['enabled'] -ne $true -or $windows['useKernelMode'] -ne $true -or
        $tokenChecking -isnot [int] -or $tokenChecking -ne 2) {
        $tokenType = if ($null -eq $tokenChecking) { 'null' } else { $tokenChecking.GetType().FullName }
        throw ('Proof Windows authentication settings do not match the required policy: anonymous={0}; windows={1}; kernelMode={2}; tokenChecking={3}; tokenValueType={4}.' -f
            $anonymous['enabled'], $windows['enabled'], $windows['useKernelMode'], $tokenChecking, $tokenType)
    }
}

function Assert-TlsRepairState($Manager) {
    Assert-DisabledProofState $Manager -AllowMissingCertificate
    $binding = $Manager.Sites[$siteName].Bindings[0]
    $hash = $binding.CertificateHash
    if (($null -ne $hash -and $hash.Length -gt 0) -or -not [string]::IsNullOrEmpty($binding.CertificateStoreName)) {
        throw 'TLS repair only adds a missing certificate registration to the original IP binding.'
    }
}

function Get-ProofWebConfig([string]$Sid) {
    $template = @'
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <appSettings><add key="AllowedSid" value="__SID__" /></appSettings>
  <system.web>
    <authentication mode="Windows" /><identity impersonate="false" />
    <compilation debug="false" targetFramework="4.8" /><customErrors mode="On" />
    <httpRuntime targetFramework="4.8" executionTimeout="10" maxRequestLength="4" enableVersionHeader="false" />
  </system.web>
  <system.webServer>
    <handlers><clear /><add name="SyntheticIdentityProof" path="*" verb="*" type="Pcmrp.AuthProof.ProbeHandler, Pcmrp.AuthProof" resourceType="Unspecified" preCondition="integratedMode" /></handlers>
    <security><requestFiltering><requestLimits maxAllowedContentLength="4096" /></requestFiltering></security>
    <httpErrors errorMode="Custom" existingResponse="PassThrough" />
    <urlCompression doStaticCompression="false" doDynamicCompression="false" />
  </system.webServer>
</configuration>
'@
    return $template.Replace('__SID__',$Sid)
}

function Assert-RetainedProofContent {
    Assert-ExistingLayout $state.existingLayout
    Assert-ProofFirewallState $false
    foreach ($feature in $features) {
        if ((Get-WindowsOptionalFeature -Online -FeatureName $feature).State -ne 'Enabled') { throw 'Proof requires enabled IIS features; no servicing attempted.' }
    }
    $poolSid = Get-ProofPoolSid
    $certificate = Get-RepairCertificate $poolSid
    $webConfig = [xml](Get-Content -LiteralPath (Join-Path $content 'web.config') -Raw)
    $sidSettings = @($webConfig.SelectNodes('/configuration/appSettings/add[@key="AllowedSid"]'))
    if ($sidSettings.Count -ne 1 -or $sidSettings[0].GetAttribute('value') -ne $state.allowedSid) { throw 'Retained handler SID configuration changed.' }
    $expectedConfig = [xml](Get-ProofWebConfig $state.allowedSid)
    if ($webConfig.OuterXml -ne $expectedConfig.OuterXml) { throw 'Retained proof web configuration changed.' }
    return $certificate
}

function Resume-Proof {
    $manager = New-ProofManager
    try { Assert-DisabledProofState $manager } finally { $manager.Dispose() }
    $certificate = Assert-RetainedProofContent
    try {
        # The retained binding must already carry the owned certificate. No TLS
        # registration, new certificate, content replacement or feature servicing.
        Start-Proof
        Write-ProofReady $certificate
    } catch {
        Stop-FailedProof
        throw
    }
}

function Wait-ProofStarted {
    for ($attempt = 0; $attempt -lt 40; $attempt++) {
        $manager = New-ProofManager
        try {
            if ($null -eq $manager.Sites[$siteName] -or $null -eq $manager.ApplicationPools[$poolName]) {
                throw 'Proof site or pool disappeared during startup.'
            }
            if ($manager.Sites[$siteName].State -eq 'Started' -and $manager.ApplicationPools[$poolName].State -eq 'Started') { return }
        } finally { $manager.Dispose() }
        if ($attempt -lt 39) { Start-Sleep -Milliseconds 250 }
    }
    throw 'Proof site and pool did not reach Started within the startup check window.'
}

function Start-Proof {
    Assert-ProofFirewallState $false
    $manager = New-ProofManager
    try {
        Assert-ProofSite $manager
        if ($manager.Sites[$siteName].Bindings[0].CertificateStoreName -ne 'My') { throw 'Proof TLS certificate store did not persist.' }
        $manager.Sites[$siteName].ServerAutoStart = $true
        $manager.CommitChanges()
        if ($manager.ApplicationPools[$poolName].State -ne 'Started') { $manager.ApplicationPools[$poolName].Start() | Out-Null }
        $manager.Sites[$siteName].Start() | Out-Null
    } finally { $manager.Dispose() }
    Wait-ProofStarted
    Enable-NetFirewallRule -PolicyStore PersistentStore -Name $allowRule | Out-Null
    Assert-ProofFirewallState $true
    $report = Read-ProofStatus
    if ($report.site.state -ne 'Started' -or $report.pool.state -ne 'Started' -or -not $report.existingLayoutUnchanged) {
        throw 'Started proof state or existing IIS layout could not be verified.'
    }
}

function Write-ProofReady($Certificate) {
    $state.phase = 'ready-for-client-verification'
    Save-State
    [ordered]@{status=$state.phase; endpoint=('https://' + $state.address + ':' + $port); certificateSha256=(Get-FileHash -LiteralPath (Join-Path $root 'server.cer') -Algorithm SHA256).Hash; publicCertificate=(Join-Path $root 'server.cer'); publicCertificateBase64=[Convert]::ToBase64String($Certificate.RawData); allowedSid=$state.allowedSid; disable='Run this script with Mode Disable and the same ExpectedAddress'} | ConvertTo-Json
}

function Stop-FailedProof {
    try { Disable-Proof } catch { Write-Warning ('Automatic disable incomplete: ' + $_.Exception.Message) }
    $state.phase = 'failed-inspect-before-retry'
    try { Save-State } catch { Write-Warning 'Could not persist failure status.' }
    Write-Warning 'Proof setup did not complete. Evidence and feature changes are retained; no global IIS configuration restore or reboot was attempted.'
}

function Repair-ProofTls {
    $manager = New-ProofManager
    try { Assert-TlsRepairState $manager } finally { $manager.Dispose() }
    $certificate = Assert-RetainedProofContent
    if (@([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object Port -eq $port).Count) {
        throw 'Proof port has a listener before TLS repair.'
    }
    Assert-FreeTlsPort
    try {
        Add-ProofTlsRegistration
        # Fresh manager/readback must observe the registered certificate before any startup.
        Start-Proof
        Write-ProofReady $certificate
    } catch {
        Stop-FailedProof
        throw
    }
}

$mutex = [Threading.Mutex]::new($false,'Global\PCMRP.IdentityProof.Setup')
$acquired = $false
try {
    try { $acquired = $mutex.WaitOne(0) } catch [Threading.AbandonedMutexException] { $acquired = $true }
    if (-not $acquired) { throw 'Another proof setup operation is running.' }

if (Test-Path -LiteralPath $root) {
    Assert-PrivatePath $root
    Assert-PrivatePath $statePath
    $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    if ($state.machine -ne $machineGuid -or $state.address -ne $ExpectedAddress.IPAddressToString -or
        $state.site -ne $siteName -or $state.pool -ne $poolName) { throw 'Ownership record is for another target.' }
    if ($Mode -eq 'Install' -and $state.phase -ne 'awaiting-restart') {
        throw 'Existing proof setup found. Use Status/Disable; do not reinstall blindly.'
    }
} elseif ($Mode -ne 'Install') {
    throw 'No owned proof installation exists.'
}

if ($Mode -eq 'Status') {
    Read-ProofStatus | ConvertTo-Json -Depth 6
    exit
}
if ($Mode -eq 'Disable') {
    Disable-Proof
    $report = Wait-ProofDisabled
    $state.phase = 'disabled'
    Save-State
    $report.phase = $state.phase
    $report | ConvertTo-Json -Depth 6
    exit
}

if ($null -eq $ClientAddress -or $ClientAddress.AddressFamily -ne 'InterNetwork' -or
    [ipaddress]::IsLoopback($ClientAddress) -or $ClientAddress.Equals($ExpectedAddress) -or [string]::IsNullOrWhiteSpace($AllowedAccount)) {
    throw 'Install requires the laptop IPv4 address and personal Windows account known to the VM.'
}
$allowedSid = ([Security.Principal.NTAccount]::new($AllowedAccount)).Translate([Security.Principal.SecurityIdentifier]).Value
if ($allowedSid -in @('S-1-5-18','S-1-5-19','S-1-5-20') -or $AllowedAccount -match '(?i)(^|\\)pcmrp-agent$') {
    throw 'Use the personal tester account, not a service or SSH identity.'
}
if ($Mode -eq 'RepairQueueLength') { Assert-RepairEnrollment }
$dll = Join-Path $PSScriptRoot 'Pcmrp.AuthProof.dll'
if (-not (Test-Path -LiteralPath $dll -PathType Leaf)) { throw 'Prepared proof DLL is missing.' }
if (@(Get-NetFirewallProfile -PolicyStore ActiveStore | Where-Object {
    -not $_.Enabled -or $_.DefaultInboundAction -eq 'Allow' -or
    [string]$_.AllowInboundRules -eq 'False' -or [string]$_.AllowLocalFirewallRules -eq 'False'
}).Count) {
    throw 'Proof requires enabled firewall profiles without default inbound Allow.'
}
if (Test-Path 'HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Component Based Servicing\RebootPending') {
    throw 'Windows servicing has a pending restart. No endpoint installed; do not reboot production automatically.'
}
if ($Mode -eq 'RepairTlsBinding') {
    Repair-ProofTls
    exit
}
if ($Mode -eq 'Resume') {
    Resume-Proof
    exit
}
$manager = [Microsoft.Web.Administration.ServerManager]::new()
try {
    Assert-NoProofIisResources $manager
    if (@($manager.Sites | ForEach-Object Bindings | Where-Object EndPoint -ne $null | Where-Object { $_.EndPoint.Port -eq $port }).Count -or
        @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object Port -eq $port).Count) {
        throw 'Proof port already in use.'
    }
    # Exercise the real IIS property setters before feature, certificate or file changes.
    # This manager is disposed without committing the temporary in-memory pool.
    Set-ProofPoolSettings ($manager.ApplicationPools.Add($poolName))
} finally { $manager.Dispose() }
foreach ($store in @('PersistentStore','ActiveStore')) {
    if (@(Get-NetFirewallRule -PolicyStore $store | Where-Object Name -in @($allowRule,$blockRule)).Count) { throw 'Proof firewall names already exist; no adoption.' }
}
Assert-FreeTlsPort
$missing = @($features | Where-Object { (Get-WindowsOptionalFeature -Online -FeatureName $_).State -ne 'Enabled' })
if ($Mode -eq 'RepairQueueLength' -and $missing.Count) { throw 'Queue repair requires the IIS features to be fully enabled; no servicing attempted.' }
if ($missing.Count -and -not $EnableMissingFeatures) {
    throw 'Required IIS features are disabled. Reviewed Install -EnableMissingFeatures is the explicit servicing action. No changes made.'
}

if (-not (Test-Path -LiteralPath $root)) {
    New-Item -ItemType Directory -Path $root | Out-Null
    Set-ProofAcl $root
    Copy-Item -LiteralPath $configPath -Destination (Join-Path $root 'applicationHost.before.config')
    $state = [pscustomobject]@{
        machine=$machineGuid; token=[guid]::NewGuid().ToString('N'); address=$ExpectedAddress.IPAddressToString
        client=$ClientAddress.IPAddressToString; allowedSid=$allowedSid; site=$siteName; pool=$poolName
        certificate=''; phase='preparing'; existingLayout=[pscustomobject](Read-Layout)
        initialFeatures=@(foreach ($feature in $features) { $f=Get-WindowsOptionalFeature -Online -FeatureName $feature; [pscustomobject]@{name=$feature; state=[string]$f.State} })
    }
    Save-State
} elseif ($state.client -ne $ClientAddress.IPAddressToString -or $state.allowedSid -ne $allowedSid) {
    throw 'Resume parameters differ from the recorded enrollment.'
}
$certificate = $null
if ($Mode -eq 'RepairQueueLength') {
    Assert-ExistingLayout $state.existingLayout
    $certificate = Get-RepairCertificate
}

try {
    if ($missing.Count) {
        $result = Enable-WindowsOptionalFeature -Online -FeatureName $missing -All -NoRestart
        Assert-ExistingLayout $state.existingLayout
        if (@($result | Where-Object RestartNeeded).Count) {
            $state.phase = 'awaiting-restart'
            Save-State
            'Windows reports a restart is required. No proof endpoint was created. Arrange restart separately; then rerun Install without EnableMissingFeatures.'
            exit
        }
    }
    foreach ($feature in $features) {
        if ((Get-WindowsOptionalFeature -Online -FeatureName $feature).State -ne 'Enabled') { throw 'A required IIS feature is not fully enabled.' }
    }
    Assert-ExistingLayout $state.existingLayout
    Assert-FreeTlsPort
    if ($Mode -ne 'RepairQueueLength') {
        $certificate = New-SelfSignedCertificate -Type SSLServerAuthentication -Subject 'CN=PCMRP isolated identity proof' `
            -TextExtension @('2.5.29.17={text}IPAddress=' + $state.address) -FriendlyName ('PCMRP identity proof ' + $state.token) `
            -KeyAlgorithm RSA -KeyLength 2048 -HashAlgorithm SHA256 -KeyExportPolicy NonExportable `
            -NotAfter (Get-Date).AddDays(30) -CertStoreLocation 'Cert:\LocalMachine\My'
        $state.certificate = $certificate.Thumbprint
        Save-State
        Export-Certificate -Cert $certificate -FilePath (Join-Path $root 'server.cer') | Out-Null
    }

    New-Item -ItemType Directory -Path (Join-Path $content 'bin') -Force | Out-Null
    Copy-Item -LiteralPath $dll -Destination (Join-Path $content 'bin\Pcmrp.AuthProof.dll')
    Get-ProofWebConfig $allowedSid | Set-Content -LiteralPath (Join-Path $content 'web.config') -Encoding UTF8
    $manager = [Microsoft.Web.Administration.ServerManager]::new()
    try {
        $pool = $manager.ApplicationPools.Add($poolName)
        Set-ProofPoolSettings $pool
        # Supply certificate metadata when adding the secure binding, so IIS queues
        # a new SSL registration rather than modifications to an unregistered binding.
        $site = $manager.Sites.Add($siteName,($state.address + ':' + $port + ':'),$content,$certificate.GetCertHash(),'My')
        $site.ServerAutoStart = $false
        $site.Applications['/'].ApplicationPoolName = $poolName
        $site.Limits.MaxConnections = 4
        $site.Limits.ConnectionTimeout = [TimeSpan]::FromSeconds(10)
        $config = $manager.GetApplicationHostConfiguration()
        $config.GetSection('system.webServer/security/authentication/anonymousAuthentication',$siteName)['enabled'] = $false
        $windows = $config.GetSection('system.webServer/security/authentication/windowsAuthentication',$siteName)
        $windows['enabled'] = $true
        $windows['useKernelMode'] = $true
        $windows.GetChildElement('extendedProtection')['tokenChecking'] = 'Require'
        $manager.CommitChanges()
    } finally { $manager.Dispose() }
    $poolSid = Get-ProofPoolSid
    Set-ProofAcl $content $poolSid
    Assert-ExistingLayout $state.existingLayout
    New-NetFirewallRule -PolicyStore PersistentStore -Name $blockRule -DisplayName 'PCMRP proof block other clients' `
        -Description $state.token -Direction Inbound -Action Block -Protocol TCP -LocalPort $port -LocalAddress $ExpectedAddress `
        -RemoteAddress @(Get-OtherAddresses $ClientAddress) -Profile Any -Enabled True | Out-Null
    New-NetFirewallRule -PolicyStore PersistentStore -Name $allowRule -DisplayName 'PCMRP proof laptop only' `
        -Description $state.token -Direction Inbound -Action Allow -Protocol TCP -LocalPort $port -LocalAddress $ExpectedAddress `
        -RemoteAddress $ClientAddress -Profile Any -Enabled False | Out-Null
    Start-Proof
    Write-ProofReady $certificate
} catch {
    Stop-FailedProof
    throw
}

} finally {
    if ($acquired) { $mutex.ReleaseMutex() }
    $mutex.Dispose()
}
