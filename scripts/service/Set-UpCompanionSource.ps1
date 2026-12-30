param(
    [Parameter(Mandatory=$true)][ValidateSet('Refresh','Status','Retire','Start','ArchiveFailure','PublishReviewed','ResumeReviewed')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$ManifestSha256,
    [string]$Request='',
    [string]$EvidenceDirectory='',
    [string]$ReviewedGeneration='',
    [string]$ExpectedGeneration='',
    [string]$ExpectedStateSha256=''
)
# Invoke only from reviewed controls whose full import closure is hash-verified.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle',
    'HostSource','HostRefresh','HostSourceRetention','HostAcquisition','HostSourcePreparation','HostSourceCycle','HostSourceFailure',
    'HostSourceScheduleTask')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
$review=$null
if ($EvidenceDirectory -or $ReviewedGeneration -or $ExpectedGeneration -or $ExpectedStateSha256) {
    $review=@{evidenceDirectory=$EvidenceDirectory;generationId=$ReviewedGeneration;
        expectedGeneration=$ExpectedGeneration;stateSha256=$ExpectedStateSha256}
}
Invoke-CompanionSourceCommand $Mode $ExpectedAddress $ManifestSha256 $Request -Review $review | ConvertTo-Json -Depth 8
