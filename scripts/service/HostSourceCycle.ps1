# One maintained source update. Caller admits the installed controls/service and
# holds the gateway operation lock throughout. Restart dispatch uses the existing
# gateway lifecycle only after completed source enrollment and retirement checks.
function Assert-CompanionInitialSourcePublication([hashtable]$Owner, $Prepared, $Request, $Finished, $Result, $Stopped,
    [string]$RequestSha256, [string]$StorageKey) {
    Assert-PilotUuid $Request.request_id 'D'; Assert-PilotUuid $Request.boot_id 'D'; Assert-PilotUuid $StorageKey 'N'
    if ($Request.schema -cne 'companion-source-refresh-1' -or $Request.instance_id -cne $Owner.ids.app -or
        $Request.source_instance_id -cne $Owner.ids.source -or $Request.request_id -cne $Result.request_id -or
        $Request.boot_id -cne $Result.boot_id -or -not $Stopped.disabledVerified -or $Stopped.stopped.app.kind -cne 'terminal' -or
        ([guid]$Stopped.stopped.app.terminal.bootToken).ToString('D') -cne $Request.boot_id -or
        $RequestSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or $Finished.requestSha256 -cne $RequestSha256 -or $Result.request_sha256 -cne $RequestSha256 -or
        $Request.generation.storage_key -cne $StorageKey -or $Request.generation.generation_id -cne $Prepared.generationId -or
        $Request.generation.snapshot_sha256 -cne $Prepared.snapshotSha256 -or $Request.generation.receipt_sha256 -cne $Prepared.receiptSha256 -or
        $Request.generation.captured_at -cne $Prepared.capturedAtUtc) { throw 'Initial publication does not match its request, native generation and stopped boot.' }
}

function Read-CompanionInitialRuntimeDigest($PublishedResult, [string]$RuntimePath) {
    $runtime=Read-PilotRuntimeJson $RuntimePath
    $fields=@('schema','instance_id','source_instance_id','boot_id','request_sha256','request_id','generation_id','cursor','outcome','observed_at_utc')
    Assert-CompanionFields $PublishedResult $fields; Assert-CompanionFields $runtime $fields
    foreach ($key in $fields) {
        if ($PublishedResult.$key -cne $runtime.$key) { throw 'Retained initial runtime result changed.' }
    }
    # The legacy archive reserialized JSON. Keep the verified runtime byte pin
    # used by restart, independently of the archive's equivalent representation.
    return (Get-FileHash -LiteralPath $RuntimePath).Hash.ToLowerInvariant()
}

