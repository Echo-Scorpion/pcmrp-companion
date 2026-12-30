# Scheduled capture decisions run under the gateway lock, against private copies.
function Read-CompanionDbfFields([string]$Path) {
    Assert-PilotSingleFile $Path
    $stream=[IO.File]::OpenRead($Path)
    $reader=[IO.BinaryReader]::new($stream)
    try {
        $header=$reader.ReadBytes(32)
        if ($header.Length -ne 32) { throw 'Incomplete captured DBF header.' }
        $end=[BitConverter]::ToUInt16($header,8)
        $fields=@{}
        while ($stream.Position -lt $end) {
            $first=$reader.ReadByte()
            if ($first -eq 13 -and $fields.Count) { return $fields }
            $field=$reader.ReadBytes(31)
            if ($field.Length -ne 31) { throw 'Incomplete captured DBF field.' }
            $nameBytes=[byte[]](@($first)+@($field[0..9]))
            $name=[Text.Encoding]::ASCII.GetString($nameBytes).TrimEnd([char]0)
            if ($name -cnotmatch '\A[A-Za-z_][A-Za-z0-9_]{0,10}\z' -or $fields.ContainsKey($name)) { throw 'Invalid captured DBF field.' }
            # Field name, representation, width and decimal precision affect decoding.
            $fields.Add($name,(@($field[10],$field[15],$field[16]) -join ','))
        }
        throw 'Missing captured DBF field terminator.'
    } finally { $reader.Dispose() }
}

function Retire-CompanionPreHandoffCopies($Owner, [string]$Reviewed, [string[]]$Newer, $Reader) {
    # The reviewed generation has no raw reader capture. Once two subsequent
    # native generations exist, the normal removal owner can prove the two
    # native predecessors independently, including both exact newer raw copies.
    $review=Read-CompanionStagedSource $Owner $Reviewed
    $prior=$review.previousNativeRequest
    Assert-PilotUuid $prior 'N'
    $priorJournal=Join-Path $Owner.root ('admin/source-cycles/'+$prior)
    if (-not (Test-Path -LiteralPath (Join-Path $priorJournal 'complete.json'))) { return }
    $intent=Join-Path $priorJournal 'intent.json'
    $claimed=Join-Path $priorJournal 'finished-claim.json'
    foreach ($path in @($intent,$claimed)) { Assert-PilotSingleFile $path }
    if ((Get-FileHash -LiteralPath $intent).Hash -cne (Get-FileHash -LiteralPath $claimed).Hash) { throw 'Native predecessor claim changed.' }
    $record=Read-PilotRuntimeJson $intent
    if ($record.requestId -cne $prior -or $record.instanceId -cne $Owner.ids.app -or $record.sourceInstanceId -cne $Owner.ids.source) { throw 'Wrong native predecessor.' }
    Assert-PilotUuid $record.previousRequest 'N'
    foreach ($id in @($record.previousRequest,$prior)) {
        $prepared=Join-Path $Owner.root ('admin/source-acquisitions/'+$id+'/prepared.json')
        if (-not (Test-Path -LiteralPath $prepared)) { continue }
        $published=Read-CompanionPublishedSource $Owner $id
        $working=Join-Path $Reader.captures $published.staged.captureId
        if (Test-Path -LiteralPath $working) { $null=Remove-CompanionOlderWorkingCopy $Owner $id $Newer }
        $null=Read-CompanionWorkingRemoval $Owner $id
    }
}

