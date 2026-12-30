param(
    [Parameter(Mandatory=$true)][string]$Content,
    [Parameter(Mandatory=$true)][string]$ManifestSha256,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$Baseline,
    [Parameter(Mandatory=$true)][string]$BaselineSha256,
    [Parameter(Mandatory=$true)][string]$Generation,
    [Parameter(Mandatory=$true)][string]$GenerationId,
    [Parameter(Mandatory=$true)][string]$SourceInstance,
    [Parameter(Mandatory=$true)][string]$AdministratorSid
)
# Invoke only from the reviewed, hash-verified administrative controls. The
# installation root and Windows resources are fixed by HostInstallation.
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
$installed=Install-CompanionPrivateHost $Content $ManifestSha256 $ExpectedAddress $Baseline $BaselineSha256 $Generation $GenerationId $SourceInstance $AdministratorSid
@{
    phase=$installed.phase;enrollment=$installed.enrollment;disabledVerified=$installed.cleanup.verified;
    generationId=$installed.generationId;existingLayoutUnchanged=$true;
    scope='Separate private backend installed and stopped; no public endpoint or production cutover'
} | ConvertTo-Json -Depth 4
