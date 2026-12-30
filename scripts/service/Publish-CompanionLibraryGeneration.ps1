param(
    [Parameter(Mandatory=$true)][ValidateSet('Inspect','Publish')][string]$Mode,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$ManifestSha256,
    [Parameter(Mandatory=$true)][string]$Attempt,
    [Parameter(Mandatory=$true)][string]$RequestSha256,
    [Parameter(Mandatory=$true)][string]$GenerationId,
    [Parameter(Mandatory=$true)][string]$ExpectedGeneration,
    [string[]]$UpdateJournals=@()
)
# Protected administrator entry. No start, credential, acquisition or scheduler
# operation. Publication requires separately verified stopped service ownership.
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
. (Join-Path $PSScriptRoot '../probes/policy-service/update/PayloadUpdate.ps1')
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
    'HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostLibraryPayload','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind',
    'HostLibraryCredential','HostLibraryAcquisition','HostLibraryCommand','HostLibraryPublication')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
Assert-PilotUuid $Attempt 'N'
foreach ($digest in @($RequestSha256,$GenerationId,$ExpectedGeneration)) { Assert-CompanionLibraryDigest $digest }
$identity=Read-CompanionInstalledIdentity $ExpectedAddress $ManifestSha256
$directory=Join-Path $identity.root 'admin/gateway'
Assert-PilotPath $directory
Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
$path=Join-Path $directory 'operation.lock'
Assert-PilotSingleFile $path
$lock=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try {
    $owner=Read-CompanionInstalledOwner $ExpectedAddress $ManifestSha256
    $worker=Read-CompanionLibraryWorker $owner $UpdateJournals
    if ($Mode -eq 'Inspect') {
        $candidate=Read-CompanionLibraryCandidate $owner $worker $Attempt $RequestSha256 $GenerationId
        $active=Read-PilotRuntimeJson (Join-Path $owner.root 'library/active.json')
        if ($active.generation_id -cne $ExpectedGeneration) { throw 'Expected library generation differs.' }
        $null=Read-CompanionLibraryNativePublication $owner $worker $active (Join-Path $owner.root 'admin/library-publication.json')
        Read-CompanionLibraryPublicationHistory $owner $worker $active
        @{attemptId=$Attempt;generationId=$GenerationId;expectedGeneration=$ExpectedGeneration;requestSha256=$RequestSha256;
            pdfCount=$candidate.pdfCount;pdfBytes=$candidate.pdfBytes;producerCleanupVerified=$true;
            publicationVerificationRequired=$true;published=$false;mutation=$false} | ConvertTo-Json
    } else {
        Publish-CompanionLibraryGeneration $owner $worker $Attempt $RequestSha256 $GenerationId $ExpectedGeneration | ConvertTo-Json -Depth 5
    }
} finally { $lock.Dispose() }
