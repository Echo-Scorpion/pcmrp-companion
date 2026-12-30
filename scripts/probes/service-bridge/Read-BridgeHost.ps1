#requires -Version 5.1
<#
Read-only host manifest inputs. No installation, service/site restart, configuration
commit, credential/private-key read, application request or SQL/DBF access.
#>
[CmdletBinding()]
param([Parameter(Mandatory)][ValidateNotNullOrEmpty()][string]$ExpectedAddress)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or -not [Environment]::Is64BitProcess) {
    throw 'Run this read-only inventory in 64-bit Administrator PowerShell on the VM.'
}
if (-not (Get-NetIPAddress -AddressFamily IPv4 | Where-Object IPAddress -eq $ExpectedAddress)) {
    throw 'The intended VM address is not assigned locally. No changes made.'
}
$proposedName = 'PCMRP-Python-Bridge-Proof'
$proposedService = 'PCMRPBridgeProof'
$proposedRoot = Join-Path $env:ProgramData 'PCMRPPythonBridgeProof'
$unavailable = [Collections.Generic.List[string]]::new()
$sites = $null
$pools = $null
$authentication = $null
$iisVersion = $null
try {
    $configurationPath = Join-Path $env:windir 'System32\inetsrv\config\applicationHost.config'
    # Direct readability check prevents misleading empty restricted enumeration.
    $stream = [IO.File]::Open($configurationPath, 'Open', 'Read', 'ReadWrite')
    $stream.Dispose()
    Add-Type -Path (Join-Path $env:windir 'System32\inetsrv\Microsoft.Web.Administration.dll')
    $iis = [Microsoft.Web.Administration.ServerManager]::new()
    try {
        $sites = @(foreach ($site in $iis.Sites) {
            [ordered]@{
                name = $site.Name
                state = [string]$site.State
                automaticStart = $site.ServerAutoStart
                bindings = @(foreach ($binding in $site.Bindings) {
                    [ordered]@{ protocol = $binding.Protocol; address = $binding.BindingInformation; sslFlags = [string]$binding.SslFlags }
                })
                applications = @(foreach ($application in $site.Applications) {
                    [ordered]@{ path = $application.Path; pool = $application.ApplicationPoolName }
                })
            }
        })
        $pools = @(foreach ($pool in $iis.ApplicationPools) {
            [ordered]@{
                name = $pool.Name; state = [string]$pool.State; runtime = $pool.ManagedRuntimeVersion
                pipeline = [string]$pool.ManagedPipelineMode; identityType = [string]$pool.ProcessModel.IdentityType
                enable32Bit = $pool.Enable32BitAppOnWin64
            }
        })
        if ($null -ne $iis.Sites['PCMRP-Identity-Proof']) {
            $configuration = $iis.GetApplicationHostConfiguration()
            $windows = $configuration.GetSection('system.webServer/security/authentication/windowsAuthentication', 'PCMRP-Identity-Proof')
            $anonymous = $configuration.GetSection('system.webServer/security/authentication/anonymousAuthentication', 'PCMRP-Identity-Proof')
            $authentication = [ordered]@{
                anonymous = [bool]$anonymous['enabled']; windows = [bool]$windows['enabled']
                kernelMode = [bool]$windows['useKernelMode']
                extendedProtection = [int]$windows.GetChildElement('extendedProtection')['tokenChecking']
                providers = @($windows.GetCollection('providers') | ForEach-Object { [string]$_['value'] })
            }
        }
    } finally { $iis.Dispose() }
    $iisVersion = Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\InetStp' -Name VersionString
} catch { $unavailable.Add('IIS metadata: ' + $_.Exception.GetType().Name) }
$features = @(foreach ($name in @('IIS-WebServerRole', 'IIS-WindowsAuthentication', 'IIS-ASPNET45', 'IIS-NetFxExtensibility45')) {
    try { [ordered]@{ name = $name; state = [string](Get-WindowsOptionalFeature -Online -FeatureName $name).State } }
    catch { $unavailable.Add('Feature metadata unavailable: ' + $name) }
})
$prospectiveService = $null
try { $prospectiveService = @((Get-Service) | Where-Object Name -eq $proposedService | Select-Object Name, Status, StartType) }
catch { $unavailable.Add('Service metadata: ' + $_.Exception.GetType().Name) }
$profiles = $null
try { $profiles = @(Get-NetFirewallProfile -PolicyStore ActiveStore | Select-Object Name, Enabled, DefaultInboundAction, AllowInboundRules, AllowLocalFirewallRules) }
catch { $unavailable.Add('Firewall metadata: ' + $_.Exception.GetType().Name) }
[ordered]@{
    observedAtUtc = [DateTime]::UtcNow.ToString('o')
    scope = 'Read-only bridge host manifest inputs; no SQL, application requests or private keys'
    frameworkRelease = Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full' -Name Release
    iisVersion = $iisVersion
    iisFeatures = $features
    sites = $sites
    pools = $pools
    existingProofAuthentication = $authentication
    prospectiveName = $proposedName
    prospectiveService = $prospectiveService
    prospectiveRootExists = Test-Path -LiteralPath $proposedRoot
    prospectivePortListeners = @([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() |
        Where-Object Port -in @(18444, 18445) | ForEach-Object { [ordered]@{ address = $_.Address.ToString(); port = $_.Port } })
    firewallProfiles = $profiles
    unavailableChecks = @($unavailable)
} | ConvertTo-Json -Depth 8
