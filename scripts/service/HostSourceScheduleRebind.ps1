# Package or controller-only schedule migration. Import after worker-update and schedule owners.
# All callers hold the existing gateway lifecycle lock. No action on import.
function Assert-CompanionRebindUnchanged($Before, $After, [string[]]$Except) {
    $left=@($Before.PSObject.Properties.Name | Where-Object { $_ -cnotin $Except } | Sort-Object)
    $right=@($After.PSObject.Properties.Name | Where-Object { $_ -cnotin $Except } | Sort-Object)
    if (($left -join '|') -cne ($right -join '|')) { throw 'Worker update ownership fields changed.' }
    foreach ($name in $left) {
        if (($Before.$name | ConvertTo-Json -Depth 8 -Compress) -cne ($After.$name | ConvertTo-Json -Depth 8 -Compress)) {
            throw ('Worker update changed ownership beyond its package pin: '+$name)
        }
    }
}

function Read-CompanionScheduleUpdateChain([hashtable]$Owner, [string]$PreviousSha256, [string[]]$Journals) {
    $ErrorActionPreference='Stop'
    if ($PreviousSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $PreviousSha256 -ceq $Owner.state.packageIdentity -or
        $Journals.Count -lt 1 -or $Journals.Count -gt 16) { throw 'Expected a bounded completed worker-update chain.' }
    $expected=$PreviousSha256;$seen=@{};$first=$null;$lastGateway=$null
    $proof=@(foreach ($journal in $Journals) {
        Assert-PilotStagePermissions $journal
        if(Test-Path -LiteralPath (Join-Path $journal 'restored.json')){
            throw 'A restored package transition cannot rebind the source schedule.'
        }
        $record=Read-PilotJson (Join-Path $journal 'prepared.json')
        $library=$record.schema -ceq 'companion-library-payload-update-1'
        $report=$record.schema -ceq 'companion-report-release-update-1'
        $document=$record.schema -ceq 'companion-document-release-update-1'
        $release=$report -or $document
        $fields=@('schema','root','address','instanceId','previous','next','ownerBefore','ownerAfter','gatewayBefore','gatewayAfter')
        if ($library -or $release) { $fields+=@('preservedSha256') }
        Assert-CompanionFields $record $fields
        if (($record.schema -cne 'companion-worker-update-1' -and -not $library -and -not $release) -or $record.root -cne $Owner.root -or
            $record.address -cne $Owner.state.address -or $record.instanceId -cne $Owner.ids.app -or
            $record.previous -cne $expected -or $record.next -cnotmatch '\A[A-F0-9]{64}\z' -or
            $record.next -ceq $PreviousSha256 -or $seen.ContainsKey($record.next)) { throw 'Worker update chain is reordered, cyclic or unrelated.' }
        $seen[$record.next]=$true
        $done=Read-PilotJson (Join-Path $journal 'complete.json')
        Assert-CompanionFields $done @('schema','instanceId','manifestSha256','observedAtUtc')
        $observed=[DateTimeOffset]::MinValue
        $completionSchema=if ($library) { 'companion-library-payload-update-complete-1' } elseif($report) { 'companion-report-release-update-complete-1' } elseif($document) { 'companion-document-release-update-complete-1' } else { 'companion-worker-update-complete-1' }
        if ($done.schema -cne $completionSchema -or $done.instanceId -cne $Owner.ids.app -or
            $done.manifestSha256 -cne $record.next -or $done.observedAtUtc -isnot [string] -or
            $done.observedAtUtc -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z\z' -or
            -not [DateTimeOffset]::TryParse($done.observedAtUtc,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::None,[ref]$observed)) {
            throw 'Worker update is not completed for this transition.'
        }
        $old=Read-PilotUpdateManifest (Join-Path $journal 'manifest.old') $record.previous
        $new=Read-PilotUpdateManifest (Join-Path $journal 'manifest.new') $record.next
        if ($library) {
            $additions=@(Get-CompanionLibraryPayloadAdditions $old $new)
            foreach ($item in $additions) { Assert-PilotUpdateFile (Join-Path $journal ('additions/'+$item.path)) $item.sha256 }
            Assert-PilotUpdateFile (Join-Path $journal 'preserved.json') $record.preservedSha256
            $preserved=Read-PilotJson (Join-Path $journal 'preserved.json')
            Assert-CompanionFields $preserved @('admin/library/complete.json','backend/library.json','library/active.json','admin/source-cycle-state.json')
            foreach ($name in @('admin/library/complete.json','backend/library.json')) {
                Assert-PilotUpdateFile (Join-Path $Owner.root $name) $preserved.$name
            }
            $rows=@(Get-CompanionLibraryPayloadMetadataRows $record)
        } elseif($release) {
            $delta=if($document){Get-CompanionDocumentReleaseDelta $old $new}else{Get-CompanionReportReleaseDelta $old $new}
            $preservedNames=if($document){@(Get-CompanionDocumentReleasePreservedNames)}else{@(Get-CompanionReportReleasePreservedNames)}
            foreach($item in $delta.additions){Assert-PilotUpdateFile (Join-Path $journal ('additions/'+$item.path)) $item.sha256}
            Assert-PilotUpdateFile (Join-Path $journal 'preserved.json') $record.preservedSha256
            $preserved=Read-PilotJson (Join-Path $journal 'preserved.json')
            Assert-CompanionFields $preserved $preservedNames
            # A rebind may have replaced its schedule metadata before losing
            # acknowledgement. Its own before/after proof classifies those
            # files during explicit resume; package lineage must not prevent it.
            foreach($name in $preservedNames){
                if($name -cin @('admin/source-schedule/task.xml','admin/source-schedule/enrollment.json')){continue}
                Assert-PilotUpdateFile (Join-Path $Owner.root $name) $preserved.$name
            }
            $rows=@(Get-CompanionReportReleaseRows $delta $record)
        } else {
            $changes=@(Get-ServiceUpdateFiles $old $new 'companion')
            $rows=@(Get-CompanionWorkerUpdateRows $changes $record)
        }
        foreach ($row in $rows) {
            $oldRelative=if($release){$row.oldRelative}else{$row.name+'.old'}
            $newRelative=if($release){$row.newRelative}else{$row.name+'.new'}
            Assert-PilotUpdateFile (Join-Path $journal $oldRelative) $row.before
            Assert-PilotUpdateFile (Join-Path $journal $newRelative) $row.after
        }
        $oldOwner=Read-PilotJson (Join-Path $journal 'owner.old')
        $newOwner=Read-PilotJson (Join-Path $journal 'owner.new')
        if ($oldOwner.packageIdentity -cne $record.previous -or $newOwner.packageIdentity -cne $record.next) {
            throw 'Worker update ownership pins differ.'
        }
        Assert-CompanionRebindUnchanged $oldOwner $newOwner @('packageIdentity')
        Assert-CompanionRebindUnchanged $newOwner $Owner.state @('packageIdentity')
        $oldGateway=Read-PilotJson (Join-Path $journal 'gateway.old')
        $newGateway=Read-PilotJson (Join-Path $journal 'gateway.new')
        $oldContext=@{root=$Owner.root;ids=$Owner.ids;state=$oldOwner;plan=$Owner.plan}
        $newContext=@{root=$Owner.root;ids=$Owner.ids;state=$newOwner}
        $null=ConvertTo-CompanionGatewayEnrollment $oldContext $oldGateway
        $null=ConvertTo-CompanionGatewayEnrollment $newContext $newGateway
        if ($oldGateway.phase -cne 'disabled' -or $newGateway.phase -cne 'disabled') { throw 'Worker update did not retain disabled gateway ownership.' }
        Assert-CompanionRebindUnchanged $oldGateway $newGateway @('packageIdentity')
        if ($null -ne $lastGateway) {
            Assert-CompanionRebindUnchanged $lastGateway $oldGateway @('packageIdentity','phase','cleanup','preparations','observedAtUtc')
        }
        $lastGateway=$newGateway
        if ($null -eq $first) { $first=$oldContext }
        $expected=$record.next
        @{path=$journal;preparedSha256=(Get-FileHash -LiteralPath (Join-Path $journal 'prepared.json')).Hash;
            completeSha256=(Get-FileHash -LiteralPath (Join-Path $journal 'complete.json')).Hash}
    })
    if ($expected -cne $Owner.state.packageIdentity) { throw 'Worker update chain does not end at the installed package.' }
    $gateway=Read-PilotJson (Join-Path $Owner.root 'admin/gateway/ownership.json')
    $null=ConvertTo-CompanionGatewayEnrollment $Owner $gateway
    Assert-CompanionRebindUnchanged $lastGateway $gateway @('packageIdentity','phase','cleanup','preparations','observedAtUtc')
    return @{previousOwner=$first;journals=$proof}
}

