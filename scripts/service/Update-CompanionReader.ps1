param(
    [Parameter(Mandatory=$true)][ValidateSet('Apply','Restore')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$ManifestSha256,
    [Parameter(Mandatory=$true)][string]$ReaderSha256,
    [Parameter(Mandatory=$true)][string]$Request,
    [string]$Candidate=''
)
# Invoke only from reviewed controls whose full import closure is hash-verified.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle',
    'HostSource','HostRefresh','HostSourceRetention','HostAcquisition','HostSourcePreparation','HostSourceCycle','HostReaderUpdate')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
Assert-PilotAdministrator
Assert-PilotAssignedAddress $ExpectedAddress
$result=Invoke-CompanionReaderUpdateCommand $Mode $ExpectedAddress $ManifestSha256 $Candidate $ReaderSha256 $Request
$result | ConvertTo-Json -Depth 5
if (($Mode -eq 'Apply' -and -not $result.operationSucceeded) -or ($Mode -eq 'Restore' -and -not $result.restoredVerified)) {
    throw 'Reader update did not complete; inspect retained evidence before any further operation.'
}
