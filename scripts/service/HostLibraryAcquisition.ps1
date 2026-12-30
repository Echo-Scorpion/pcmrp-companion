# Configure the already installed acquisition pair for the published resource.
# No acquisition command, service start, publication or source-data operation.
function Read-CompanionLibraryAcquisitionJson([string]$Path) {
    Assert-PilotSingleFile $Path
    if ((Get-Item -LiteralPath $Path).Length -gt 8192) { throw 'Library acquisition metadata exceeds its bound.' }
    return Read-PilotJson $Path
}

function Read-CompanionLibraryReadOrigin($Owner) {
    $root=$Owner.root
    $installed=Read-CompanionLibraryAcquisitionJson (Join-Path $root 'admin/library/complete.json')
    Assert-CompanionFields $installed @('schema','instanceId','manifestSha256','resourceId','generationId','attemptId',
        'requestSha256','setupRequest','setupOperationSha256','enrollmentSha256')
    foreach ($field in $installed.PSObject.Properties) {
        if ($field.Value -isnot [string]) { throw 'Invalid installed library field type.' }
    }
    if ($installed.schema -cne 'companion-library-installed-1' -or $installed.instanceId -cne $Owner.ids.app -or
        $installed.manifestSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $installed.requestSha256 -cnotmatch '\A[a-f0-9]{64}\z') {
        throw 'Published library installation differs from the selected application.'
    }
    Assert-PilotUuid $installed.attemptId 'N'
    Assert-PilotUuid $installed.resourceId 'D'
    Assert-PilotUuid $installed.setupRequest 'N'
    if ($installed.generationId -cnotmatch '\A[a-f0-9]{64}\z' -or
        $installed.setupOperationSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or
        $installed.enrollmentSha256 -cnotmatch '\A[A-F0-9]{64}\z') { throw 'Invalid installed library receipt.' }
    $requestPath=Join-Path $root ('admin/library/attempts/'+$installed.attemptId+'/request.json')
    $request=Read-CompanionLibraryAcquisitionJson $requestPath
    if ((Get-FileHash -LiteralPath $requestPath).Hash.ToLowerInvariant() -cne $installed.requestSha256) { throw 'Imported library request changed.' }
    Assert-CompanionFields $request @('schema','attempt_id','instance_id','resource_id','drive_id','folder_id','download_host',
        'tenant_id','application_id','certificate_thumbprint','certificate_sha256','deadline_seconds')
    foreach ($field in $request.PSObject.Properties) {
        if ($field.Name -cne 'deadline_seconds' -and $field.Value -isnot [string]) { throw 'Invalid library request field type.' }
    }
    if ($request.schema -cne 'companion-library-request-1' -or $request.attempt_id -cne $installed.attemptId -or
        $request.instance_id -cne $Owner.ids.app -or $request.resource_id -cne $installed.resourceId) { throw 'Library acquisition resource differs.' }
    foreach ($name in @('instance_id','resource_id','tenant_id','application_id')) { Assert-PilotUuid $request.$name 'D' }
    if ($request.drive_id -isnot [string] -or $request.drive_id -cnotmatch '\A[A-Za-z0-9_!-]{1,512}\z' -or
        $request.folder_id -isnot [string] -or $request.folder_id.Length -lt 1 -or $request.folder_id.Length -gt 512 -or
        $request.folder_id -cmatch '[\x00-\x1f]' -or
        $request.download_host -isnot [string] -or $request.download_host -cnotmatch '\A[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.sharepoint\.com\z' -or
        $request.certificate_thumbprint -isnot [string] -or $request.certificate_thumbprint -cnotmatch '\A[A-F0-9]{40}\z' -or
        $request.certificate_sha256 -isnot [string] -or $request.certificate_sha256 -cnotmatch '\A[a-f0-9]{64}\z' -or
        ($request.deadline_seconds -isnot [int] -and $request.deadline_seconds -isnot [long]) -or
        $request.deadline_seconds -lt 1 -or $request.deadline_seconds -gt 1800) { throw 'Invalid library acquisition template.' }
    $enrollmentPath=Join-Path $root 'backend/library.json'
    $enrollment=Read-CompanionLibraryAcquisitionJson $enrollmentPath
    Assert-CompanionFields $enrollment @('schema','instance_id','resource_id','drive_id','folder_id')
    foreach ($field in $enrollment.PSObject.Properties) {
        if ($field.Value -isnot [string]) { throw 'Invalid library enrollment field type.' }
    }
    if ($enrollment.schema -cne 'companion-library-enrollment-1' -or
        (Get-FileHash -LiteralPath $enrollmentPath).Hash -cne $installed.enrollmentSha256) { throw 'Published library enrollment changed.' }
    foreach ($name in @('instance_id','resource_id','drive_id','folder_id')) {
        if ($enrollment.$name -cne $request.$name) { throw 'Library worker differs from the read resource.' }
    }
    $publicationPath=Join-Path $root 'library/active.json'
    $publication=Read-CompanionLibraryAcquisitionJson $publicationPath
    Assert-CompanionFields $publication @('schema','instance_id','resource_id','generation_id','publication_id')
    foreach ($field in $publication.PSObject.Properties) {
        if ($field.Value -isnot [string]) { throw 'Invalid library publication field type.' }
    }
    Assert-PilotUuid $publication.publication_id 'D'
    if ($publication.schema -cne 'companion-library-publication-1' -or
        $publication.instance_id -cne $Owner.ids.app -or $publication.resource_id -cne $installed.resourceId -or
        $publication.generation_id -isnot [string] -or $publication.generation_id -cnotmatch '\A[a-f0-9]{64}\z') {
        throw 'Published library resource differs.'
    }
    foreach ($name in @('library-host/Pcmrp.LibraryWorkerHost.exe','library-worker/LibraryWorker.exe')) {
        $null=Get-PilotEntryHash $Owner.manifest $name
    }
    $template=[ordered]@{schema='companion-library-worker-1'}
    foreach ($name in @('instance_id','resource_id','drive_id','folder_id','download_host','tenant_id','application_id',
        'certificate_thumbprint','certificate_sha256','deadline_seconds')) { $template[$name]=$request.$name }
    return @{installed=$installed;template=$template;publication=$publication}
}