function Read-CompanionScheduleRebindChain([hashtable]$Owner, [string]$PreviousSha256, [string[]]$Journals) {
    # A controller-only replacement uses the verified current owner, never a
    # fabricated package transition. Ordinary package lineage stays unchanged.
    if ($PreviousSha256 -ceq $Owner.state.packageIdentity) {
        if ($Journals.Count) { throw 'Controller-only rebind cannot claim package updates.' }
        return @{previousOwner=$Owner;journals=@()}
    }
    return Read-CompanionScheduleUpdateChain $Owner $PreviousSha256 $Journals
}

function Assert-CompanionScheduleRebindsComplete([hashtable]$Owner, [string]$Resuming='', [switch]$ReserveSlot) {
    $directory=Join-Path $Owner.root 'admin/source-schedule/rebinds'
    if (-not (Test-Path -LiteralPath $directory)) { return }
    Assert-PilotStagePermissions $directory
    $journals=@(Get-ChildItem -LiteralPath $directory -Force)
    if ($journals.Count -gt 64) { throw 'Schedule rebind history exceeds its bound.' }
    if ($ReserveSlot -and $journals.Count -ge 64) { throw 'Schedule rebind history has no free slot.' }
    foreach ($journal in $journals) {
        Assert-PilotUuid $journal.Name 'N'
        if (-not $journal.PSIsContainer) { throw 'Unexpected schedule rebind history member.' }
        if ($journal.Name -ceq $Resuming) { continue }
        $done=Read-PilotJson (Join-Path $journal.FullName 'complete.json')
        Assert-CompanionFields $done @('schema','instanceId','sourceInstanceId','rebindId','preparedSha256')
        if ($done.schema -cne 'companion-source-schedule-rebound-1' -or $done.instanceId -cne $Owner.ids.app -or
            $done.sourceInstanceId -cne $Owner.ids.source -or $done.rebindId -cne $journal.Name) {
            throw 'Source schedule has an incomplete or unrelated rebind.'
        }
        Assert-PilotUpdateFile (Join-Path $journal.FullName 'prepared.json') $done.preparedSha256
    }
}