function Read-CompanionSourceCycleEnrollment([hashtable]$Owner) {
    $ErrorActionPreference='Stop'
    $intentPath=Join-Path $Owner.root 'admin/source-cycle-enrollment-intent.json'
    $initialPath=Join-Path $Owner.root 'admin/source-cycle-initial-state.json'
    $completePath=Join-Path $Owner.root 'admin/source-cycle-enrollment.json'
    foreach ($path in @($intentPath,$initialPath,$completePath)) {
        Assert-PilotSingleFile $path
        Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
        $null=Read-PilotText $path 4096
    }
    $intent=Read-PilotRuntimeJson $intentPath
    $done=Read-PilotRuntimeJson $completePath
    $initial=Read-PilotJson $initialPath
    Assert-CompanionFields $intent @('schema','instanceId','sourceInstanceId','previousNativeRequest','legacyCapture','legacyGeneration','legacyBoot','legacyRuntimeSha256','retention')
    Assert-CompanionFields $done @('schema','instanceId','sourceInstanceId','previousNativeRequest','stateSha256','intentSha256','readerDisabled','gatewayDisabled','observedAtUtc')
    Assert-CompanionFields $initial @('schema','instanceId','sourceInstanceId','lastRequest','retainedRequests','cursor')
    Assert-PilotUuid $intent.previousNativeRequest 'N'; Assert-PilotUuid $intent.legacyCapture 'N'; Assert-PilotUuid $intent.legacyBoot 'D'
    foreach ($value in @($intent.legacyGeneration,$intent.legacyRuntimeSha256)) {
        if ($value -isnot [string] -or $value -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Source enrollment digest differs.' }
    }
    $observed=[DateTimeOffset]::MinValue
    if ($intent.schema -cne 'companion-source-cycle-enrollment-1' -or $done.schema -cne 'companion-source-cycle-enrolled-1' -or
        $initial.schema -cne 'companion-source-cycle-state-1' -or $intent.retention -ne 2 -or
        $done.previousNativeRequest -cne $intent.previousNativeRequest -or $initial.lastRequest -cne $intent.previousNativeRequest -or
        $initial.cursor -cne '0' -or $initial.retainedRequests -isnot [array] -or $initial.retainedRequests.Count -ne 0 -or
        $done.readerDisabled -isnot [bool] -or -not $done.readerDisabled -or $done.gatewayDisabled -isnot [bool] -or -not $done.gatewayDisabled -or
        $done.stateSha256 -cne (Get-FileHash -LiteralPath $initialPath).Hash.ToLowerInvariant() -or
        $done.intentSha256 -cne (Get-FileHash -LiteralPath $intentPath).Hash.ToLowerInvariant() -or
        $done.observedAtUtc -isnot [string] -or $done.observedAtUtc -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z\z' -or
        -not [DateTimeOffset]::TryParse($done.observedAtUtc,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::None,[ref]$observed)) {
        throw 'Source cycle enrollment is incomplete or changed.'
    }
    foreach ($value in @($intent,$done,$initial)) {
        if ($value.instanceId -cne $Owner.ids.app -or $value.sourceInstanceId -cne $Owner.ids.source) { throw 'Source cycle enrollment identity differs.' }
    }
    return @{intent=$intent;initialSha256=$done.stateSha256}
}

function Read-CompanionSourceCycleState([hashtable]$Owner, [string]$PendingClaimSha256='') {
    $ErrorActionPreference='Stop'
    $enrollment=Read-CompanionSourceCycleEnrollment $Owner
    foreach ($name in @('admin/source-cycle.pending.json','admin/source-cycle-state.json.pending')) {
        $pending=Join-Path $Owner.root $name
        if (Test-Path -LiteralPath $pending) {
            # Only the failed-acquisition archiver may inspect the unchanged
            # preceding checkpoint while its exact claim still blocks refresh.
            Assert-PilotSingleFile $pending
            if ($name -cne 'admin/source-cycle.pending.json' -or $PendingClaimSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or
                (Get-FileHash -LiteralPath $pending).Hash -cne $PendingClaimSha256) { throw 'Source cycle has unfinished work; inspect retained evidence.' }
        }
    }
    $path=Join-Path $Owner.root 'admin/source-cycle-state.json'
    Assert-PilotSingleFile $path
    $null=Read-PilotText $path 4096
    $state=Read-PilotJson $path
    Assert-CompanionFields $state @('schema','instanceId','sourceInstanceId','lastRequest','retainedRequests','cursor')
    if ($state.schema -cne 'companion-source-cycle-state-1' -or $state.instanceId -cne $Owner.ids.app -or
        $state.sourceInstanceId -cne $Owner.ids.source -or $state.retainedRequests -isnot [array] -or
        $state.retainedRequests.Count -gt 2 -or @($state.retainedRequests | Select-Object -Unique).Count -ne $state.retainedRequests.Count) {
        throw 'Source cycle state differs from enrollment.'
    }
    Assert-PilotUuid $state.lastRequest 'N'
    Assert-CompanionSequence $state.cursor $true
    $published=@(foreach ($request in $state.retainedRequests) {
        Assert-PilotUuid $request 'N'
        Read-CompanionPublishedSource $Owner $request
    })
    if ($published.Count) {
        if ($state.lastRequest -cne $state.retainedRequests[-1] -or [long]$state.cursor -ne $published[-1].cursor -or
            ($published.Count -eq 2 -and ($published[0].cursor -ge $published[1].cursor -or
                $published[0].staged.captureId -ceq $published[1].staged.captureId))) { throw 'Source cycle publication order differs.' }
        $completion=Read-PilotRuntimeJson (Join-Path $Owner.root ('admin/source-cycles/'+$state.lastRequest+'/complete.json'))
        Assert-CompanionFields $completion @('schema','instanceId','sourceInstanceId','requestId','stateSha256','cursor','generationId')
        if ($completion.schema -cne 'companion-source-cycle-complete-1' -or $completion.instanceId -cne $Owner.ids.app -or
            $completion.sourceInstanceId -cne $Owner.ids.source -or $completion.requestId -cne $state.lastRequest -or
            $completion.cursor -cne $state.cursor -or $completion.generationId -cne $published[-1].staged.generationId -or
            $completion.stateSha256 -cne (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()) { throw 'Source cycle completion differs from its current state.' }
        $journal=Join-Path $Owner.root ('admin/source-cycles/'+$state.lastRequest)
        $intent=Join-Path $journal 'intent.json'; $finished=Join-Path $journal 'finished-claim.json'
        Assert-PilotSingleFile $intent; Assert-PilotSingleFile $finished
        $claim=Read-PilotRuntimeJson $intent
        Assert-CompanionFields $claim @('schema','instanceId','sourceInstanceId','requestId','previousRequest','previousStateSha256','bootId')
        Assert-PilotUuid $claim.previousRequest 'N'; Assert-PilotUuid $claim.bootId 'D'
        if ($claim.schema -cne 'companion-source-cycle-intent-1' -or $claim.instanceId -cne $Owner.ids.app -or
            $claim.sourceInstanceId -cne $Owner.ids.source -or $claim.requestId -cne $state.lastRequest -or
            $claim.previousStateSha256 -isnot [string] -or $claim.previousStateSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or
            (Get-FileHash -LiteralPath $finished).Hash -cne (Get-FileHash -LiteralPath $intent).Hash) { throw 'Source cycle final claim differs from its intent.' }
    } elseif ($state.cursor -cne '0' -or (Get-FileHash -LiteralPath $path).Hash -cne $enrollment.initialSha256.ToUpperInvariant()) {
        throw 'Initial cycle state differs from completed enrollment.'
    }
    return @{state=$state;sha256=(Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()}
}

function Wait-CompanionSourcePublication([hashtable]$Owner, [string]$Request) {
    Assert-PilotUuid $Request 'N'
    $watch=[Diagnostics.Stopwatch]::StartNew()
    do {
        $result=Read-CompanionRefreshCompletion $Owner
        if ($null -ne $result) {
            if ($result.request_id -cne ([guid]$Request).ToString('D')) { throw 'Publication completed another request.' }
            return $result
        }
        Start-Sleep -Milliseconds 250
    } while ($watch.Elapsed.TotalSeconds -lt 120)
    throw 'Source publication acknowledgement timed out; retain work without retry.'
}

function Invoke-CompanionSourceCycle([hashtable]$Owner, [string]$Request, [hashtable]$Review, [switch]$Scheduled) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Request 'N'
    $before=Read-CompanionSourceCycleState $Owner
    if ($Request -ceq $before.state.lastRequest -or $Request -cin $before.state.retainedRequests -or
        (Test-Path -LiteralPath (Join-Path $Owner.root ('admin/operations/'+$Request)))) { throw 'Source cycle requires a fresh request.' }
    $null=Read-CompanionSourceRetentionPolicy $Owner
    $reader=Read-CompanionSourceReader $Owner
    Assert-CompanionReaderDisabled $reader
    $ready=Read-CompanionReady $Owner.root 'app' $Owner.ids $Owner.backendCertificate
    $null=Read-CompanionReady $Owner.root 'database' $Owner.ids ''
    $active=$ready.generation_id
    Assert-CompanionRefreshAvailable $Owner.root
    $liveRequest=Join-Path $Owner.root 'backend/source-refresh.json'
    $runtimeResult=Join-Path $Owner.root 'runtime/source-refresh.json'
    if ((Test-Path -LiteralPath ($runtimeResult+'.next')) -or
        ((Test-Path -LiteralPath $runtimeResult) -and -not (Test-Path -LiteralPath $liveRequest))) {
        throw 'Prior source publication is unresolved; inspect it before acquiring again.'
    }
    if (Test-Path -LiteralPath $liveRequest) {
        $last=Read-CompanionRefreshCompletion $Owner $Request
        if ($null -eq $last -or ([guid]$last.request_id).ToString('N') -cne $before.state.lastRequest) {
            throw 'Prior source request is not the completed cycle.'
        }
        $active=$last.generation_id
    }
    $previousNative=$before.state.lastRequest
    $reviewed=Join-Path $Owner.root 'admin/reviewed-source'
    if (Test-Path -LiteralPath (Join-Path $reviewed $previousNative)) {
        $prior=Read-CompanionStagedSource $Owner $previousNative
        $previousNative=$prior.previousNativeRequest
    }
    $selection=Join-Path $Owner.root 'admin/source-capture.json'
    $native=Read-CompanionPreparedSource $Owner.root $Owner.ids $previousNative (Get-FileHash -LiteralPath $selection).Hash.ToLowerInvariant()
    if ($null -ne $Review) {
        if ($before.sha256 -cne $Review.stateSha256 -or $active -cne $Review.expectedGeneration) {
            throw 'Current source or checkpoint differs from the reviewed handoff.'
        }
        Assert-CompanionReviewedHandoffAvailable $Owner
        $staged=Stage-CompanionReviewedSource $Owner $Request $Review.evidenceDirectory $Review.generationId $active $previousNative
    }
    $parent=Join-Path $Owner.root 'admin/source-cycles'
    if (-not (Test-Path -LiteralPath $parent)) { New-PilotDirectory $parent (New-PilotDescriptor $true) }
    Assert-PilotDescriptor (Get-Acl -LiteralPath $parent) $true
    $journal=Join-Path $parent $Request
    New-PilotDirectory $journal (New-PilotDescriptor $true)
    $claim=Join-Path $Owner.root 'admin/source-cycle.pending.json'
    $intent=Join-Path $journal 'intent.json'
    Write-PilotNewJson $intent @{schema='companion-source-cycle-intent-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
        requestId=$Request;previousRequest=$before.state.lastRequest;previousStateSha256=$before.sha256;bootId=$ready.boot_id}
    if ($null -ne $Review) {
        $statePath=Join-Path $Owner.root 'admin/source-cycle-state.json'
        Copy-CompanionPinnedInput $statePath (Join-Path $journal 'before.json') (Get-Item -LiteralPath $statePath).Length $before.sha256
    }
    Copy-CompanionPinnedInput $intent $claim (Get-Item -LiteralPath $intent).Length (Get-FileHash -LiteralPath $intent).Hash
    # The global claim survives every interrupted phase. A new request cannot
    # bypass it, even if some later receipt had already been written.
    if ($null -eq $Review) {
        $null=Invoke-CompanionSourceAcquisition $Owner $Request
        if ($Scheduled) {
            $check=Compare-CompanionScheduledCapture $Owner $Request $native $active $before
            if ($check.status -ceq 'unchanged') { return $check }
        }
        $staged=Prepare-CompanionAcquiredSource $Owner $Request $previousNative
        if ($Scheduled) { $storage=Compress-CompanionUnpublishedSnapshots $Owner $Request $staged }
    }
    if ((Read-CompanionReady $Owner.root 'app' $Owner.ids $Owner.backendCertificate).boot_id -cne $ready.boot_id) {
        throw 'Application boot changed during source preparation.'
    }
    $sent=Submit-CompanionSourceRefresh $Owner $Request
    if ($sent.bootId -cne $ready.boot_id) { throw 'Application boot changed during source preparation.' }
    $result=Wait-CompanionSourcePublication $Owner $Request
    if ($result.generation_id -cne $staged.generationId -or [long]$result.cursor -le [long]$before.state.cursor) {
        throw 'Source cycle publication did not advance its acknowledged state.'
    }
    $retained=@($before.state.retainedRequests)+@($Request)
    $reader=Read-CompanionSourceReader $Owner
    Assert-CompanionReaderDisabled $reader
    $readerLock=Open-CompanionReaderLock $reader
    try {
        if ($retained.Count -gt 2) {
            $older=$retained[0]; $retained=@($retained[1..2])
            # Raw working copies remain when an externally reviewed cut is
            # involved. Deletion still requires two newer native raw copies.
            $reviewedRequests=@(@($older)+$retained | Where-Object { Test-Path -LiteralPath (Join-Path $reviewed $_) })
            if ($reviewedRequests.Count -eq 0) {
                $null=Remove-CompanionOlderWorkingCopy $Owner $older $retained
                $null=Read-CompanionWorkingRemoval $Owner $older
            } elseif ($Scheduled -and $reviewedRequests.Count -eq 1 -and $reviewedRequests[0] -ceq $older) {
                Retire-CompanionPreHandoffCopies $Owner $older $retained $reader
            }
        }
        $done=Complete-CompanionSourceCycle $Owner $Request $before.sha256 $result $retained
        if ($Scheduled) {
            Write-CompanionSourceCheck $Owner $Request 'published' $staged.generationId $check.capturedAtUtc $done.cursor
            $done.snapshotStorage=$storage
        }
        return $done
    } finally { $readerLock.Dispose() }
}

function Complete-CompanionSourceCycle([hashtable]$Owner, [string]$Request, [string]$PreviousHash, $Result, [string[]]$Retained) {
    $ErrorActionPreference='Stop'
    $journal=Join-Path $Owner.root ('admin/source-cycles/'+$Request)
    $claim=Join-Path $Owner.root 'admin/source-cycle.pending.json'
    $intent=Join-Path $journal 'intent.json'
    Assert-PilotSingleFile $claim; Assert-PilotSingleFile $intent
    $claimHash=(Get-FileHash -LiteralPath $intent).Hash
    if ((Get-FileHash -LiteralPath $claim).Hash -cne $claimHash) { throw 'Source cycle claim changed.' }
    $state=@{schema='companion-source-cycle-state-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
        lastRequest=$Request;retainedRequests=$Retained;cursor=$Result.cursor}
    $saved=Join-Path $journal 'state.json'
    if (-not (Test-Path -LiteralPath $saved)) { Write-PilotNewJson $saved $state }
    Assert-PilotSingleFile $saved
    $record=Read-PilotJson $saved
    Assert-CompanionFields $record @($state.Keys)
    foreach ($key in @('schema','instanceId','sourceInstanceId','lastRequest','cursor')) {
        if ($record.$key -cne $state[$key]) { throw 'Saved source cycle state differs from publication.' }
    }
    if ($record.retainedRequests -isnot [array] -or ($record.retainedRequests -join ',') -cne ($Retained -join ',')) {
        throw 'Saved source cycle retention differs from publication.'
    }
    $digest=(Get-FileHash -LiteralPath $saved).Hash.ToLowerInvariant()
    $complete=@{schema='companion-source-cycle-complete-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
        requestId=$Request;stateSha256=$digest;cursor=$Result.cursor;generationId=$Result.generation_id}
    $completion=Join-Path $journal 'complete.json'
    if (-not (Test-Path -LiteralPath $completion)) { Write-PilotNewJson $completion $complete }
    $record=Read-PilotRuntimeJson $completion
    Assert-CompanionFields $record @($complete.Keys)
    foreach ($key in $complete.Keys) {
        if ($record.$key -cne $complete[$key]) { throw 'Saved source cycle completion differs from publication.' }
    }
    $statePath=Join-Path $Owner.root 'admin/source-cycle-state.json'
    $pending=$statePath+'.pending'
    Assert-PilotSingleFile $statePath
    $current=(Get-FileHash -LiteralPath $statePath).Hash.ToLowerInvariant()
    if ($current -ceq $PreviousHash) {
        if (-not (Test-Path -LiteralPath $pending)) {
            Copy-CompanionPinnedInput $saved $pending (Get-Item -LiteralPath $saved).Length $digest
        }
        Assert-PilotSingleFile $pending
        if ((Get-FileHash -LiteralPath $pending).Hash -cne $digest.ToUpperInvariant() -or
            (Get-FileHash -LiteralPath $statePath).Hash -cne $PreviousHash.ToUpperInvariant()) {
            throw 'Pending or current source cycle state changed during completion.'
        }
        [IO.File]::Replace($pending,$statePath,[Management.Automation.Language.NullString]::Value)
    } elseif ($current -cne $digest -or (Test-Path -LiteralPath $pending)) {
        throw 'Source cycle state changed during completion.'
    }
    if ((Get-FileHash -LiteralPath $claim).Hash -cne $claimHash) { throw 'Source cycle claim changed.' }
    [IO.File]::Move($claim,(Join-Path $journal 'finished-claim.json'))
    return $complete
}

function Resume-CompanionReviewedSourceCycle([hashtable]$Owner, [string]$Request) {
    $ErrorActionPreference='Stop'
    Assert-CompanionReviewedHandoffAvailable $Owner
    $staged=Read-CompanionStagedSource $Owner $Request
    if ($staged.schema -cne 'companion-reviewed-source-staged-1') { throw 'Recovery requires a reviewed source.' }
    $journal=Join-Path $Owner.root ('admin/source-cycles/'+$Request)
    $claim=Join-Path $Owner.root 'admin/source-cycle.pending.json'
    $intentPath=Join-Path $journal 'intent.json'
    Assert-PilotSingleFile $claim; Assert-PilotSingleFile $intentPath
    if ((Get-FileHash -LiteralPath $claim).Hash -cne (Get-FileHash -LiteralPath $intentPath).Hash) { throw 'Source cycle claim changed.' }
    $intent=Read-PilotRuntimeJson $intentPath
    Assert-CompanionFields $intent @('schema','instanceId','sourceInstanceId','requestId','previousRequest','previousStateSha256','bootId')
    if ($intent.schema -cne 'companion-source-cycle-intent-1' -or $intent.requestId -cne $Request -or
        $intent.instanceId -cne $Owner.ids.app -or $intent.sourceInstanceId -cne $Owner.ids.source -or
        $intent.previousStateSha256 -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Reviewed completion intent differs.' }
    $beforePath=Join-Path $journal 'before.json'
    Assert-PilotSingleFile $beforePath
    if ((Get-FileHash -LiteralPath $beforePath).Hash -cne $intent.previousStateSha256.ToUpperInvariant()) {
        throw 'Reviewed predecessor checkpoint changed.'
    }
    $before=Read-PilotJson $beforePath
    if ($before.lastRequest -cne $intent.previousRequest -or $before.retainedRequests -isnot [array] -or
        $before.retainedRequests.Count -gt 2) { throw 'Reviewed predecessor checkpoint differs.' }
    $result=Read-CompanionRefreshCompletion $Owner
    if ($null -eq $result -or $result.request_id -cne ([guid]$Request).ToString('D') -or $result.boot_id -cne $intent.bootId -or
        $result.generation_id -cne $staged.generationId -or [long]$result.cursor -le [long]$before.cursor) {
        throw 'Reviewed publication is not confirmed; recovery cannot submit another request.'
    }
    $retained=@(@($before.retainedRequests)+$Request | Select-Object -Last 2)
    return Complete-CompanionSourceCycle $Owner $Request $intent.previousStateSha256 $result $retained
}

function Assert-CompanionReviewedHandoffAvailable([hashtable]$Owner) {
    $gateway=Read-CompanionGatewayEnrollment $Owner
    if ($gateway.phase -cne 'ready' -or -not (Read-CompanionGatewayStatus $Owner $gateway).readyVerified) {
        throw 'Reviewed source requires a healthy gateway.'
    }
    $path='\'+(Get-CompanionSourceScheduleName $Owner.ids.app)
    $task=(Get-CompanionSourceScheduler).GetFolder('\').GetTask($path)
    if ($task.Path -cne $path -or $task.Enabled -or $task.State -ne 1 -or (Get-CompanionSourceScheduleRunningCount $task) -ne 0) {
        throw 'Reviewed source requires disabled, idle automatic refresh.'
    }
    Assert-CompanionSourceScheduleAcl $task
}

function Assert-CompanionSourceRestart([hashtable]$Owner, $Gateway) {
    $state=(Read-CompanionSourceCycleState $Owner).state
    Assert-CompanionRefreshAvailable $Owner.root
    $runtime=Join-Path $Owner.root 'runtime/source-refresh.json'
    if ((Test-Path -LiteralPath (Join-Path $Owner.root 'backend/source-refresh.json')) -or (Test-Path -LiteralPath ($runtime+'.next'))) {
        throw 'Retire the verified stopped refresh before starting another boot.'
    }
    $status=Read-CompanionGatewayStatus $Owner $Gateway
    if (-not $status.disabledVerified) { throw 'Source restart requires verified gateway shutdown.' }
    if ($state.retainedRequests.Count) {
        $retired=Read-CompanionRefreshRetirement $Owner $state.lastRequest
        $boot=$retired.bootId; $digest=$retired.resultSha256
    } else {
        $enrollment=Read-CompanionSourceCycleEnrollment $Owner
        $boot=$enrollment.intent.legacyBoot; $digest=$enrollment.intent.legacyRuntimeSha256
    }
    # After a later boot with no refresh the native owner has already archived
    # runtime output. The immutable retirement/enrollment still must be valid.
    if (Test-Path -LiteralPath $runtime) {
        Assert-PilotSingleFile $runtime
        if ($status.stopped.app.kind -cne 'terminal' -or ([guid]$status.stopped.app.terminal.bootToken).ToString('D') -cne $boot -or
            (Get-FileHash -LiteralPath $runtime).Hash -cne $digest.ToUpperInvariant()) { throw 'Stopped source result differs from completed retirement.' }
    }
}

function Compress-CompanionUnpublishedSnapshots($Owner, [string]$Request, $Staged) {
    Assert-PilotUuid $Request 'N'
    if ($Staged.schema -cne 'companion-source-staged-1' -or $Staged.storageKey -cne $Request -or $Staged.setupRequest -cne $Request -or $Staged.published -isnot [bool] -or
        $Staged.published -or $Staged.snapshotSha256 -cnotmatch '\A[a-f0-9]{64}\z') {
        throw 'Snapshot compression requires the current unpublished native staging receipt.'
    }
    if (Test-Path -LiteralPath (Join-Path $Owner.root ('admin/source-refresh/'+$Request))) {
        throw 'Source generation was already submitted. Historical snapshots are immutable.'
    }
    $paths=@(
        (Join-Path $Owner.root ('admin/operations/'+$Request+'/generation/snapshot.db')),
        (Join-Path $Owner.root ('generations/'+$Request+'/snapshot.db'))
    )
    $pins=@(foreach ($path in $paths) {
        Assert-PilotSingleFile $path
        if ((Get-FileHash -LiteralPath $path).Hash -cne $Staged.snapshotSha256.ToUpperInvariant()) {
            throw 'Unpublished snapshot differs before compression.'
        }
        (Get-Acl -LiteralPath $path).Sddl
    })
    $volume=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($Owner.root))
    if ($volume.DriveFormat -cne 'NTFS' -or [IO.FileInfo]::new($paths[0]).Length -lt 64KB) { return 'uncompressed' }
    $compressed=0
    for ($i=0;$i -lt $paths.Count;$i++) {
        $path=$paths[$i]
        $before=[IO.File]::GetAttributes($path)
        if (-not ($before -band [IO.FileAttributes]::Compressed)) {
            # Standard filesystem compression keeps both files at their existing
            # paths. Reparse-backed executable compression must never be used.
            $null=& (Join-Path ([Environment]::GetFolderPath('System')) 'compact.exe') /C /Q $path
        }
        Assert-PilotSingleFile $path
        if ((Get-FileHash -LiteralPath $path).Hash -cne $Staged.snapshotSha256.ToUpperInvariant() -or
            (Get-Acl -LiteralPath $path).Sddl -cne $pins[$i]) {
            throw 'Unpublished snapshot bytes or permissions changed during compression.'
        }
        if ([IO.File]::GetAttributes($path) -band [IO.FileAttributes]::Compressed) { $compressed++ }
    }
    return @('uncompressed','one-compressed','both-compressed')[$compressed]
}

function Get-CompanionSourceCapacity([string]$Root) {
    $volume=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($Root))
    $free=[long]$volume.AvailableFreeSpace
    # Two private captures and two snapshots can consume 1 GiB each. The
    # serving BOM and memo are individually capped at 256 MiB. Keep 2 GiB
    # beyond that worst case for the live database and recovery.
    $reserve=6GB+512MB
    $count=0L; $total=0L; $largest=0L; $bomTotal=0L; $largestRetained=0L
    $store=Join-Path $Root 'generations'
    if ([IO.Directory]::Exists($store)) {
        Assert-PilotPath $store
        foreach ($directory in [IO.Directory]::EnumerateDirectories($store)) {
            if ([IO.Path]::GetFileName($directory) -cnotmatch '\A[a-f0-9]{32}\z') { continue }
            Assert-PilotPath $directory
            $file=Join-Path $directory 'snapshot.db'
            if (-not [IO.File]::Exists($file)) { continue }
            Assert-PilotSingleFile $file
            $bytes=[IO.FileInfo]::new($file).Length
            $count++; $total+=$bytes; $largest=[Math]::Max($largest,$bytes)
            $bomBytes=0L
            foreach ($name in @('BOM.DBF','BOM.FPT')) {
                $member=Join-Path $directory ('source/'+$name)
                if ([IO.File]::Exists($member)) {
                    Assert-PilotSingleFile $member
                    $bomBytes += [IO.FileInfo]::new($member).Length
                }
            }
            $bomTotal += $bomBytes
            $largestRetained=[Math]::Max($largestRetained,(2L*$bytes+$bomBytes))
        }
    }
    # Changed native publications retain one prepared and one serving copy.
    # This projection excludes database/WAL, backups and other volume users.
    $daily=2L*$largest*48; $days=$null
    if ($daily) { $days=[Math]::Round([Math]::Max(0L,$free-$reserve)/$daily,1) }
    $retainedDaily=48L*$largestRetained; $retainedDays=$null
    if ($retainedDaily) { $retainedDays=[Math]::Round([Math]::Max(0L,$free-$reserve)/$retainedDaily,1) }
    $state=if ($free -lt $reserve) {'reserve-reached'} elseif ($null -ne $retainedDays -and $retainedDays -le 14) {'review-capacity'} else {'available'}
    return @{availableBytes=$free;reserveBytes=$reserve;state=$state;observedUtc=[DateTime]::UtcNow.ToString('o');
        publishedSnapshotCount=$count;publishedLogicalBytes=$total;largestSnapshotBytes=$largest;
        snapshotBytesPerDayAt48Changes=$daily;snapshotOnlyDaysToReserve=$days;publishedBomSourceBytes=$bomTotal;
        retainedBytesPerDayAt48Changes=$retainedDaily;retainedDaysToReserve=$retainedDays}
}

# Called only after a scheduled readiness check failed. Return one bounded
# category even for older or incomplete status records. A skipped tick must
# never be inferred from its diagnostic.
function Get-CompanionScheduledReadinessFailure($Gateway,$Status) {
    if ($Status -isnot [Collections.IDictionary]) { return 'gateway-status' }
    $known=@('iis-layout','iis-site-or-binding','iis-tls-binding','iis-pool-ownership','firewall-policy',
        'gateway-configuration','iis-state','database-readiness','app-readiness')
    $errors=$Status['errors']
    if ($errors) {
        # Multiple independent guards can fail on the same tick. Derive output
        # from the fixed list; never insert unchecked text in failure.json.
        $reasons=@($known | Where-Object { $_ -cin $errors })
        if (@($errors | Where-Object { $_ -isnot [string] -or $_ -cnotin $known }).Count) {
            $reasons+=@('gateway-status')
        }
        if ($reasons.Count) { return ($reasons -join ', ') }
    }
    if ($Gateway.phase -cne 'ready') { return 'gateway-phase' }
    $ready=$Status['ready']
    $iis=$Status['iis']
    if ($ready -isnot [Collections.IDictionary] -or $iis -isnot [Collections.IDictionary]) { return 'gateway-status' }
    if (!$ready.Contains('database')) { return 'database-readiness' }
    if (!$ready.Contains('app')) { return 'app-readiness' }
    if ($iis['siteState'] -cne 'Started') { return 'iis-site-state' }
    if ($iis['poolState'] -cne 'Started') { return 'iis-pool-state' }
    if (!$iis['publicAdmitted']) { return 'firewall-admission' }
    if (!$iis['blockEffective']) { return 'firewall-block' }
    return 'gateway-status'
}

function Invoke-CompanionSourceCommand([string]$Mode, [string]$ExpectedAddress, [string]$ManifestSha256,
    [string]$Request='', [switch]$Scheduled, [hashtable]$Review) {
    $ErrorActionPreference='Stop'
    if ($Mode -notin @('Refresh','Status','Retire','Start','ArchiveFailure','PublishReviewed','ResumeReviewed')) { throw 'Unknown Companion source operation.' }
    if ($Scheduled -and $Mode -ne 'Refresh') { throw 'Only Refresh may use scheduled admission.' }
    if ($Request -and $Mode -notin @('Refresh','ArchiveFailure','PublishReviewed','ResumeReviewed')) { throw 'This mode does not accept a request identity.' }
    if ($Mode -eq 'PublishReviewed') {
        Assert-PilotUuid $Request 'N'
        if ($null -eq $Review -or -not [IO.Path]::IsPathRooted($Review.evidenceDirectory)) { throw 'Reviewed evidence directory is required.' }
        foreach ($pin in @($Review.stateSha256,$Review.expectedGeneration,$Review.generationId)) {
            if ($pin -isnot [string] -or $pin -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Reviewed source pins are required.' }
        }
    } elseif ($null -ne $Review) { throw 'Review is only allowed for PublishReviewed.' }
    if ($Mode -in @('ArchiveFailure','ResumeReviewed')) { Assert-PilotUuid $Request 'N' }
    if ($Mode -eq 'Refresh') {
        if (-not $Request) { $Request=[guid]::NewGuid().ToString('N') }
        Assert-PilotUuid $Request 'N'
    }
    $identity=Read-CompanionInstalledIdentity $ExpectedAddress $ManifestSha256
    $directory=Join-Path $identity.root 'admin/gateway'
    Assert-PilotPath $directory
    Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
    $path=Join-Path $directory 'operation.lock'
    Assert-PilotSingleFile $path
    Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
    try { $lock=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None) }
    catch {
        $cause=$_.Exception
        while ($cause.InnerException) { $cause=$cause.InnerException }
        # An unattended tick must not queue behind maintenance or another
        # refresh. Other I/O/permission/ownership failures remain failures.
        if ($Scheduled -and $cause -is [IO.IOException] -and ($cause.HResult -band 65535) -in @(32,33)) {
            return @{status='skipped';reason='lifecycle-busy'}
        }
        throw
    }
    try {
        # Current package, permissions and enrollment are admitted only while
        # holding the same lock as service lifetime and update operations.
        $owner=Read-CompanionInstalledOwner $ExpectedAddress $ManifestSha256
        if ($owner.root -cne $identity.root) { throw 'Companion installation changed during admission.' }
        if ($Scheduled) {
            try { $gateway=Read-CompanionGatewayEnrollment $owner }
            catch { throw 'Scheduled source refresh requires verified backend readiness (gateway-enrollment).' }
            try { $status=Read-CompanionGatewayStatus $owner $gateway }
            catch { throw 'Scheduled source refresh requires verified backend readiness (gateway-status).' }
            if ($gateway.phase -ceq 'disabled' -and $status.disabledVerified) {
                $null=Read-CompanionSourceCycleState $owner
                return @{status='skipped';reason='backend-disabled'}
            }
            if ($gateway.phase -cne 'ready' -or -not $status.readyVerified) {
                $reason=Get-CompanionScheduledReadinessFailure $gateway $status
                throw ('Scheduled source refresh requires verified backend readiness ('+$reason+').')
            }
            # Check space for a full acquisition, both snapshots, the serving
            # BOM and memo, and the retained database recovery reserve.
            $capacity=Get-CompanionSourceCapacity $owner.root
            if ($capacity.state -ceq 'reserve-reached') {
                return @{status='skipped';reason='source-volume-headroom';capacity=$capacity}
            }
        }
        if ($Mode -eq 'Status') { return (Read-CompanionSourceCycleState $owner).state }
        if ($Mode -eq 'ArchiveFailure') { return Archive-CompanionFailedAcquisition $owner $Request }
        if ($Mode -eq 'ResumeReviewed') { return Resume-CompanionReviewedSourceCycle $owner $Request }
        if ($Mode -eq 'Retire') { return Retire-CompanionStoppedRefresh $owner (Read-CompanionGatewayEnrollment $owner) }
        if ($Mode -eq 'Start') {
            $gateway=Read-CompanionGatewayEnrollment $owner
            Assert-CompanionSourceRestart $owner $gateway
            return Start-CompanionGateway $owner $gateway
        }
        try {
            $result=Invoke-CompanionSourceCycle $owner $Request $Review -Scheduled:$Scheduled
            if ($Scheduled) {
                $capacity.verifiedInstallationEntries=$owner['verifiedTreeEntries']
                $result.capacity=$capacity
            }
            return $result
        }
        catch {
            if ($Scheduled -and (Test-Path -LiteralPath (Join-Path $owner.root ('admin/source-acquisitions/'+$Request+'/failed.json')))) {
                $saved=Archive-CompanionFailedAcquisition $owner $Request -Scheduled
                return @{status='skipped';reason='capture-unavailable';requestId=$Request;previousStateSha256=$saved.previousStateSha256}
            }
            throw ('Companion source request '+$Request+' failed or is uncertain; inspect retained evidence. '+$_.Exception.Message)
        }
    } finally { $lock.Dispose() }
}
