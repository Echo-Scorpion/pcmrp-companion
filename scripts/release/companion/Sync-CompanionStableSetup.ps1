# Reconcile from the signed live pointer, including a feed promotion interrupted before OneDrive delivery.
[CmdletBinding()]
param([string]$SetupConfigurationPath, [switch]$Verify)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'CompanionPublication.ps1')
. (Join-Path $PSScriptRoot 'StableWorkstationSetup.ps1')
. (Join-Path $PSScriptRoot 'Wait-CompanionSetupSync.ps1')
$config=Get-CompanionPublicationConfiguration $SetupConfigurationPath
Invoke-WithCompanionPublicationLock $config {
    $work=[IO.Directory]::CreateDirectory((Join-Path ([IO.Path]::GetTempPath()) ('companion-reconcile-'+[guid]::NewGuid().ToString('N')))).FullName
    try {
        $envelope=Join-Path $work 'current.json'
        $release=Get-CompanionLiveStableRelease $config $envelope
        $receiptPath=Get-CompanionDeliveryReceiptPath $config
        $destination=Join-Path $config.InstallersDirectory 'Setup.exe'
        if (!$Verify -and [IO.File]::Exists($receiptPath) -and [IO.File]::Exists($destination)) {
            # Previously acknowledged uploads need only a metadata check between daily full verifications.
            $current=$false
            try {
                $previous=Get-Content -Raw -LiteralPath $receiptPath | ConvertFrom-Json
                Assert-CompanionPublicationMatches $release $previous.release
                $item=Get-Item -LiteralPath $destination -Force
                $current=$previous.publisher -ceq $config.PublisherSha256 -and $previous.destination -ieq $item.FullName -and
                    $previous.bytes -eq $item.Length -and $previous.lastWriteUtcTicks -ceq $item.LastWriteTimeUtc.Ticks.ToString() -and
                    $previous.cloudSync -eq [bool]$config.RequireCloudSync -and $previous.setupSha256 -cmatch '^[A-F0-9]{64}$' -and
                    [DateTimeOffset]::Parse($previous.verifiedUtc) -gt [DateTimeOffset]::UtcNow.AddDays(-1)
            } catch { $current=$false }
            if ($current) { [pscustomobject]@{version=$release.version;status='Current';setupSha256=$previous.setupSha256}; return }
        }
        $name=Get-CompanionInstallerName $release.version
        $inner=Join-Path $config.ReleasesDirectory ($release.version+'/Deployment/Updates/stable/'+$name)
        $cached=$false
        if ([IO.File]::Exists($inner)) {
            try { Assert-CompanionReleaseFile $inner $release.installerSha256 $release.installerBytes; $cached=$true }
            catch { Write-Verbose 'Fetching a verified copy because the archived installer differs from the signed release.' }
        }
        if (!$cached) {
            $inner=Join-Path $work $name
            $null=Receive-CompanionFile ([uri]($config.FeedBase.TrimEnd('/')+'/stable/'+$name)) $inner $release.installerBytes -CertificateSha256 $config.FeedCertificateSha256
        }
        $stage=New-StableWorkstationSetupStage -SignedRelease $envelope -Installer $inner -PublisherSha256 $config.PublisherSha256 -Configuration $config
        Assert-CompanionPublicationMatches $release (Get-CompanionLiveStableRelease $config (Join-Path $work 'recheck.json'))
        $result=Complete-CompanionWorkstationPublication $config $release $stage
        [pscustomobject]@{version=$release.version;status='Verified';setupSha256=$result.setupSha256}
    } finally {
        foreach ($file in [IO.Directory]::EnumerateFiles($work)) { [IO.File]::Delete($file) }
        [IO.Directory]::Delete($work,$false)
    }
}