function Assert-CompanionScheduleRebindReady([hashtable]$Owner) {
    $null=Read-CompanionSourceCycleState $Owner
    Assert-CompanionReaderDisabled (Read-CompanionSourceReader $Owner)
    if (Test-Path -LiteralPath (Join-Path $Owner.root 'admin/source-schedule/failure.json')) {
        throw 'Source schedule retains a failure; rebind cannot clear it.'
    }
    $gateway=Read-CompanionGatewayEnrollment $Owner
    if ($gateway.phase -cne 'ready' -or -not (Read-CompanionGatewayStatus $Owner $gateway).readyVerified) {
        throw 'Schedule rebind requires verified backend readiness.'
    }
}

function Assert-CompanionScheduleRunner([string]$Runner, [string]$Sha256) {
    Assert-PilotUpdateFile $Runner $Sha256
    Assert-PilotTreeAccess ([IO.Path]::GetDirectoryName($Runner)) '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    $null=Get-CompanionSourceScheduleArguments $Runner
}

function New-CompanionScheduleRebind([hashtable]$Owner, [string]$PreviousSha256, [string[]]$UpdateJournals,
    [string]$Runner, [string]$RunnerSha256, [string]$RebindId) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $RebindId 'N'
    Assert-CompanionScheduleRebindsComplete $Owner -ReserveSlot
    Assert-CompanionScheduleRebindReady $Owner
    $chain=Read-CompanionScheduleRebindChain $Owner $PreviousSha256 $UpdateJournals
    $old=Read-CompanionSourceSchedule $chain.previousOwner
    if ($old.task.Enabled -or (Get-CompanionSourceScheduleRunningCount $old.task) -ne 0) { throw 'Schedule rebind requires an inert controller.' }
    Assert-CompanionScheduleRunner $Runner $RunnerSha256
    if ($Runner -ieq $old.record.runner) { throw 'Schedule rebind requires a separately retained new runner.' }
    if ($PreviousSha256 -ceq $Owner.state.packageIdentity -and $RunnerSha256 -ceq $old.record.runnerSha256) {
        throw 'Controller-only rebind requires different runner bytes.'
    }
    $history=Join-Path $old.directory 'rebinds'
    $journal=Join-Path $history $RebindId
    if (Test-Path -LiteralPath $journal) { throw 'Retained schedule rebind exists; inspect or explicitly resume it.' }
    if (-not (Test-Path -LiteralPath $history)) { New-PilotDirectory $history (New-PilotDescriptor $true) }
    New-PilotDirectory $journal (New-PilotDescriptor $true)
    $record=@{schema='companion-source-schedule-rebind-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
        rebindId=$RebindId;root=$Owner.root;address=$Owner.state.address;previous=$PreviousSha256;next=$Owner.state.packageIdentity;
        updates=$chain.journals;sourceStateSha256=(Get-FileHash -LiteralPath (Join-Path $Owner.root 'admin/source-cycle-state.json')).Hash}
    foreach ($entry in @(@('enrollment','enrollment.json'),@('definition','task.xml'))) {
        $path=Join-Path $old.directory $entry[1];$record[$entry[0]+'Before']=(Get-FileHash -LiteralPath $path).Hash
        Copy-PilotUpdateFile $path (Join-Path $journal ($entry[0]+'.old')) $record[$entry[0]+'Before']
    }
    Copy-PilotUpdateFile $old.record.runner (Join-Path $journal 'runner.old') $old.record.runnerSha256
    Copy-PilotUpdateFile $Runner (Join-Path $journal 'runner.new') $RunnerSha256
    $next=Read-PilotJson (Join-Path $journal 'enrollment.old')
    $next.manifestSha256=$Owner.state.packageIdentity;$next.runner=$Runner;$next.runnerSha256=$RunnerSha256
    $next.schema='companion-source-schedule-2'
    # Preserve the original start, principal and controls while migrating the rehearsal interval.
    $definition=(Get-CompanionSourceScheduler).NewTask(0)
    $definition.XmlText=[IO.File]::ReadAllText((Join-Path $journal 'definition.old'))
    $definition.Triggers.Item(1).Repetition.Interval=Get-CompanionSourceScheduleInterval $next
    $action=$definition.Actions.Item(1)
    $action.WorkingDirectory=[IO.Path]::GetDirectoryName($Runner)
    $action.Arguments=Get-CompanionSourceScheduleArguments $Runner
    [IO.File]::WriteAllText((Join-Path $journal 'definition.new'),$definition.XmlText,[Text.Encoding]::Unicode)
    $record.definitionAfter=(Get-FileHash -LiteralPath (Join-Path $journal 'definition.new')).Hash
    $next.definitionSha256=$record.definitionAfter
    Write-PilotNewJson (Join-Path $journal 'enrollment.new') $next
    $record.enrollmentAfter=(Get-FileHash -LiteralPath (Join-Path $journal 'enrollment.new')).Hash
    Write-PilotNewJson (Join-Path $journal 'prepared.json') $record
    return Complete-CompanionScheduleRebind $Owner $RebindId $Runner $RunnerSha256
}

