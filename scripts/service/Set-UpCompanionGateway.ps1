param(
    [Parameter(Mandatory=$true)][ValidateSet('Start','StartWithUserAccess','Status','Disable','AddWorkstation','SetStaffNetworks','ClearStaffNetworks','RestoreWindowsEndpoint','ApplyGatewayCapacity','RestoreGatewayCapacity')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$ManifestSha256,
    [string]$ClientAddress,
    [string[]]$StaffNetworks
)
# Invoke only from reviewed, hash-verified administrative controls.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
if (($Mode -eq 'AddWorkstation') -ne (-not [string]::IsNullOrEmpty($ClientAddress))) {
    throw 'Provide ClientAddress only when adding a workstation.'
}
if (($Mode -eq 'SetStaffNetworks') -ne ($null -ne $StaffNetworks -and $StaffNetworks.Count -gt 0)) {
    throw 'Provide the confirmed staff IPv4 CIDRs only with SetStaffNetworks.'
}
$owner=Read-CompanionInstalledIdentity $ExpectedAddress $ManifestSha256
if ($Mode -eq 'Status') {
    $gateway=Read-CompanionGatewayEnrollment $owner
    $owner=Read-CompanionInstalledOwner $ExpectedAddress $ManifestSha256
    Read-CompanionGatewayStatus $owner $gateway | ConvertTo-Json -Depth 9
    return
}
$lockPath=Join-Path $owner.root 'admin/gateway/operation.lock'
Assert-PilotPath ([IO.Path]::GetDirectoryName($lockPath))
Assert-PilotDescriptor (Get-Acl -LiteralPath ([IO.Path]::GetDirectoryName($lockPath))) $true
if (Test-Path -LiteralPath $lockPath) { Assert-PilotSingleFile $lockPath }
$lock=[IO.FileStream]::new($lockPath,[IO.FileMode]::OpenOrCreate,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
    # Load current phase only after obtaining the exclusive local operation lock.
    $gateway=Read-CompanionGatewayEnrollment $owner
    if ($Mode -eq 'Disable') {
        $result=Disable-CompanionGateway $owner $gateway
        $result | ConvertTo-Json -Depth 9
        if (-not $result.verified) { throw 'Companion shutdown is not verified; inspect retained evidence.' }
    } elseif ($Mode -in 'ApplyGatewayCapacity','RestoreGatewayCapacity') {
        $owner=Read-CompanionInstalledOwner $ExpectedAddress $ManifestSha256
        $target=if ($Mode -eq 'ApplyGatewayCapacity') { '48-32' } else { '16-10' }
        Set-CompanionGatewayCapacity $owner $gateway $target | ConvertTo-Json
    } elseif ($Mode -eq 'RestoreWindowsEndpoint') {
        $owner=Read-CompanionInstalledOwner $ExpectedAddress $ManifestSha256
        if ($gateway.phase -cne 'disabled' -or -not (Read-CompanionGatewayStatus $owner $gateway).disabledVerified) {
            throw 'Verify disabled gateway before restoring Windows-only access.'
        }
        Set-CompanionEmployeeLocation $owner.root $gateway $false
        Assert-CompanionGatewayConfiguration $owner $gateway
        @{phase=$gateway.phase;employeeEndpoint=$false} | ConvertTo-Json
    } elseif ($Mode -eq 'AddWorkstation') {
        $owner.backendCertificate=Read-PilotBackendEnrollment $owner.root $owner.ids.app 'companion'
        Add-CompanionGatewayClient $owner $gateway $ClientAddress | ConvertTo-Json -Depth 9
    } elseif ($Mode -in 'SetStaffNetworks','ClearStaffNetworks') {
        $owner.backendCertificate=Read-PilotBackendEnrollment $owner.root $owner.ids.app 'companion'
        Set-CompanionGatewayStaffNetworks $owner $gateway $StaffNetworks | ConvertTo-Json -Depth 9
    } else {
        $owner=Read-CompanionInstalledOwner $ExpectedAddress $ManifestSha256
        if ($Mode -eq 'StartWithUserAccess') {
            $result=Start-CompanionGateway $owner $gateway -InstallUserAccess
        } else {
            $result=Start-CompanionGateway $owner $gateway
        }
        $result | ConvertTo-Json -Depth 9
    }
} finally { $lock.Dispose() }
