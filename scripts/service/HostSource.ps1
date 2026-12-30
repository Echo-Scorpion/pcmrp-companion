# Import shared package/security/runtime, then Companion security/runtime/setup/
# installation helpers. Caller owns full installed-package/ACL admission and the
# gateway operation lock. Importing this file changes no resources.
function Read-CompanionPreparedSource([string]$Root, [hashtable]$Enrollment, [string]$Request, [string]$SelectionSha256) {
    $ErrorActionPreference='Stop'
    Assert-CompanionIdentities $Root 'app' $Enrollment
    Assert-PilotUuid $Request 'N'
    if ($SelectionSha256 -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Invalid source selection identity.' }
    $selectionPath=Join-Path $Root 'admin/source-capture.json'
    Assert-PilotSingleFile $selectionPath
    $null=Read-PilotText $selectionPath 4096
    if ((Get-FileHash -LiteralPath $selectionPath).Hash -cne $SelectionSha256.ToUpperInvariant()) { throw 'Selected source capture changed.' }
    $selection=Read-PilotRuntimeJson $selectionPath
    Assert-CompanionFields $selection @('schema','instance_id','source_instance_id','capture_id','reader_configuration_sha256','receipt_sha256')
    if ($selection.schema -cne 'companion-source-capture-1' -or $selection.instance_id -cne $Enrollment.app -or
        $selection.source_instance_id -cne $Enrollment.source -or
        $selection.reader_configuration_sha256 -cnotmatch '\A[a-f0-9]{64}\z' -or $selection.receipt_sha256 -cnotmatch '\A[a-f0-9]{64}\z') {
        throw 'Selected source capture provenance differs.'
    }
    Assert-PilotUuid $selection.capture_id 'N'
    $native=Read-CompanionSourceOperation $Root $Enrollment $Request
    $prepared=$native.prepared
    if ($prepared.captureId -cne $selection.capture_id -or $prepared.selectionSha256 -cne $SelectionSha256 -or
        $prepared.readerConfigurationSha256 -cne $selection.reader_configuration_sha256 -or $prepared.receiptSha256 -cne $selection.receipt_sha256) {
        throw 'Prepared source differs from the selected capture.'
    }
    $source=Join-Path $native.operation 'generation'
    # generation.json includes nested receipt/row data. A flat runtime parser
    # rejects valid output; share the installation's bounded sealed-file reader.
    $sealed=Read-CompanionSourceGeneration $source $prepared $Enrollment.source
    return @{operation=$native.operation;source=$source;prepared=$prepared;sealed=$sealed;completion=$native.completion}
}

function Read-CompanionSourceOperation([string]$Root, [hashtable]$Enrollment, [string]$Request) {
    $ErrorActionPreference='Stop'
    Assert-CompanionIdentities $Root 'app' $Enrollment
    $completion=Read-CompanionSetupCompletion $Root 'PrepareSource' $Request
    $operation=Join-Path $Root ('admin/operations/'+$Request)
    $prepared=Read-PilotRuntimeJson (Join-Path $operation 'operation.json')
    Assert-CompanionFields $prepared @('schema','instanceId','sourceInstanceId','requestId','captureId','selectionSha256',
        'readerConfigurationSha256','generationId','snapshotSha256','receiptSha256','capturedAtUtc')
    $observed=[DateTimeOffset]::MinValue
    if ($prepared.schema -cne 'companion-source-prepared-1' -or $prepared.instanceId -cne $Enrollment.app -or
        $prepared.sourceInstanceId -cne $Enrollment.source -or $prepared.requestId -cne $Request -or
        $prepared.selectionSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or $prepared.readerConfigurationSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or
        $prepared.receiptSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or
        $prepared.generationId -cnotmatch '\A[a-f0-9]{64}\z' -or $prepared.snapshotSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or
        $prepared.capturedAtUtc -isnot [string] -or $prepared.capturedAtUtc -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z\z' -or
        -not [DateTimeOffset]::TryParse($prepared.capturedAtUtc,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::None,[ref]$observed)) {
        throw 'Prepared source differs from native completion.'
    }
    Assert-PilotUuid $prepared.captureId 'N'
    return @{operation=$operation;prepared=$prepared;completion=$completion}
}

function Read-CompanionSourceGeneration([string]$Directory, $Prepared, [string]$SourceInstance) {
    $sealed=Read-CompanionSealedGeneration $Directory $Prepared.generationId $SourceInstance
    if ($sealed.snapshotSha256 -cne $Prepared.snapshotSha256 -or $sealed.metadata.capturedAtUtc -cne $Prepared.capturedAtUtc -or
        $sealed.metadata.receipt.captureId -cne $Prepared.captureId -or $sealed.metadata.receipt.receiptSha256 -cne $Prepared.receiptSha256) {
        throw 'Sealed source differs from its preparation record.'
    }
    return $sealed
}

function Read-CompanionStagedSource([hashtable]$Owner, [string]$Request) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Request 'N'
    $reviewed=Join-Path $Owner.root ('admin/reviewed-source/'+$Request)
    if (Test-Path -LiteralPath $reviewed) { return Read-CompanionReviewedSource $Owner $Request $reviewed }
    $native=Read-CompanionSourceOperation $Owner.root $Owner.ids $Request
    $path=Join-Path $native.operation 'staging.json'
    Assert-PilotSingleFile $path
    $value=Read-PilotRuntimeJson $path
    Assert-CompanionFields $value @('schema','instanceId','sourceInstanceId','setupRequest','setupOperationSha256','selectionSha256',
        'captureId','readerConfigurationSha256','storageKey','generationId','snapshotSha256','receiptSha256','capturedAtUtc','published')
    if ($value.schema -cne 'companion-source-staged-1' -or $value.setupRequest -cne $Request -or $value.storageKey -cne $Request -or
        $value.setupOperationSha256 -cne $native.completion.operationSha256 -or $value.published -isnot [bool] -or $value.published) {
        throw 'Staging receipt differs from native preparation.'
    }
    foreach ($name in @('instanceId','sourceInstanceId','selectionSha256','captureId','readerConfigurationSha256','generationId','snapshotSha256','receiptSha256','capturedAtUtc')) {
        if ($value.$name -cne $native.prepared.$name) { throw 'Staging receipt provenance changed.' }
    }
    $relative='generations/'+$Request
    Assert-PilotTreeAccess $Owner.root $relative $Owner.plan
    $null=Read-CompanionSourceGeneration (Join-Path $Owner.root $relative) $native.prepared $Owner.ids.source
    return $value
}

