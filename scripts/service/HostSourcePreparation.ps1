# Join acquired bytes to native preparation and staging. The caller admits the
# installed service and holds its gateway operation lock. No task is started,
# publication requested, or older working evidence removed by this boundary.
function Prepare-CompanionAcquiredSource([hashtable]$Owner, [string]$Request, [string]$PreviousRequest) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Request 'N'; Assert-PilotUuid $PreviousRequest 'N'
    if ($Request -ceq $PreviousRequest) { throw 'Source preparation requires a new acquisition.' }
    $reader=Read-CompanionSourceReader $Owner
    Assert-CompanionReaderDisabled $reader
    $readerLock=Open-CompanionReaderLock $reader
    try {
        $acquired=Read-CompanionSourceAcquisition $Owner $Request $reader
        $journal=Join-Path $Owner.root ('admin/source-acquisitions/'+$Request)
        $intent=Join-Path $journal 'preparation-intent.json'
        $selection=Join-Path $Owner.root 'admin/source-capture.json'; $pending=$selection+'.pending'
        foreach ($path in @($intent,$pending,(Join-Path $Owner.root ('admin/operations/'+$Request)))) {
            if (Test-Path -LiteralPath $path) { throw 'Preparation has retained work; inspect it instead of retrying.' }
        }
        Assert-PilotSingleFile $selection
        $null=Read-PilotText $selection 4096
        $previousHash=(Get-FileHash -LiteralPath $selection).Hash.ToLowerInvariant()
        # Never replace an unresolved selection. The previous native completion,
        # empty Job, manifest and snapshot must all still verify first.
        $previous=Read-CompanionPreparedSource $Owner.root $Owner.ids $PreviousRequest $previousHash
        $priorJournal=Join-Path $Owner.root ('admin/source-acquisitions/'+$PreviousRequest)
        if (Test-Path -LiteralPath $priorJournal) {
            # Native success alone is insufficient for a maintained acquisition:
            # later staging or its completion write may have been interrupted.
            $prior=Read-PilotRuntimeJson (Join-Path $priorJournal 'prepared.json')
            Assert-CompanionFields $prior @('schema','instanceId','sourceInstanceId','requestId','selectionSha256','setupOperationSha256','generationId','readerDisabled')
            $stagedPrior=Read-CompanionStagedSource $Owner $PreviousRequest
            if ($prior.schema -cne 'companion-acquisition-prepared-1' -or $prior.instanceId -cne $Owner.ids.app -or
                $prior.sourceInstanceId -cne $Owner.ids.source -or $prior.requestId -cne $PreviousRequest -or
                $prior.selectionSha256 -cne $previousHash -or $prior.setupOperationSha256 -cne $stagedPrior.setupOperationSha256 -or
                $prior.generationId -cne $stagedPrior.generationId -or $prior.readerDisabled -isnot [bool] -or -not $prior.readerDisabled) {
                throw 'Previous acquired source preparation is unresolved.'
            }
        }
        if ($previous.prepared.captureId -ceq $acquired.captureId) { throw 'Acquisition is already the selected source.' }
        Write-PilotNewJson $intent @{schema='companion-source-preparation-intent-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
            requestId=$Request;previousRequest=$PreviousRequest;previousSelectionSha256=$previousHash}
        Copy-CompanionPinnedInput $selection (Join-Path $journal 'previous-selection.json') (Get-Item -LiteralPath $selection).Length $previousHash
        $next=Join-Path $journal 'selection.json'
        Write-PilotNewJson $next @{schema='companion-source-capture-1';instance_id=$Owner.ids.app;source_instance_id=$Owner.ids.source;
            capture_id=$acquired.captureId;reader_configuration_sha256=$acquired.readerConfigurationSha256;receipt_sha256=$acquired.receiptSha256}
        $nextHash=(Get-FileHash -LiteralPath $next).Hash.ToLowerInvariant()
        Copy-CompanionPinnedInput $next $pending (Get-Item -LiteralPath $next).Length $nextHash
        if ((Get-FileHash -LiteralPath $selection).Hash -cne $previousHash.ToUpperInvariant()) { throw 'Previous source selection changed before replacement.' }
        [IO.File]::Replace($pending,$selection,[Management.Automation.Language.NullString]::Value)
        # The acquisition ID is the native request ID, known before launch even
        # if execution fails. Its retained claim cannot be rerun or rebased.
        $completion=Invoke-CompanionSetup $Owner.root 'PrepareSource' $Owner.ids (Get-PilotEntryHash $Owner.manifest 'setup-host/Pcmrp.CompanionSetup.exe') $Request
        $staged=Stage-CompanionPreparedSource $Owner $Request $nextHash
        Assert-CompanionReaderDisabled (Read-CompanionSourceReader $Owner)
        Write-PilotNewJson (Join-Path $journal 'prepared.json') @{schema='companion-acquisition-prepared-1';instanceId=$Owner.ids.app;
            sourceInstanceId=$Owner.ids.source;requestId=$Request;selectionSha256=$nextHash;setupOperationSha256=$completion.operationSha256;
            generationId=$staged.generationId;readerDisabled=$true}
        return $staged
    } finally { $readerLock.Dispose() }
}
