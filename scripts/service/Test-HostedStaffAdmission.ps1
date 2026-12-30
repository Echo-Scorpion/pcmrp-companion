# Exercise Windows Filtering Platform policy on a disposable GitHub-hosted VM.
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_ENVIRONMENT -cne 'github-hosted' -or !$env:ImageOS) {
    throw 'This integration check requires a disposable GitHub-hosted Windows runner.'
}
foreach ($name in 'HostSecurity','HostRuntime','HostIis') { . (Join-Path $PSScriptRoot "../probes/policy-service/$name.ps1") }
. (Join-Path $PSScriptRoot 'HostGatewayLifecycle.ps1')
$script:gateway=@{phase='ready';address='192.0.2.98';client='192.0.2.20';token=[guid]::NewGuid().ToString('N')}
$owner=@{root=$env:RUNNER_TEMP}
$names='PCMRP-Companion-Allow','PCMRP-Companion-BlockOthers'
if (Get-NetIPAddress -IPAddress $script:gateway.address -ErrorAction SilentlyContinue) { throw 'Fixture address is in use.' }
if (Get-NetFirewallRule -Name $names -ErrorAction SilentlyContinue) { throw 'Runner already has Companion rules.' }

# The real Windows rules and both policy stores are exercised. Only the
# service and its enrollment file are represented by in-memory fixture state.
function Read-CompanionGatewayStatus($Owner,$Gateway) {
    $allow=Read-PilotRule 'Allow' $Gateway 'companion'
    $block=Read-PilotRule 'BlockOthers' $Gateway 'companion'
    return @{readyVerified=($allow.Count -eq 2 -and $block.Count -eq 2 -and
        [string]$allow.ActiveStore.Enabled -eq 'True' -and [string]$block.ActiveStore.Enabled -eq 'True')}
}
function Save-OwnedHostState($Directory,$Enrollment) {
    $script:gateway=$Enrollment.Clone()
    if ($script:interruptSave) { $script:interruptSave=$false; throw 'Fixture interruption after durable save' }
}
function Read-CompanionGatewayEnrollment($Owner) { return $script:gateway }
function Test-RuleAddress([string]$Name,[string]$Address) {
    $rule=Get-NetFirewallRule -Name $Name -PolicyStore ActiveStore
    $filter=Get-NetFirewallAddressFilter -AssociatedNetFirewallRule $rule
    $number=ConvertTo-PilotIpv4Number $Address
    return [bool]@(Merge-PilotAddressRanges $filter.RemoteAddress | Where-Object { $_.First -le $number -and $number -le $_.Last }).Count
}
function Assert-Admission([string]$Address,[bool]$Expected) {
    if ((Test-RuleAddress $names[0] $Address) -ne $Expected -or (Test-RuleAddress $names[1] $Address) -eq $Expected) {
        throw "Effective allow/block policy differs for fixture address $Address."
    }
}
try {
    New-PilotFirewall $script:gateway 'companion'
    Enable-NetFirewallRule -Name $names[0] -PolicyStore PersistentStore | Out-Null
    Assert-Admission '192.0.2.20' $true
    Assert-Admission '10.10.1.43' $false
    $null=Set-CompanionGatewayStaffNetworks $owner $script:gateway @('10.10.1.0/24','10.10.2.0/24')
    Assert-Admission '10.10.1.43' $true
    Assert-Admission '10.10.2.207' $true
    Assert-Admission '10.10.3.43' $false
    $script:interruptSave=$true
    try {
        $null=Set-CompanionGatewayStaffNetworks $owner $script:gateway @('10.10.4.0/24')
        throw 'Missing interruption'
    } catch { if ($_.Exception.Message -notlike '*original policy was verified*') { throw } }
    Assert-Admission '10.10.1.43' $true
    Assert-Admission '10.10.4.43' $false
    $null=Set-CompanionGatewayStaffNetworks $owner $script:gateway @()
    Assert-Admission '10.10.1.43' $false
    Assert-Admission '10.10.2.207' $false
    Assert-Admission '192.0.2.20' $true
    'Verified staff, guest, rollback and exact-host readback in Windows Firewall.'
} finally {
    foreach ($name in $names) {
        $rule=Get-NetFirewallRule -Name $name -PolicyStore PersistentStore -ErrorAction SilentlyContinue
        if ($null -ne $rule -and $rule.Description -ceq $script:gateway.token) { $rule | Remove-NetFirewallRule }
    }
}