function Assert-CompanionReviewedGeneration($Sealed, [string]$GenerationId, [string]$ExpectedGeneration) {
    $meta=$Sealed.metadata
    $receipt=$meta.receipt
    foreach ($value in @($receipt.isolatedGenerationId,$receipt.releaseVerificationSha256,
        $receipt.coordinatedCutSha256,$receipt.receiptSha256,$receipt.expectedPredecessor)) {
        if ($value -isnot [string] -or $value -cnotmatch '\A[a-f0-9]{64}\z') {
            throw 'Reviewed source requires complete provenance digests.'
        }
    }
    Assert-PilotUuid $receipt.captureId 'N'
    Assert-PilotUuid $receipt.isolatedInstanceId 'D'
    $date=[DateTimeOffset]::MinValue
    if ($receipt.schema -cne 'pcmrp-reviewed-source-handoff-1' -or $receipt.expectedPredecessor -cne $ExpectedGeneration -or
        $receipt.backendManifest -cnotmatch '\A[A-F0-9]{64}\z' -or $receipt.isolatedInstanceId -ceq $receipt.instanceId -or
        $receipt.isolatedGenerationId -ceq $GenerationId -or $receipt.storedByteIdentityVerified -isnot [bool] -or
        -not $receipt.storedByteIdentityVerified -or $meta.capturedAtUtc -isnot [string] -or
        $meta.capturedAtUtc -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z\z' -or
        -not [DateTimeOffset]::TryParse($meta.capturedAtUtc,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::None,[ref]$date)) {
        throw 'Reviewed source provenance does not match the intended handoff.'
    }
}

function Read-CompanionReviewedSource([hashtable]$Owner, [string]$Request, [string]$Journal) {
    Assert-PilotTreeAccess $Journal '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    $value=Read-PilotRuntimeJson (Join-Path $Journal 'staging.json')
    Assert-CompanionFields $value @('schema','instanceId','sourceInstanceId','storageKey','setupRequest','previousNativeRequest',
        'expectedGeneration','generationId','snapshotSha256','receiptSha256','captureId','capturedAtUtc')
    Assert-PilotUuid $value.previousNativeRequest 'N'
    if ($value.schema -cne 'companion-reviewed-source-staged-1' -or $value.instanceId -cne $Owner.ids.app -or
        $value.sourceInstanceId -cne $Owner.ids.source -or $value.setupRequest -cne $Request -or
        $value.storageKey -cne $Request -or $value.previousNativeRequest -ceq $Request) {
        throw 'Reviewed source staging identity differs.'
    }
    $relative='generations/'+$Request
    Assert-PilotTreeAccess $Owner.root $relative $Owner.plan
    $sealed=Read-CompanionSourceGeneration (Join-Path $Owner.root $relative) $value $Owner.ids.source
    Assert-CompanionReviewedGeneration $sealed $value.generationId $value.expectedGeneration
    return $value
}