function Read-CompanionScheduleRebind([hashtable]$Owner, [string]$RebindId, [string]$Runner, [string]$RunnerSha256) {
    Assert-PilotUuid $RebindId 'N'
    $journal=Join-Path $Owner.root ('admin/source-schedule/rebinds/'+$RebindId)
    Assert-PilotStagePermissions $journal
    if (Test-Path -LiteralPath (Join-Path $journal 'complete.json')) { throw 'Completed schedule rebind cannot be resumed.' }
    $record=Read-PilotJson (Join-Path $journal 'prepared.json')
    Assert-CompanionFields $record @('schema','instanceId','sourceInstanceId','rebindId','root','address','previous','next','updates',
        'sourceStateSha256','enrollmentBefore','enrollmentAfter','definitionBefore','definitionAfter')
    if ($record.schema -cne 'companion-source-schedule-rebind-1' -or $record.instanceId -cne $Owner.ids.app -or
        $record.sourceInstanceId -cne $Owner.ids.source -or $record.rebindId -cne $RebindId -or $record.root -cne $Owner.root -or
        $record.address -cne $Owner.state.address -or $record.next -cne $Owner.state.packageIdentity) { throw 'Schedule rebind identity differs.' }
    $paths=@(foreach ($update in $record.updates) {
        Assert-CompanionFields $update @('path','preparedSha256','completeSha256')
        Assert-PilotUpdateFile (Join-Path $update.path 'prepared.json') $update.preparedSha256
        Assert-PilotUpdateFile (Join-Path $update.path 'complete.json') $update.completeSha256
        $update.path
    })
    $null=Read-CompanionScheduleRebindChain $Owner $record.previous $paths
    foreach ($name in @('enrollment','definition')) {
        Assert-PilotUpdateFile (Join-Path $journal ($name+'.old')) $record.($name+'Before')
        Assert-PilotUpdateFile (Join-Path $journal ($name+'.new')) $record.($name+'After')
    }
    $before=Read-PilotJson (Join-Path $journal 'enrollment.old');$after=Read-PilotJson (Join-Path $journal 'enrollment.new')
    foreach ($item in @($before,$after)) {
        Assert-CompanionFields $item @('schema','instanceId','sourceInstanceId','manifestSha256','address','runner','runnerSha256','startBoundary','definitionSha256')
        if ($item.schema -cnotin @('companion-source-schedule-1','companion-source-schedule-2') -or $item.instanceId -cne $Owner.ids.app -or
            $item.sourceInstanceId -cne $Owner.ids.source -or $item.address -cne $Owner.state.address) { throw 'Retained schedule enrollment differs.' }
        Assert-CompanionScheduleRunner $item.runner $item.runnerSha256
    }
    if ($before.schema -ceq 'companion-source-schedule-2' -and $after.schema -cne $before.schema) { throw 'Schedule rebind cannot restore a one-minute interval.' }
    Assert-CompanionRebindUnchanged $before $after @('schema','manifestSha256','runner','runnerSha256','definitionSha256')
    if ($before.manifestSha256 -cne $record.previous -or $after.manifestSha256 -cne $record.next -or
        $before.definitionSha256 -cne $record.definitionBefore -or $after.definitionSha256 -cne $record.definitionAfter -or
        $after.runner -cne $Runner -or $after.runnerSha256 -cne $RunnerSha256) { throw 'Retained schedule rebind pins differ.' }
    Assert-PilotUpdateFile (Join-Path $journal 'runner.old') $before.runnerSha256
    Assert-PilotUpdateFile (Join-Path $journal 'runner.new') $after.runnerSha256
    if ($record.previous -ceq $record.next -and $before.runnerSha256 -ceq $after.runnerSha256) {
        throw 'Controller-only rebind has unchanged runner bytes.'
    }
    return @{directory=$journal;record=$record;before=$before;after=$after}
}

