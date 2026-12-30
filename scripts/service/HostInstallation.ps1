# Initial private installation. Import shared package/security/runtime/IIS and
# Set-UpPilotHost helpers, then Companion package/security/setup/lifecycle.
# No public site, firewall rule, app start or production connection is created.
function Get-CompanionInstallationRoot {
    return Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'PCMRPCompanionService'
}

function Assert-CompanionPrivateResources([string]$Root) {
    if (Test-Path -LiteralPath $Root) { throw 'Companion installation already exists; inspect retained evidence.' }
    foreach ($profile in @('app','database')) {
        if ($null -ne (Get-CompanionOwnedService $Root $profile)) { throw 'Companion service already exists.' }
    }
    if (@([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object Port -in @(15434,18450)).Count) {
        throw 'Companion private port is occupied; existing listeners remain untouched.'
    }
    $manager=New-PilotIisManager
    try {
        if ($null -ne $manager.Sites['PCMRP-Companion'] -or $null -ne $manager.ApplicationPools['PCMRP-Companion']) {
            throw 'Companion IIS name already exists.'
        }
    } finally { $manager.Dispose() }
}

function Get-CompanionRuntimeIdentities {
    $identities=@{}
    foreach ($entry in @(@('app','NT SERVICE\PCMRPCompanion'),@('database','NT SERVICE\PCMRPCompanionDatabase'),@('pool','IIS AppPool\PCMRP-Companion'))) {
        $identities[$entry[0]]=[Security.Principal.NTAccount]::new($entry[1]).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    $null=Get-CompanionAccessPlan $identities
    return $identities
}

function Assert-CompanionPrivateIis([string]$LayoutSha256) {
    if ((Read-OtherIisLayout (Get-PilotIisConfigPath) 'PCMRP-Companion') -cne $LayoutSha256) { throw 'Existing IIS configuration changed.' }
    $manager=New-PilotIisManager
    try {
        $pool=$manager.ApplicationPools['PCMRP-Companion']
        if ($null -ne $manager.Sites['PCMRP-Companion'] -or $null -eq $pool -or $pool.State -ne 'Stopped' -or $pool.AutoStart -or
            $pool.ManagedRuntimeVersion -cne 'v4.0' -or $pool.ManagedPipelineMode -ne 'Integrated' -or
            $pool.ProcessModel.IdentityType -ne 'ApplicationPoolIdentity' -or $pool.ProcessModel.MaxProcesses -ne 1 -or
            $pool.ProcessModel.LoadUserProfile -or $pool.ProcessModel.IdleTimeout -ne [TimeSpan]::Zero -or
            $pool.Enable32BitAppOnWin64 -or $pool.QueueLength -ne 10 -or -not $pool.Recycling.DisallowOverlappingRotation) {
            throw 'Companion private pool differs from its stopped configuration.'
        }
        foreach ($site in $manager.Sites) {
            foreach ($application in $site.Applications) {
                if ($application.ApplicationPoolName -ieq 'PCMRP-Companion') { throw 'Companion private pool is used by a site.' }
            }
        }
    } finally { $manager.Dispose() }
}

function Copy-CompanionPinnedInput([string]$Source, [string]$Target, [long]$Bytes, [string]$Sha256) {
    Assert-PilotSingleFile $Source
    if ($Bytes -lt 1 -or $Bytes -gt 1073741824 -or $Sha256 -cnotmatch '\A[A-Fa-f0-9]{64}\z') { throw 'Invalid selected input bounds.' }
    $inputStream=[IO.FileStream]::new($Source,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try { Copy-PilotStream $inputStream $Target $Bytes } finally { $inputStream.Dispose() }
    Assert-PilotSingleFile $Target
    Assert-PilotDescriptor (Get-Acl -LiteralPath $Target) $false @{} $true $true
    if ((Get-FileHash -LiteralPath $Target -Algorithm SHA256).Hash -cne $Sha256.ToUpperInvariant()) { throw 'Selected installation input changed.' }
}

function Read-CompanionInitialSelection([string]$Baseline, [string]$BaselineSha256, [string]$Generation,
    [string]$GenerationId, [string]$SourceInstance) {
    Assert-PilotUuid $SourceInstance 'D'
    if ($BaselineSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or $GenerationId -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Invalid selected input identity.' }
    Assert-PilotSingleFile $Baseline
    $bytes=(Get-Item -LiteralPath $Baseline).Length
    if ($bytes -lt 1 -or $bytes -gt 17825792 -or (Get-FileHash -LiteralPath $Baseline).Hash -cne $BaselineSha256.ToUpperInvariant()) {
        throw 'Selected shared policy baseline changed.'
    }
    $selected=Read-CompanionSealedGeneration $Generation $GenerationId $SourceInstance
    return @{baselineBytes=$bytes;manifestBytes=$selected.manifestBytes;snapshotBytes=$selected.snapshotBytes;snapshotSha256=$selected.snapshotSha256;metadata=$selected.metadata}
}

function Get-CompanionGenerationBomFiles($Metadata) {
    if ($Metadata.partMasterProjection -cne 'partmast-native-revision-v3') { return }
    $receipt=$Metadata.receipt
    if ($receipt.storedByteIdentityVerified -isnot [bool] -or -not $receipt.storedByteIdentityVerified -or
        $receipt.receiptSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or $receipt.files -isnot [array] -or
        $receipt.files.Count -gt 16) { throw 'Engineering source requires a verified capture inventory.' }
    foreach ($name in @('BOM.DBF','BOM.FPT')) {
        $matching=@($receipt.files | Where-Object { $_.name -ieq $name })
        if ($matching.Count -ne 1) { throw 'Engineering source requires one native BOM table and its memo.' }
        $file=$matching[0]
        if ($file.name -cne $name -or $file.sha256 -cnotmatch '\A[A-F0-9]{64}\z' -or
            ($file.bytes -isnot [int] -and $file.bytes -isnot [long]) -or $file.bytes -lt 1 -or $file.bytes -gt 268435456 -or
            ($file.lastWriteUtcTicks -isnot [int] -and $file.lastWriteUtcTicks -isnot [long]) -or
            $file.lastWriteUtcTicks -lt 0 -or $file.lastWriteUtcTicks -gt [DateTime]::MaxValue.Ticks) {
            throw 'Engineering source capture file descriptor differs.'
        }
        $file
    }
}

function Copy-CompanionGenerationBomSource([string]$Prepared, [string]$Destination, $Metadata) {
    $files=@(Get-CompanionGenerationBomFiles $Metadata)
    if (!$files.Count) { return }
    $origin=Join-Path $Prepared 'source'
    $target=Join-Path $Destination 'source'
    New-PilotDirectory $target (New-PilotDescriptor $true)
    foreach ($file in $files) {
        $published=Join-Path $target $file.name
        Copy-CompanionPinnedInput (Join-Path $origin $file.name) $published $file.bytes $file.sha256
        [IO.File]::SetLastWriteTimeUtc($published,[datetime]::new([long]$file.lastWriteUtcTicks,[DateTimeKind]::Utc))
    }
}

function Test-CompanionGenerationBomSource([string]$Directory, $Metadata) {
    $source=Join-Path $Directory 'source'
    if (-not (Test-Path -LiteralPath $source)) { return $false }
    Assert-PilotPath $source
    $files=@(Get-CompanionGenerationBomFiles $Metadata)
    $actual=@(Get-ChildItem -LiteralPath $source -Force)
    if ($files.Count -ne 2 -or $actual.Count -ne 2) { throw 'Published Engineering source membership differs.' }
    foreach ($file in $files) {
        $path=Join-Path $source $file.name
        Assert-PilotSingleFile $path
        $item=Get-Item -LiteralPath $path -Force
        if ($item.Name -cne $file.name -or $item.Length -ne $file.bytes -or
            $item.LastWriteTimeUtc.Ticks -ne $file.lastWriteUtcTicks -or (Get-FileHash -LiteralPath $path).Hash -cne $file.sha256) {
            throw 'Published Engineering BOM source differs from its capture.'
        }
    }
    return $true
}

# Initial installation and maintained refresh admit the same sealed input.
# Receipt semantics were verified by native preparation; this boundary checks
# selected provenance and byte identity before copying application-readable files.
function Read-CompanionSealedGeneration([string]$Generation, [string]$GenerationId, [string]$SourceInstance) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $SourceInstance 'D'
    if ($GenerationId -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Invalid selected generation identity.' }
    $manifest=Join-Path $Generation 'generation.json'
    Assert-PilotSingleFile $manifest
    $null=Read-PilotText $manifest 16384
    if ((Get-FileHash -LiteralPath $manifest).Hash -cne $GenerationId.ToUpperInvariant()) { throw 'Selected generation changed.' }
    $metadata=Read-PilotJson $manifest
    if ($metadata.schema -cne 'pcmrp-prepared-source-1' -or $metadata.backendPublished -isnot [bool] -or $metadata.backendPublished -or
        $metadata.receipt.instanceId -cne $SourceInstance -or $metadata.snapshotSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or
        ($metadata.snapshotBytes -isnot [int] -and $metadata.snapshotBytes -isnot [long]) -or
        $metadata.snapshotBytes -lt 1 -or $metadata.snapshotBytes -gt 1073741824) { throw 'Selected generation provenance differs.' }
    $snapshot=Join-Path $Generation 'snapshot.db'
    Assert-PilotSingleFile $snapshot
    if ((Get-Item -LiteralPath $snapshot).Length -ne $metadata.snapshotBytes -or
        (Get-FileHash -LiteralPath $snapshot).Hash -cne $metadata.snapshotSha256.ToUpperInvariant()) { throw 'Selected snapshot changed.' }
    return @{metadata=$metadata;manifestBytes=(Get-Item -LiteralPath $manifest).Length;snapshotBytes=$metadata.snapshotBytes;snapshotSha256=$metadata.snapshotSha256}
}

function Install-CompanionPrivateHost([string]$Content, [string]$ManifestSha256, [string]$Address,
    [string]$Baseline, [string]$BaselineSha256, [string]$Generation, [string]$GenerationId,
    [string]$SourceInstance, [string]$AdministratorSid) {
    $ErrorActionPreference='Stop'
    Assert-PilotHostPrerequisites $Address
    Assert-PilotPerson $AdministratorSid
    $root=Get-CompanionInstallationRoot
    Assert-CompanionPrivateResources $root
    $selected=Read-CompanionInitialSelection $Baseline $BaselineSha256 $Generation $GenerationId $SourceInstance
    $manifest=Read-CompanionPayload (Join-Path $Content 'payload') (Join-Path $Content 'payload-manifest.json') $ManifestSha256
    Assert-PilotTreeAccess $Content '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    $setup=Get-PilotEntryHash $manifest 'setup-host/Pcmrp.CompanionSetup.exe'
    $state=@{schema='companion-private-install-1';root=$root;token=[guid]::NewGuid().ToString('N');phase='installing';
        address=$Address;packageIdentity=$ManifestSha256;baselineSha256=$BaselineSha256;generationId=$GenerationId;
        sourceInstanceId=$SourceInstance;administratorSid=$AdministratorSid;enrollment=@{};preparations=@{};
        existingLayoutSha256=(Read-OtherIisLayout (Get-PilotIisConfigPath) 'PCMRP-Companion');identities=@{};
        signingCertificate='';signingKeyPath='';signingSha256='';observedAtUtc='';cleanup=$null}
    New-PilotDirectory $root (New-PilotDescriptor $true)
    try {
        Save-OwnedHostState $root $state
        Copy-OwnedInstalledPayload $root $Content $manifest $ManifestSha256 'companion'
        foreach ($name in @('admin','admin/inputs','admin/temp','admin/operations','backend','database','runtime','runtime/temp','runtime/views','database-runtime','database-runtime/temp','generations')) {
            New-PilotDirectory (Join-Path $root $name) (New-PilotDescriptor $true)
        }
        foreach ($profile in @('app','database')) {
            Register-CompanionService $root $profile (Get-PilotEntryHash $manifest (Get-CompanionServiceProfile $profile).executable)
        }
        New-OwnedIisPool 'PCMRP-Companion'
        Assert-CompanionPrivateIis $state.existingLayoutSha256
        $state.identities=Get-CompanionRuntimeIdentities
        $plan=Get-CompanionAccessPlan $state.identities
        Save-OwnedHostState $root $state
        $signer=New-OwnedHostCertificate 'signing' $state 'companion'
        $state.signingCertificate=$signer.thumbprint; $state.signingKeyPath=$signer.keyPath; $state.signingSha256=$signer.sha256
        Save-OwnedHostState $root $state
        Write-PilotBytes (Join-Path $root 'admin/inputs/signing-public.cer') $signer.public
        Copy-CompanionPinnedInput $Baseline (Join-Path $root 'admin/inputs/baseline.json') $selected.baselineBytes $BaselineSha256
        Write-PilotNewJson (Join-Path $root 'admin/inputs/selection.json') @{
            schema='companion-install-inputs-1';source_instance_id=$SourceInstance;administrator_sid=$AdministratorSid;
            baseline_sha256=$BaselineSha256;signing_certificate_sha256=$signer.sha256.ToLowerInvariant()
        }
        $null=Invoke-CompanionSetup $root 'Prepare' @{} $setup
        $state.enrollment=@{app=(Read-PilotText (Join-Path $root 'admin/service.id') 36);database=(Read-PilotText (Join-Path $root 'admin/cluster.id') 36);source=$SourceInstance}
        Assert-CompanionIdentities $root 'database' $state.enrollment
        Save-OwnedHostState $root $state
        $null=Initialize-CompanionDatabase $root $state.enrollment $setup
        $prepared=Invoke-CompanionSetup $root 'PrepareDatabaseBoot' $state.enrollment $setup
        $state.preparations.database=$prepared.requestId
        Save-OwnedHostState $root $state
        Set-PilotTreeAccess $root '' $plan
        $null=Start-CompanionPrivateService $root 'database' $state.enrollment $prepared.requestId
        $null=Invoke-CompanionSetup $root 'Enroll' $state.enrollment $setup
        # The generation is a new, protected copy. Only sealed runtime inputs
        # are installed; original DBF capture evidence remains at its source.
        $storage=[guid]::NewGuid().ToString('N')
        $destination=Join-Path $root ('generations/'+$storage)
        New-PilotDirectory $destination (New-PilotDescriptor $true)
        Copy-CompanionPinnedInput (Join-Path $Generation 'generation.json') (Join-Path $destination 'generation.json') $selected.manifestBytes $GenerationId
        Copy-CompanionPinnedInput (Join-Path $Generation 'snapshot.db') (Join-Path $destination 'snapshot.db') $selected.snapshotBytes $selected.snapshotSha256
        Copy-CompanionGenerationBomSource $Generation $destination $selected.metadata
        Write-PilotNewJson (Join-Path $root 'admin/initial-source.json') @{schema='companion-initial-source-1';storage_key=$storage;generation_id=$GenerationId}
        $null=Invoke-CompanionSetup $root 'PublishInitial' $state.enrollment $setup
        $state.cleanup=Disable-CompanionRuntime $root $state.enrollment $state.preparations
        if (-not $state.cleanup.verified) { throw 'Companion installation shutdown is unverified.' }
        # Enroll and publication created administrator-only artifacts after
        # the database started. Finish their exact grants only after shutdown.
        Set-PilotTreeAccess $root '' $plan
        Assert-CompanionPrivateIis $state.existingLayoutSha256
        $state.phase='private-installed'
        Save-OwnedHostState $root $state
        return $state
    } catch {
        $failure=$_.Exception.Message
        # A failed state write cannot suppress attempts to disable exact owned
        # services. Missing identities/receipts remain explicitly unverified.
        try { $state.cleanup=Disable-CompanionRuntime $root $state.enrollment $state.preparations }
        catch { $state.cleanup=@{verified=$false;errors=@($_.Exception.Message)} }
        $state.phase='failed'
        try { Save-OwnedHostState $root $state } catch { Write-Warning 'Installation state write failed; earlier evidence is retained.' }
        throw ('Companion installation failed; stopped-state verified: '+$state.cleanup.verified+'. '+$failure)
    }
}