function Stage-CompanionReviewedSource([hashtable]$Owner, [string]$Request, [string]$EvidenceDirectory,
    [string]$GenerationId, [string]$ExpectedGeneration, [string]$PreviousNativeRequest) {
    $ErrorActionPreference='Stop'
    $parent=Join-Path $Owner.root 'admin/reviewed-source'
    $relative='generations/'+$Request
    $destination=Join-Path $Owner.root $relative
    if ((Test-Path -LiteralPath $parent) -or (Test-Path -LiteralPath $destination) -or
        (Test-Path -LiteralPath (Join-Path $Owner.root ('admin/operations/'+$Request)))) {
        throw 'A reviewed handoff or selected request already has retained work.'
    }
    Assert-PilotTreeAccess $EvidenceDirectory '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    $sealed=Read-CompanionSealedGeneration $EvidenceDirectory $GenerationId $Owner.ids.source
    Assert-CompanionReviewedGeneration $sealed $GenerationId $ExpectedGeneration
    $receipt=$sealed.metadata.receipt
    if ($receipt.backendManifest -cne $Owner.state.packageIdentity) { throw 'Review used a different backend package.' }
    New-PilotDirectory $parent (New-PilotDescriptor $true)
    $journal=Join-Path $parent $Request
    New-PilotDirectory $journal (New-PilotDescriptor $true)
    New-PilotDirectory $destination (New-PilotDescriptor $true)
    Copy-CompanionPinnedInput (Join-Path $EvidenceDirectory 'snapshot.db') (Join-Path $destination 'snapshot.db') $sealed.snapshotBytes $sealed.snapshotSha256
    Copy-CompanionPinnedInput (Join-Path $EvidenceDirectory 'generation.json') (Join-Path $destination 'generation.json') $sealed.manifestBytes $GenerationId
    Copy-CompanionGenerationBomSource $EvidenceDirectory $destination $sealed.metadata
    Set-PilotTreeAccess $Owner.root $relative $Owner.plan
    Write-PilotNewJson (Join-Path $journal 'staging.json') @{schema='companion-reviewed-source-staged-1';
        instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;storageKey=$Request;setupRequest=$Request;
        previousNativeRequest=$PreviousNativeRequest;expectedGeneration=$ExpectedGeneration;generationId=$GenerationId;
        snapshotSha256=$sealed.snapshotSha256;receiptSha256=$receipt.receiptSha256;captureId=$receipt.captureId;
        capturedAtUtc=$sealed.metadata.capturedAtUtc}
    return Read-CompanionReviewedSource $Owner $Request $journal
}

function Stage-CompanionPreparedSource([hashtable]$Owner, [string]$Request, [string]$SelectionSha256) {
    $ErrorActionPreference='Stop'
    $selected=Read-CompanionPreparedSource $Owner.root $Owner.ids $Request $SelectionSha256
    $receipt=Join-Path $selected.operation 'staging.json'
    # The native operation ID is also the storage claim. Interrupted staging
    # cannot produce a second copy or adopt partial output on a repeated call.
    $relative='generations/'+$Request
    $destination=Join-Path $Owner.root $relative
    if ((Test-Path -LiteralPath $destination) -or (Test-Path -LiteralPath $receipt)) {
        throw 'Source staging already has retained work; inspect it instead of retrying.'
    }
    New-PilotDirectory $destination (New-PilotDescriptor $true)
    $prepared=$selected.prepared; $sealed=$selected.sealed
    Copy-CompanionPinnedInput (Join-Path $selected.source 'generation.json') (Join-Path $destination 'generation.json') $sealed.manifestBytes $prepared.generationId
    Copy-CompanionPinnedInput (Join-Path $selected.source 'snapshot.db') (Join-Path $destination 'snapshot.db') $sealed.snapshotBytes $prepared.snapshotSha256
    Copy-CompanionGenerationBomSource $selected.source $destination $sealed.metadata
    # Only this newly created immutable subtree receives application read access.
    # No runtime writer or active generation is changed; last-good reads can run.
    Set-PilotTreeAccess $Owner.root $relative $Owner.plan
    $result=@{schema='companion-source-staged-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
        setupRequest=$Request;setupOperationSha256=$selected.completion.operationSha256;selectionSha256=$SelectionSha256;
        captureId=$prepared.captureId;readerConfigurationSha256=$prepared.readerConfigurationSha256;
        storageKey=$Request;generationId=$prepared.generationId;snapshotSha256=$prepared.snapshotSha256;
        receiptSha256=$prepared.receiptSha256;capturedAtUtc=$prepared.capturedAtUtc;published=$false}
    Write-PilotNewJson $receipt $result
    return $result
}