function Read-CompanionLibraryAcquisitionPlan($Owner, [string[]]$UpdateJournals=@()) {
    $root=$Owner.root
    foreach ($name in @('admin/library-acquisition','backend/library-worker.json','backend/library-acquisition.json','backend/library-acquisition.json.pending','runtime/library')) {
        if (Test-Path -LiteralPath (Join-Path $root $name)) { throw 'Library acquisition setup retains work; inspect instead of repeating.' }
    }
    $origin=Read-CompanionLibraryReadOrigin $Owner
    $installed=$origin.installed;$template=$origin.template
    if ($origin.publication.generation_id -cne $installed.generationId) { throw 'Initial published library differs.' }
    $lineage=@()
    if ($installed.manifestSha256 -cne $Owner.state.packageIdentity) {
        $chain=Read-CompanionScheduleUpdateChain $Owner $installed.manifestSha256 $UpdateJournals
        $lineage=$chain.journals
    } elseif ($UpdateJournals.Count) { throw 'Unexpected library package lineage for the initial package.' }
    $grant=Read-CompanionLibraryKeyGrant $template $Owner.state.identities.app
    return @{template=$template;configurationSha256=(Get-CompanionLibraryTextDigest ($template | ConvertTo-Json -Depth 8 -Compress));
        grant=$grant;sourceStateSha256=(Get-FileHash -LiteralPath (Join-Path $root 'admin/source-cycle-state.json')).Hash;
        publicationSha256=(Get-FileHash -LiteralPath (Join-Path $root 'library/active.json')).Hash;lineage=$lineage}
}

function Install-CompanionLibraryAcquisition([string]$Address, [string]$ManifestSha256, [string[]]$UpdateJournals=@()) {
    $hostState=Read-CompanionWorkerUpdateHost $Address $ManifestSha256
    $owner=$hostState.owner;$root=$owner.root
    $selected=Read-CompanionLibraryAcquisitionPlan $owner $UpdateJournals
    $journal=Join-Path $root 'admin/library-acquisition'
    New-PilotDirectory $journal (New-PilotDescriptor $true)
    Write-PilotNewJson (Join-Path $journal 'started.json') @{
        schema='companion-library-worker-install-1';instanceId=$owner.ids.app;manifestSha256=$ManifestSha256;
        configurationSha256=$selected.configurationSha256;certificateSha256=$selected.grant.certificateSha256;
        appSid=$owner.state.identities.app;keyPath=$selected.grant.keyPath;keyBeforeSddl=$selected.grant.before.Sddl;
        keyAfterSddl=$selected.grant.after.Sddl;sourceStateSha256=$selected.sourceStateSha256;publicationSha256=$selected.publicationSha256;
        lineage=$selected.lineage;observedAtUtc=[DateTime]::UtcNow.ToString('o')
    }
    foreach ($name in @('runtime/library','runtime/library/attempts','runtime/library/commands')) {
        New-PilotDirectory (Join-Path $root $name) (New-PilotDescriptor $true)
    }
    Set-PilotTreeAccess $root 'runtime/library' $owner.plan
    Set-CompanionLibraryKeyGrant $selected.grant
    $configuration=Join-Path $root 'backend/library-worker.json'
    Write-PilotNewJson $configuration $selected.template
    Set-PilotTreeAccess $root 'backend/library-worker.json' $owner.plan
    if ((Get-FileHash -LiteralPath $configuration).Hash.ToLowerInvariant() -cne $selected.configurationSha256 -or
        (Get-FileHash -LiteralPath (Join-Path $root 'admin/source-cycle-state.json')).Hash -cne $selected.sourceStateSha256 -or
        (Get-FileHash -LiteralPath (Join-Path $root 'library/active.json')).Hash -cne $selected.publicationSha256) {
        throw 'Library setup readback differs; retained intent requires inspection.'
    }
    Assert-PilotTreeAccess $root 'runtime/library' $owner.plan
    Assert-PilotTreeAccess $root 'backend/library-worker.json' $owner.plan
    $credential=Read-CompanionLibraryCertificate $selected.template
    if ($credential.keyPath -cne $selected.grant.keyPath -or
        $credential.certificateSha256 -cne $selected.grant.certificateSha256) { throw 'Library certificate mapping changed before completion.' }
    if ((Get-Acl -LiteralPath $selected.grant.keyPath).Sddl -cne $selected.grant.after.Sddl) { throw 'Library key grant changed before completion.' }
    $receipt=@{schema='companion-library-worker-installed-1';instanceId=$owner.ids.app;manifestSha256=$ManifestSha256;
        resourceId=$selected.template.resource_id;configurationSha256=$selected.configurationSha256;
        certificateSha256=$selected.grant.certificateSha256;appSid=$owner.state.identities.app;
        keyBeforeSha256=$selected.grant.beforeSha256;keyAfterSha256=$selected.grant.afterSha256;
        sourceStateSha256=$selected.sourceStateSha256;publicationSha256=$selected.publicationSha256;observedAtUtc=[DateTime]::UtcNow.ToString('o')}
    Write-PilotNewJson (Join-Path $journal 'complete.json') $receipt
    return $receipt
}