function Complete-CompanionScheduleRebind([hashtable]$Owner, [string]$RebindId, [string]$Runner, [string]$RunnerSha256) {
    $ErrorActionPreference='Stop'
    Assert-CompanionScheduleRebindsComplete $Owner $RebindId
    Assert-CompanionScheduleRebindReady $Owner
    $saved=Read-CompanionScheduleRebind $Owner $RebindId $Runner $RunnerSha256
    $record=$saved.record;$journal=$saved.directory
    $directory=Join-Path $Owner.root 'admin/source-schedule'
    Assert-PilotTreeAccess $directory '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    Assert-PilotUpdateFile (Join-Path $Owner.root 'admin/source-cycle-state.json') $record.sourceStateSha256
    # Classify every current state before any mutation. A failed prior setter or
    # atomic replacement may have taken effect; never guess or overwrite drift.
    $rows=@(@{name='definition';file='task.xml'},@{name='enrollment';file='enrollment.json'})
    foreach ($row in $rows) {
        $path=Join-Path $directory $row.file;Assert-PilotSingleFile $path
        if ((Get-FileHash -LiteralPath $path).Hash -cnotin @($record.($row.name+'Before'),$record.($row.name+'After'))) {
            throw 'Unknown schedule metadata; no rebind write attempted.'
        }
    }
    $scheduler=Get-CompanionSourceScheduler;$folder=$scheduler.GetFolder('\')
    $name=Get-CompanionSourceScheduleName $Owner.ids.app;$task=$folder.GetTask($name)
    if ($task.Enabled -or (Get-CompanionSourceScheduleRunningCount $task) -ne 0) { throw 'Schedule rebind requires an inert controller.' }
    $oldXml=[IO.File]::ReadAllText((Join-Path $journal 'definition.old'))
    $newXml=[IO.File]::ReadAllText((Join-Path $journal 'definition.new'))
    $expected=$scheduler.NewTask(0);$expected.XmlText=$oldXml
    $expected.Triggers.Item(1).Repetition.Interval=Get-CompanionSourceScheduleInterval $saved.after
    $expected.Actions.Item(1).WorkingDirectory=[IO.Path]::GetDirectoryName($Runner)
    $expected.Actions.Item(1).Arguments=Get-CompanionSourceScheduleArguments $Runner
    $start=$saved.before.startBoundary
    $oldComparison=ConvertTo-CompanionScheduleComparisonXml $oldXml $start
    $newComparison=ConvertTo-CompanionScheduleComparisonXml $newXml $start
    if ((ConvertTo-CompanionScheduleComparisonXml $expected.XmlText $start) -cne $newComparison) { throw 'Prepared schedule definition changes more than its runner or enrolled interval.' }
    $actual=ConvertTo-CompanionScheduleComparisonXml $task.Definition.XmlText $start
    if ($actual -ceq $oldComparison) {
        $null=Assert-CompanionSourceScheduleTask $task $saved.before
        $sddl='O:BAG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)'
        $null=$folder.RegisterTaskDefinition($name,$expected,20,'SYSTEM',$null,5,$sddl) # UPDATE, never CREATE.
    } elseif ($actual -ceq $newComparison) {
        $null=Assert-CompanionSourceScheduleTask $task $saved.after
    } else { throw 'Unknown Windows schedule definition; no rebind write attempted.' }
    $afterTask=$folder.GetTask($name)
    if ($afterTask.Enabled -or (Get-CompanionSourceScheduleRunningCount $afterTask) -ne 0 -or
        (ConvertTo-CompanionScheduleComparisonXml (Assert-CompanionSourceScheduleTask $afterTask $saved.after) $start) -cne $newComparison) { throw 'Rebound schedule readback differs.' }
    foreach ($row in $rows) {
        $path=Join-Path $directory $row.file;$afterHash=$record.($row.name+'After')
        if ((Get-FileHash -LiteralPath $path).Hash -ceq $afterHash) { continue }
        $replacement=Join-Path $journal ([guid]::NewGuid().ToString('N')+'.replace')
        Copy-PilotUpdateFile (Join-Path $journal ($row.name+'.new')) $replacement $afterHash
        Replace-PilotUpdateFile $replacement $path $record.($row.name+'Before') $afterHash
    }
    $verified=Read-CompanionSourceSchedule $Owner
    if ($verified.task.Enabled -or (Get-CompanionSourceScheduleRunningCount $verified.task) -ne 0) { throw 'Rebound schedule is not inert.' }
    Assert-CompanionScheduleRebindReady $Owner
    Assert-PilotUpdateFile (Join-Path $Owner.root 'admin/source-cycle-state.json') $record.sourceStateSha256
    $completion=Join-Path $journal ([guid]::NewGuid().ToString('N')+'.pending.json')
    Write-PilotNewJson $completion @{schema='companion-source-schedule-rebound-1';instanceId=$Owner.ids.app;
        sourceInstanceId=$Owner.ids.source;rebindId=$RebindId;preparedSha256=(Get-FileHash -LiteralPath (Join-Path $journal 'prepared.json')).Hash}
    [IO.File]::Move($completion,(Join-Path $journal 'complete.json'))
    Assert-CompanionScheduleRebindsComplete $Owner
    return @{rebound=$true;enabled=$false;rebindId=$RebindId;manifestSha256=$Owner.state.packageIdentity;passwordRequired=$false}
}