function ConvertFrom-CompanionCheckTime($Value) {
    if ($Value -isnot [string] -or $Value -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z\z') { throw 'Invalid source observation time.' }
    return [DateTimeOffset]::Parse($Value,[Globalization.CultureInfo]::InvariantCulture)
}

function Read-CompanionSourceObservation($Owner) {
    $path=Join-Path $Owner.root 'admin/source-last-checked.json'
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    Assert-PilotSingleFile $path
    $last=Read-PilotRuntimeJson $path
    Assert-CompanionFields $last @('schema','instanceId','sourceInstanceId','requestId','outcome','generationId','cursor','capturedAtUtc','checkedAtUtc')
    Assert-PilotUuid $last.requestId 'N'
    Assert-CompanionSequence $last.cursor $false
    if ($last.schema -cne 'companion-source-observation-1' -or $last.instanceId -cne $Owner.ids.app -or
        $last.sourceInstanceId -cne $Owner.ids.source -or $last.outcome -cnotin @('published','unchanged') -or
        $last.generationId -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Source observation differs from its enrollment.' }
    foreach ($instant in @($last.checkedAtUtc,$last.capturedAtUtc)) {
        $null=ConvertFrom-CompanionCheckTime $instant
    }
    return $last
}

function Read-CompanionLatestArchivedCheckFailure($Owner, $Since) {
    $parent=Join-Path $Owner.root 'admin/source-failures'
    if (-not (Test-Path -LiteralPath $parent)) { return $null }
    Assert-PilotPath $parent
    $newest=if ($Since) { ConvertFrom-CompanionCheckTime $Since } else { [DateTimeOffset]::MinValue }
    $latest=$null
    # A capture may fail and be archived for retry while the scheduler remains
    # enabled. Its completed receipt is an observation independent of the task exit code.
    foreach ($directory in [IO.Directory]::EnumerateDirectories($parent)) {
        $id=[IO.Path]::GetFileName($directory)
        Assert-PilotUuid $id 'N'
        $receipt=Join-Path $directory 'complete.json'
        $claim=Join-Path $directory 'failed-claim.json'
        if (-not (Test-Path -LiteralPath $receipt) -or -not (Test-Path -LiteralPath $claim)) { continue }
        Assert-PilotSingleFile $receipt
        $record=Read-PilotRuntimeJson $receipt
        Assert-CompanionFields $record @('schema','instanceId','sourceInstanceId','requestId','intentSha256','claimSha256','previousStateSha256','archived','published','observedAtUtc')
        if ($record.schema -cne 'companion-failed-acquisition-archived-1' -or $record.requestId -cne $id -or
            $record.instanceId -cne $Owner.ids.app -or $record.sourceInstanceId -cne $Owner.ids.source -or
            $record.archived -isnot [bool] -or -not $record.archived -or $record.published -isnot [bool] -or $record.published) {
            throw 'Failed source check archive differs from its enrollment.'
        }
        $observed=ConvertFrom-CompanionCheckTime $record.observedAtUtc
        if ($observed -le $newest) { continue }
        $intent=Join-Path $directory 'intent.json'
        Assert-PilotSingleFile $intent
        Assert-PilotSingleFile $claim
        if ((Get-FileHash -LiteralPath $intent).Hash -ine $record.intentSha256 -or (Get-FileHash -LiteralPath $claim).Hash -ine $record.claimSha256) {
            throw 'Archived source check evidence changed.'
        }
        $evidence=Read-PilotJson $intent
        if ($evidence.schema -cne 'companion-failed-acquisition-archive-1' -or $evidence.instanceId -cne $Owner.ids.app -or
            $evidence.sourceInstanceId -cne $Owner.ids.source -or $evidence.requestId -cne $id -or
            $evidence.claimSha256 -ine $record.claimSha256 -or $evidence.previousStateSha256 -ine $record.previousStateSha256) {
            throw 'Archived source check intent differs.'
        }
        # Prefer the actual native failure time over the later archive operation.
        # A manual archive may contain only a partial capture or no diagnostic.
        $timestamp=$record.observedAtUtc
        $diagnostics=@($evidence.entries | Where-Object { $_ -and -not $_.directory })
        if ($diagnostics.Count) {
            $entry=$diagnostics[0]
            if ($diagnostics.Count -ne 1 -or $entry.name -cnotmatch '\Afailure-[a-f0-9]{32}\.json\z' -or
                @($entry.files).Count -ne 1 -or $entry.files[0].name -cne $entry.name) { throw 'Invalid archived source diagnostic.' }
            $diagnostic=Join-Path $directory $entry.name
            Assert-PilotSingleFile $diagnostic
            $null=Read-PilotText $diagnostic 8192
            if ((Get-FileHash -LiteralPath $diagnostic).Hash -ine $entry.files[0].sha256) { throw 'Archived source diagnostic changed.' }
            $event=Read-PilotJson $diagnostic
            if ($event.schema -cne 'pcmrp-source-failure-1') { throw 'Unknown archived source diagnostic.' }
            $actual=ConvertFrom-CompanionCheckTime $event.observedAtUtc
            if ($actual -gt $observed) { throw 'Source diagnostic follows its archive.' }
            if ($actual -le $newest) { continue }
            $observed=$actual
            $timestamp=$event.observedAtUtc
        }
        $newest=$observed
        $latest=$timestamp
    }
    return $latest
}

function Sync-CompanionSourceCheckStatus($Owner) {
    $ErrorActionPreference='Stop'
    $lock=$null
    try {
        # A completion and a failure pause can coincide. Read both original receipts
        # after serializing the projection; only SYSTEM/Administrators can author it.
        $guard=Join-Path $Owner.root 'admin/source-check-projection.lock'
        $deadline=[Diagnostics.Stopwatch]::StartNew()
        while ($null -eq $lock) {
            try { $lock=[IO.FileStream]::new($guard,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None,4096,[IO.FileOptions]::DeleteOnClose) }
            catch [IO.IOException] { if ($deadline.ElapsedMilliseconds -ge 1500) { throw }; Start-Sleep -Milliseconds 25 }
        }
        $success=$null
        $failed=$null
        try {
            $last=Read-CompanionSourceObservation $Owner
            if ($null -ne $last) {
                $success=@{outcome=$last.outcome;generationId=$last.generationId;cursor=$last.cursor;checkedAtUtc=$last.checkedAtUtc}
            }
        } catch { Write-Warning ('The source observation could not be verified for the operator display. '+$_.Exception.Message) }
        try { $failed=Read-CompanionLatestArchivedCheckFailure $Owner $success.checkedAtUtc }
        catch { $success=$null; Write-Warning ('Archived source checks could not be verified for the operator display. '+$_.Exception.Message) }
        $failurePath=Join-Path $Owner.root 'admin/source-schedule/failure.json'
        if (Test-Path -LiteralPath $failurePath) {
            try {
                Assert-PilotSingleFile $failurePath
                $failure=Read-PilotRuntimeJson $failurePath
                Assert-CompanionFields $failure @('schema','instanceId','requestId','operation','observedAtUtc','error','disableError')
                Assert-PilotUuid $failure.requestId 'N'
                if ($failure.schema -cne 'companion-source-schedule-failed-1' -or $failure.instanceId -cne $Owner.ids.app -or
                    $failure.operation -cnotin @('enable','tick')) { throw 'Invalid source failure.' }
                $time=ConvertFrom-CompanionCheckTime $failure.observedAtUtc
                if (-not $failed -or $time -gt (ConvertFrom-CompanionCheckTime $failed)) { $failed=$failure.observedAtUtc }
            } catch {
                $success=$null
                Write-Warning ('The schedule failure could not be verified for the operator display. '+$_.Exception.Message)
            }
        }
        $status=@{schema='companion-source-check-status-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;lastSuccess=$success;failedAtUtc=$failed}
        $relative='backend/source-check-status.json'
        $path=Join-Path $Owner.root $relative
        $pending=$path+'.pending'
        if (Test-Path -LiteralPath $pending) {
            # A stopped publisher can only leave an incomplete, replaceable projection here.
            Assert-PilotSingleFile $pending
            Assert-PilotTreeAccess $Owner.root ($relative+'.pending') $Owner.plan
            [IO.File]::Delete($pending)
        }
        Write-PilotNewJson $pending $status
        Assert-PilotTreeAccess $Owner.root ($relative+'.pending') $Owner.plan
        if (Test-Path -LiteralPath $path) {
            Assert-PilotSingleFile $path
            Assert-PilotTreeAccess $Owner.root $relative $Owner.plan
            $deadline.Restart()
            while ($true) {
                try { [IO.File]::Replace($pending,$path,[Management.Automation.Language.NullString]::Value); break }
                catch [IO.IOException] { if ($deadline.ElapsedMilliseconds -ge 1500) { throw }; Start-Sleep -Milliseconds 25 }
            }
        } else { [IO.File]::Move($pending,$path) }
    } catch {
        # Failure of this optional read model must not stop source checks, disturb
        # their journals, or convert a successful source read into a failed one.
        Write-Warning ('The operator source-check status could not be published. '+$_.Exception.Message)
    } finally { if ($null -ne $lock) { $lock.Dispose() } }
}

function Write-CompanionSourceCheck($Owner, [string]$Request, [string]$Outcome, [string]$Generation, [string]$Captured, [string]$Cursor) {
    Assert-PilotUuid $Request 'N'
    Assert-CompanionSequence $Cursor $false
    if ($Outcome -cnotin @('published','unchanged') -or $Generation -cnotmatch '\A[a-f0-9]{64}\z' -or
        $Captured -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z\z') { throw 'Invalid source observation.' }
    $target=Join-Path $Owner.root 'admin/source-last-checked.json'
    $pending=$target+'.pending'
    Write-PilotNewJson $pending @{schema='companion-source-observation-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
        requestId=$Request;outcome=$Outcome;generationId=$Generation;cursor=$Cursor;capturedAtUtc=$Captured;checkedAtUtc=[DateTime]::UtcNow.ToString('o')}
    if (Test-Path -LiteralPath $target) {
        Assert-PilotSingleFile $target
        [IO.File]::Replace($pending,$target,[Management.Automation.Language.NullString]::Value)
    } else { [IO.File]::Move($pending,$target) }
}

function Compare-CompanionScheduledCapture($Owner, [string]$Request, $Native, [string]$Active, $Before) {
    $reader=Read-CompanionSourceReader $Owner
    Assert-CompanionReaderDisabled $reader
    $lock=Open-CompanionReaderLock $reader
    try {
        $acquired=Read-CompanionSourceAcquisition $Owner $Request $reader
        $working=Join-Path $reader.captures $acquired.captureId
        $receipt=Join-Path $working 'complete.json'
        $null=Read-PilotText $receipt 16384
        if ((Get-FileHash -LiteralPath $receipt).Hash -cne $acquired.receiptSha256.ToUpperInvariant()) { throw 'Acquired capture receipt changed.' }
        $current=Read-PilotJson $receipt
        $previous=@($Native.sealed.metadata.receipt.files)
        if ($current.schema -cne 'pcmrp-source-capture-2' -or $previous.Count -lt 3 -or
            $current.twoReadPassesMatched -isnot [bool] -or -not $current.twoReadPassesMatched -or
            $current.sourceWriteAccessRequested -isnot [bool] -or $current.sourceWriteAccessRequested) { throw 'Capture lacks required read-only source provenance.' }
        # Older decoders omitted the native REVLEVEL field. Publish one freshly decoded snapshot
        # even on a quiet day, without changing any historical generation.
        $identical=($Active -ceq $Native.prepared.generationId -and $previous.Count -eq $current.files.Count -and
            $Native.sealed.metadata.partMasterProjection -ceq 'partmast-native-revision-v3')
        if ($identical) {
            Assert-PilotUuid $Before.state.lastRequest 'N'
            $served=Join-Path $Owner.root ('generations/'+$Before.state.lastRequest)
            $identical=Test-CompanionGenerationBomSource $served $Native.sealed.metadata
        }
        foreach ($old in $previous) {
            $matching=@($current.files | Where-Object name -ceq $old.name)
            if ($matching.Count -ne 1) { throw 'A previously included PCMRP table or memo is missing.' }
            $new=$matching[0]
            if ($old.bytes -ne $new.bytes -or $old.sha256 -ine $new.sha256) {
                $identical=$false
                if ($old.name.EndsWith('.DBF',[StringComparison]::Ordinal)) {
                    $beforeFields=Read-CompanionDbfFields (Join-Path $Native.source ('source/'+$old.name))
                    $afterFields=Read-CompanionDbfFields (Join-Path $working $new.name)
                    foreach ($field in $beforeFields.Keys) {
                        if ($afterFields[$field] -cne $beforeFields[$field]) { throw 'A previously decoded source field disappeared or changed representation.' }
                    }
                }
            }
        }
        if (-not $identical) { return @{status='changed';capturedAtUtc=$current.capturedAtUtc} }
        # Only this newly-created, byte-identical observation may be discarded.
        # No published generation, prior capture, or native operation is touched.
        $cycle=Join-Path $Owner.root ('admin/source-cycles/'+$Request)
        $acquisition=Join-Path $Owner.root ('admin/source-acquisitions/'+$Request)
        $claim=Join-Path $Owner.root 'admin/source-cycle.pending.json'
        $intent=Join-Path $cycle 'intent.json'
        Assert-PilotSingleFile $claim
        $claimHash=(Get-FileHash -LiteralPath $claim).Hash
        $state=Read-CompanionSourceCycleState $Owner $claimHash
        $started=Read-PilotRuntimeJson $intent
        if ((Get-FileHash -LiteralPath $intent).Hash -cne $claimHash -or $started.requestId -cne $Request -or
            $Before.sha256 -cne $state.sha256 -or $started.previousStateSha256 -cne $state.sha256) { throw 'Duplicate observation claim changed.' }
        foreach ($pair in @(@($cycle,@('intent.json')),@($acquisition,@('intent.json','reader-stopped.json','acquired.json')))) {
            $members=@(Get-ChildItem -LiteralPath $pair[0] -Force)
            if ($members.Count -ne $pair[1].Count -or @($members | Where-Object {$_.PSIsContainer -or $_.Name -cnotin $pair[1]}).Count) {
                throw 'Duplicate observation contains unexpected evidence.'
            }
        }
        $inventory=Read-CompanionWorkingCapture $working $Owner.ids.source $acquired.captureId $acquired.receiptSha256
        Write-CompanionSourceCheck $Owner $Request 'unchanged' $Active $current.capturedAtUtc $state.state.cursor
        foreach ($file in $inventory.files) { [IO.File]::Delete((Join-Path $working $file.name)) }
        [IO.Directory]::Delete($working,$false)
        foreach ($directory in @($acquisition,$cycle)) {
            foreach ($file in (Get-ChildItem -LiteralPath $directory -File -Force)) { [IO.File]::Delete($file.FullName) }
            [IO.Directory]::Delete($directory,$false)
        }
        if ((Get-FileHash -LiteralPath $claim).Hash -cne $claimHash) { throw 'Duplicate observation claim changed before release.' }
        [IO.File]::Delete($claim)
        return @{status='unchanged';requestId=$Request;generationId=$Active;cursor=$state.state.cursor;capturedAtUtc=$current.capturedAtUtc}
    } finally { $lock.Dispose() }
}
