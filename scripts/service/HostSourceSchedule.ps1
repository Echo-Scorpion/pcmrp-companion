# Import after schedule-task and source-cycle owners. Lifecycle mutations are
# admitted by the protected entry under the existing gateway operation lock.
function Read-CompanionSourceScheduleTaskOwner([hashtable]$Owner) {
    $ErrorActionPreference='Stop'
    $directory=Join-Path $Owner.root 'admin/source-schedule'
    Assert-PilotTreeAccess $directory '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    $record=Read-PilotRuntimeJson (Join-Path $directory 'enrollment.json')
    Assert-CompanionFields $record @('schema','instanceId','sourceInstanceId','manifestSha256','address','runner','runnerSha256','startBoundary','definitionSha256')
    if ($record.schema -cnotin @('companion-source-schedule-1','companion-source-schedule-2') -or $record.instanceId -cne $Owner.ids.app -or
        $record.sourceInstanceId -cne $Owner.ids.source -or $record.address -cne $Owner.state.address -or
        $record.manifestSha256 -cne $Owner.state.packageIdentity) { throw 'Source schedule enrollment differs.' }
    $definitionPath=Join-Path $directory 'task.xml'
    Assert-PilotUpdateFile $definitionPath $record.definitionSha256
    $scheduler=Get-CompanionSourceScheduler
    $task=$scheduler.GetFolder('\').GetTask((Get-CompanionSourceScheduleName $Owner.ids.app))
    $xml=Assert-CompanionSourceScheduleTask $task $record
    $current=ConvertTo-CompanionScheduleComparisonXml $xml $record.startBoundary
    $retained=ConvertTo-CompanionScheduleComparisonXml ([IO.File]::ReadAllText($definitionPath)) $record.startBoundary
    if ($current -cne $retained) { throw 'Source schedule Windows definition changed.' }
    return @{record=$record;task=$task;directory=$directory}
}

function Read-CompanionSourceSchedule([hashtable]$Owner) {
    $schedule=Read-CompanionSourceScheduleTaskOwner $Owner
    Assert-PilotUpdateFile $schedule.record.runner $schedule.record.runnerSha256
    Assert-PilotDescriptor (Get-Acl -LiteralPath $schedule.record.runner) $false @{} $true $true
    return $schedule
}

function Suspend-CompanionSourceScheduleFailure([hashtable]$Owner, [string]$Request, [string]$Operation, [string]$Failure) {
    $ErrorActionPreference='Stop'
    $disableError=$null
    try {
        # A changed runner can still leave the exact registered task verifiable.
        # Never disable a task whose identity/definition/permissions changed.
        $schedule=Read-CompanionSourceScheduleTaskOwner $Owner
        $schedule.task.Enabled=$false
        if ((Read-CompanionSourceScheduleTaskOwner $Owner).task.Enabled) { throw 'Source schedule remains enabled.' }
    } catch { $disableError=$_.Exception.Message }
    $directory=Join-Path $Owner.root 'admin/source-schedule'
    Assert-PilotTreeAccess $directory '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    $failurePath=Join-Path $directory 'failure.json'
    # A failure marker prevents repaired controls from resuming captures. If
    # task ownership cannot verify, future ticks may only repeat admission.
    if (-not (Test-Path -LiteralPath $failurePath)) {
        Write-PilotNewJson $failurePath @{schema='companion-source-schedule-failed-1';instanceId=$Owner.ids.app;
            requestId=$Request;operation=$Operation;observedAtUtc=[DateTime]::UtcNow.ToString('o');error=$Failure;disableError=$disableError}
    }
    Sync-CompanionSourceCheckStatus $Owner
}

function Install-CompanionSourceSchedule([hashtable]$Owner, [string]$Runner, [string]$RunnerSha256) {
    $ErrorActionPreference='Stop'
    $null=Read-CompanionSourceCycleState $Owner
    Assert-CompanionReaderDisabled (Read-CompanionSourceReader $Owner)
    Assert-PilotUpdateFile $Runner $RunnerSha256
    Assert-PilotTreeAccess ([IO.Path]::GetDirectoryName($Runner)) '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    $null=Get-CompanionSourceScheduleArguments $Runner
    $directory=Join-Path $Owner.root 'admin/source-schedule'
    if (Test-Path -LiteralPath $directory) { throw 'Source schedule has retained enrollment; no replacement or adoption attempted.' }
    $scheduler=Get-CompanionSourceScheduler;$folder=$scheduler.GetFolder('\')
    $name=Get-CompanionSourceScheduleName $Owner.ids.app
    if (@($folder.GetTasks(1) | Where-Object Name -eq $name).Count) { throw 'Source schedule task already exists; no adoption attempted.' }
    New-PilotDirectory $directory (New-PilotDescriptor $true)
    $record=@{schema='companion-source-schedule-2';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
        manifestSha256=$Owner.state.packageIdentity;address=$Owner.state.address;runner=$Runner;runnerSha256=$RunnerSha256;
        startBoundary=[DateTime]::UtcNow.AddMinutes(1).ToString('yyyy-MM-ddTHH:mm:ssZ')}
    Write-PilotNewJson (Join-Path $directory 'intent.json') $record
    $definition=New-CompanionSourceScheduleDefinition $scheduler $record
    $sddl='O:BAG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)'
    $task=$folder.RegisterTaskDefinition($name,$definition,18,'SYSTEM',$null,5,$sddl)
    $task.SetSecurityDescriptor($sddl,16)
    # It was created disabled, so incomplete enrollment cannot begin a capture.
    $xml=Assert-CompanionSourceScheduleTask $task $record
    if ($task.Enabled -or (Get-CompanionSourceScheduleRunningCount $task) -ne 0) { throw 'New source schedule is not inert.' }
    $definitionPath=Join-Path $directory 'task.xml'
    [IO.File]::WriteAllText($definitionPath,$xml,[Text.Encoding]::Unicode)
    $record.definitionSha256=(Get-FileHash -LiteralPath $definitionPath).Hash
    Write-PilotNewJson (Join-Path $directory 'enrollment.json') $record
    $null=Read-CompanionSourceSchedule $Owner
    return @{installed=$true;enabled=$false;task=$name;intervalSeconds=1800;passwordRequired=$false}
}

function Invoke-CompanionSourceScheduleCommand([string]$Mode, [string]$ExpectedAddress, [string]$ManifestSha256,
    [string]$Runner='', [string]$RunnerSha256='', [string]$PreviousManifestSha256='', [string[]]$UpdateJournals=@(), [string]$RebindId='') {
    $ErrorActionPreference='Stop'
    if ($Mode -notin @('Install','Enable','Disable','Status','Tick','Rebind','ResumeRebind','RecoverBootAndRebind')) { throw 'Unknown source schedule operation.' }
    $identity=Read-CompanionInstalledIdentity $ExpectedAddress $ManifestSha256
    if ($Mode -eq 'Tick') {
        # The maintained source command takes its own lifecycle lock.
        return Invoke-CompanionSourceScheduleTick $identity
    }
    if ($Mode -eq 'Disable') {
        # Withdraw future triggers even while a current cycle holds the lock.
        return Disable-CompanionSourceSchedule $identity
    }
    if ($Mode -eq 'Status') {
        Assert-CompanionScheduleRebindsComplete $identity
        $schedule=Read-CompanionSourceSchedule $identity
        $last=Read-CompanionSourceObservation $identity
        return @{enabled=$schedule.task.Enabled;running=(Get-CompanionSourceScheduleRunningCount $schedule.task);lastTaskResult=$schedule.task.LastTaskResult;
            interval=$schedule.task.Definition.Triggers.Item(1).Repetition.Interval;lastObservation=$last;
            capacity=(Get-CompanionSourceCapacity $identity.root);
            failureRetained=(Test-Path -LiteralPath (Join-Path $schedule.directory 'failure.json'))}
    }
    $path=Join-Path $identity.root 'admin/gateway/operation.lock'
    Assert-PilotSingleFile $path
    Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
    $lock=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    try {
        $owner=Read-CompanionInstalledOwner $ExpectedAddress $ManifestSha256
        if ($owner.root -cne $identity.root) { throw 'Companion installation changed during admission.' }
        if ($Mode -eq 'Install') { return Install-CompanionSourceSchedule $owner $Runner $RunnerSha256 }
        if ($Mode -eq 'RecoverBootAndRebind') {
            Archive-CompanionScheduleBootFailure $owner
            return New-CompanionScheduleRebind $owner $PreviousManifestSha256 $UpdateJournals $Runner $RunnerSha256 $RebindId
        }
        if ($Mode -eq 'Rebind') { return New-CompanionScheduleRebind $owner $PreviousManifestSha256 $UpdateJournals $Runner $RunnerSha256 $RebindId }
        if ($Mode -eq 'ResumeRebind') { return Complete-CompanionScheduleRebind $owner $RebindId $Runner $RunnerSha256 }
        return Enable-CompanionSourceSchedule $owner
    } finally { $lock.Dispose() }
}

function Archive-CompanionScheduleBootFailure($Owner) {
    $schedule=Read-CompanionSourceSchedule $Owner
    if ($schedule.task.Enabled -or (Get-CompanionSourceScheduleRunningCount $schedule.task) -ne 0) { throw 'Recovery requires a disabled, idle schedule.' }
    $path=Join-Path $schedule.directory 'failure.json'
    Assert-PilotSingleFile $path
    $failure=Read-PilotRuntimeJson $path
    Assert-CompanionFields $failure @('schema','instanceId','requestId','operation','observedAtUtc','error','disableError')
    Assert-PilotUuid $failure.requestId 'N'
    $id=$failure.requestId
    $expected='Companion source request '+$id+' failed or is uncertain; inspect retained evidence. Refresh request differs from this application boot.'
    if ($failure.schema -cne 'companion-source-schedule-failed-1' -or $failure.instanceId -cne $Owner.ids.app -or
        $failure.operation -cne 'tick' -or $failure.error -cne $expected -or $null -ne $failure.disableError) { throw 'This failure does not identify a pre-acquisition boot mismatch.' }
    foreach ($relative in @('admin/source-cycle.pending.json','admin/source-cycle-state.json.pending',('admin/source-cycles/'+$id),
        ('admin/source-acquisitions/'+$id),('admin/operations/'+$id),('admin/source-refresh/'+$id),'runtime/source-refresh.json.next')) {
        if (Test-Path -LiteralPath (Join-Path $Owner.root $relative)) { throw 'The failed request has actual or uncertain work.' }
    }
    Assert-CompanionRefreshAvailable $Owner.root
    Assert-CompanionReaderDisabled (Read-CompanionSourceReader $Owner)
    $ready=Read-CompanionReady $Owner.root 'app' $Owner.ids $Owner.backendCertificate
    $prior=Read-CompanionAcknowledgedPriorBoot $Owner $ready $id
    if ($null -eq $prior) { throw 'No verified prior-boot publication explains this failure.' }
    $archived=Join-Path $schedule.directory ('boot-mismatch-'+$id+'.json')
    $digest=(Get-FileHash -LiteralPath $path).Hash
    [IO.File]::Move($path,$archived)
    Assert-PilotSingleFile $archived
    if ((Get-FileHash -LiteralPath $archived).Hash -cne $digest) { throw 'Archived schedule diagnostic changed.' }
}

function Enable-CompanionSourceSchedule([hashtable]$Owner) {
    Assert-CompanionScheduleRebindsComplete $Owner
    $schedule=Read-CompanionSourceSchedule $Owner
    if ($schedule.record.schema -ceq 'companion-source-schedule-1') { throw 'Rebind the one-minute rehearsal schedule before enabling automatic refresh.' }
    if (Test-Path -LiteralPath (Join-Path $schedule.directory 'failure.json')) { throw 'Source schedule retains a failure; inspect before resuming.' }
    if ($schedule.task.Enabled -or (Get-CompanionSourceScheduleRunningCount $schedule.task) -ne 0) { throw 'Source schedule is already enabled or running.' }
    $null=Read-CompanionSourceCycleState $Owner
    Assert-CompanionReaderDisabled (Read-CompanionSourceReader $Owner)
    $gateway=Read-CompanionGatewayEnrollment $Owner
    if ($gateway.phase -cne 'ready' -or -not (Read-CompanionGatewayStatus $Owner $gateway).readyVerified) {
        throw 'Source schedule activation requires verified backend readiness.'
    }
    try {
        $schedule.task.Enabled=$true
        $after=Read-CompanionSourceSchedule $Owner
        if (-not $after.task.Enabled) { throw 'Source schedule did not enable.' }
    } catch {
        $failure=$_.Exception.Message
        Suspend-CompanionSourceScheduleFailure $Owner ([guid]::NewGuid().ToString('N')) 'enable' $failure
        throw ('Source schedule activation failed; inspect retained evidence. '+$failure)
    }
    Sync-CompanionSourceCheckStatus $Owner
    return @{enabled=$true;task=(Get-CompanionSourceScheduleName $Owner.ids.app)}
}

function Disable-CompanionSourceSchedule([hashtable]$Owner) {
    $schedule=Read-CompanionSourceSchedule $Owner
    # Withdraw only future triggers. Do not interrupt a capture/publication.
    $schedule.task.Enabled=$false
    $after=Read-CompanionSourceSchedule $Owner
    if ($after.task.Enabled) { throw 'Source schedule did not disable.' }
    return @{enabled=$false;running=(Get-CompanionSourceScheduleRunningCount $after.task);task=(Get-CompanionSourceScheduleName $Owner.ids.app)}
}

function Invoke-CompanionSourceScheduleTick([hashtable]$Owner) {
    $ErrorActionPreference='Stop'
    $request=[guid]::NewGuid().ToString('N')
    try {
        $schedule=Read-CompanionSourceSchedule $Owner
        if (-not $schedule.task.Enabled) { return @{status='skipped';reason='schedule-disabled'} }
        Assert-CompanionScheduleRebindsComplete $Owner
        if (Test-Path -LiteralPath (Join-Path $schedule.directory 'failure.json')) {
            throw 'Source schedule retains unresolved failure; no capture was attempted.'
        }
        $result=Invoke-CompanionSourceCommand 'Refresh' $Owner.state.address $Owner.state.packageIdentity $request -Scheduled
        Sync-CompanionSourceCheckStatus $Owner
        return $result
    } catch {
        $failure=$_.Exception.Message
        Suspend-CompanionSourceScheduleFailure $Owner $request 'tick' $failure
        throw ('Scheduled source request '+$request+' failed; retained evidence must be inspected. '+$failure)
    }
}
