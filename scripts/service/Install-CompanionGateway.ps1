param(
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$ClientAddress,
    [Parameter(Mandatory=$true)][string]$ManifestSha256
)
# Invoke only from reviewed, hash-verified administrative controls. Creates the
# separate public configuration in a stopped state; it never activates ingress.
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
$gateway=Install-CompanionGateway $ExpectedAddress $ClientAddress $ManifestSha256
@{
    phase=$gateway.phase;endpoint=('https://'+$gateway.address+':18449');
    publicCertificateSha256=$gateway.publicSha256;
    instanceId=$gateway.instanceId;sourceInstanceId=$gateway.sourceInstanceId;
    scope='Separate gateway installed stopped; client ingress withdrawn; no production cutover'
} | ConvertTo-Json -Depth 3
