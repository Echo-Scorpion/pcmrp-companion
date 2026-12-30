# Use the real Windows task-definition parser, but never register a real task.
# Scheduler registration/control and service admission use a synthetic boundary.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach ($name in @('HostRuntime','HostInstallation','HostAcquisition','HostGateway','HostGatewayLifecycle','HostSourceCycle',
    'HostSourceScheduleTask','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind','HostSourceObservation','HostSourceSchedule')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }
$script:scheduleReplace=(Get-Command Replace-PilotUpdateFile).ScriptBlock

function Initialize-ScheduleRebindFixture($Owner, $Runner, $RunnerSha) {
    $null=Install-CompanionSourceSchedule $Owner $Runner $RunnerSha
    $script:rebindPrevious=@{root=$Owner.root;ids=$Owner.ids;state=@{packageIdentity=$Owner.state.packageIdentity;address=$Owner.state.address}}
    $Owner.state.packageIdentity='B'*64
    [IO.File]::WriteAllText((Join-Path $Owner.root 'admin/source-cycle-state.json'),'synthetic stable checkpoint')
    $script:rebindUpdate=Join-Path $Owner.root 'completed-worker-update'
    $null=New-Item -ItemType Directory -Path $script:rebindUpdate
    foreach($name in @('prepared.json','complete.json')) { [IO.File]::WriteAllText((Join-Path $script:rebindUpdate $name),'{}') }
    $script:rebindProof=@{path=$script:rebindUpdate;preparedSha256=(Get-FileHash -LiteralPath (Join-Path $script:rebindUpdate 'prepared.json')).Hash;
        completeSha256=(Get-FileHash -LiteralPath (Join-Path $script:rebindUpdate 'complete.json')).Hash}
    Mock Read-CompanionScheduleUpdateChain { @{previousOwner=$script:rebindPrevious;journals=@($script:rebindProof)} }
    $newRunner=Join-Path $Owner.root 'new-controller.ps1';[IO.File]::WriteAllText($newRunner,'# new synthetic controller, not executed')
    return @{runner=$newRunner;sha=(Get-FileHash -LiteralPath $newRunner).Hash;id=[guid]::NewGuid().ToString('N')}
}

$script:actualReportScheduleChain=${function:Read-CompanionScheduleUpdateChain}
function Initialize-ReportScheduleRebindFixture($Owner,$Runner,$RunnerSha,[switch]$ExistingDocument,[switch]$GatewayOnly,[switch]$IncludeGateway) {
    # Retained canonical-shaped inert rows; full payload admission/copying is
    # exercised separately by ReportReleaseInstallation.Tests.ps1. Here the
    # actual Report lineage reader is composed with actual rebind recovery.
    $journal=Join-Path $Owner.root $(if($ExistingDocument){'document-release'}else{'report-release'})
    $Owner.state=($Owner.state | ConvertTo-Json | ConvertFrom-Json)
    New-Item -ItemType Directory -Path $journal | Out-Null
    $old=@{schema='companion-payload-1';stage='inputs-only';python='3.13.16';postgresql='17.11';runtimeLockSha256=('A'*64);buildLockSha256=('B'*64);files=@()}
    $new=($old | ConvertTo-Json -Depth 8 | ConvertFrom-Json)
    if(-not $ExistingDocument){$new.runtimeLockSha256='C'*64}
    if(($GatewayOnly -or $IncludeGateway) -and -not $ExistingDocument){throw 'Gateway variants require existing Document activation'}
    $runtime=@('document-host/Pcmrp.DocumentWorkerHost.exe','document-worker/DocumentWorker.exe',
        'document-worker/_internal/base_library.zip','enrollment/CompanionEnrollment.exe','enrollment/_internal/base_library.zip',
        'view-worker/InventoryViewWorker.exe','view-worker/_internal/base_library.zip','worker/InventoryServiceWorker.exe','worker/_internal/base_library.zip')
    $replacements=if($ExistingDocument){$runtime}else{@('worker/InventoryServiceWorker.exe','view-worker/InventoryViewWorker.exe','enrollment/CompanionEnrollment.exe',
        'setup-host/Pcmrp.CompanionSetup.exe','site/bin/Pcmrp.BridgeProof.dll')}
    if($GatewayOnly){$replacements=@('site/bin/Pcmrp.BridgeProof.dll')}
    elseif($IncludeGateway){$replacements+=@('site/bin/Pcmrp.BridgeProof.dll')}
    foreach($path in $replacements){
        foreach($side in @('before','after')){
            $file=Join-Path $journal ($side+'/'+$path);New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($file)) -Force | Out-Null
            [IO.File]::WriteAllText($file,($side+' inert '+$path))
            $row=@{path=$path;bytes=(Get-Item -LiteralPath $file).Length;sha256=(Get-FileHash -LiteralPath $file).Hash}
            if($side -ceq 'before'){$old.files+=$row}else{$new.files+=([pscustomobject]$row)}
        }
    }
    if($ExistingDocument){
        $unchanged=@('document-host/Pcmrp.DocumentWorkerHost.exe.config','worker/_internal/book_builder/service/migrations/005_report_preparations.sql')+
            @($runtime+@('site/bin/Pcmrp.BridgeProof.dll') | Where-Object {$_ -cnotin $replacements})
        foreach($path in $unchanged){
            $row=@{path=$path;bytes=8;sha256=('F'*64)}
            $old.files+=$row;$new.files+=([pscustomobject]$row)
        }
    }
    $additions=if($ExistingDocument){@()}else{@('document-host/Pcmrp.DocumentWorkerHost.exe','document-host/Pcmrp.DocumentWorkerHost.exe.config','document-worker/DocumentWorker.exe',
        'worker/_internal/book_builder/service/migrations/005_report_preparations.sql',
        'view-worker/_internal/book_builder/service/migrations/005_report_preparations.sql',
        'enrollment/_internal/book_builder/service/migrations/005_report_preparations.sql')}
    foreach($path in $additions){
        $file=Join-Path $journal ('additions/'+$path);New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($file)) -Force | Out-Null
        [IO.File]::WriteAllText($file,'identical inert addition')
        $new.files+=([pscustomobject]@{path=$path;bytes=(Get-Item -LiteralPath $file).Length;sha256=(Get-FileHash -LiteralPath $file).Hash})
    }
    Write-PilotNewJson (Join-Path $journal 'manifest.old') $old;Write-PilotNewJson (Join-Path $journal 'manifest.new') $new
    $previous=(Get-FileHash -LiteralPath (Join-Path $journal 'manifest.old')).Hash
    $next=(Get-FileHash -LiteralPath (Join-Path $journal 'manifest.new')).Hash
    $Owner.state.packageIdentity=$previous
    $null=Install-CompanionSourceSchedule $Owner $Runner $RunnerSha
    $record=@{schema=$(if($ExistingDocument){'companion-document-release-update-1'}else{'companion-report-release-update-1'});
        root=$Owner.root;address=$Owner.state.address;instanceId=$Owner.ids.app;previous=$previous;next=$next}
    $gatewayDirectory=Join-Path $Owner.root 'admin/gateway';New-Item -ItemType Directory -Path $gatewayDirectory | Out-Null
    foreach($side in @('old','new')){
        $pin=if($side -ceq 'old'){$previous}else{$next}
        $Owner.state.packageIdentity=$pin
        Write-PilotNewJson (Join-Path $journal ('owner.'+$side)) $Owner.state
        Write-PilotNewJson (Join-Path $journal ('gateway.'+$side)) @{phase='disabled';packageIdentity=$pin}
        $suffix=if($side -ceq 'old'){'Before'}else{'After'}
        $record['owner'+$suffix]=(Get-FileHash -LiteralPath (Join-Path $journal ('owner.'+$side))).Hash
        $record['gateway'+$suffix]=(Get-FileHash -LiteralPath (Join-Path $journal ('gateway.'+$side))).Hash
    }
    Copy-Item -LiteralPath (Join-Path $journal 'gateway.new') -Destination (Join-Path $gatewayDirectory 'ownership.json')
    $preserved=@{}
    $preservedNames=if($ExistingDocument){@(Get-CompanionDocumentReleasePreservedNames)}else{@(Get-CompanionReportReleasePreservedNames)}
    foreach($path in $preservedNames){
        $file=Join-Path $Owner.root $path
        if(-not(Test-Path -LiteralPath $file)){
            New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($file)) -Force | Out-Null
            [IO.File]::WriteAllText($file,('unchanged inert '+$path))
        }
        $preserved[$path]=(Get-FileHash -LiteralPath $file).Hash
    }
    Write-PilotNewJson (Join-Path $journal 'preserved.json') $preserved
    $record.preservedSha256=(Get-FileHash -LiteralPath (Join-Path $journal 'preserved.json')).Hash
    Write-PilotNewJson (Join-Path $journal 'prepared.json') $record
    Write-PilotNewJson (Join-Path $journal 'complete.json') @{
        schema=$(if($ExistingDocument){'companion-document-release-update-complete-1'}else{'companion-report-release-update-complete-1'});
        instanceId=$Owner.ids.app;manifestSha256=$next;observedAtUtc='2026-11-04T18:00:00Z'}
    Mock ConvertTo-CompanionGatewayEnrollment { $args[1] }
    Mock Read-CompanionScheduleUpdateChain { & $script:actualReportScheduleChain $Owner $PreviousSha256 $Journals }
    $newRunner=Join-Path $Owner.root 'new-report-controller.ps1';[IO.File]::WriteAllText($newRunner,'# new retained Report controller, not executed')
    return @{journal=$journal;previous=$previous;runner=$newRunner;sha=(Get-FileHash -LiteralPath $newRunner).Hash;id=[guid]::NewGuid().ToString('N')}
}

Describe 'Maintained source schedule ownership and failure pause' {
    BeforeEach {
        $script:scheduleNative=New-Object -ComObject Schedule.Service
        $script:scheduleNative.Connect()
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null=New-Item -ItemType Directory -Path (Join-Path $root 'admin') -Force
        $null=New-Item -ItemType Directory -Path (Join-Path $root 'backend') -Force
        $runner=Join-Path $root 'controller.ps1';[IO.File]::WriteAllText($runner,'# synthetic controller, not executed')
        $runnerSha=(Get-FileHash -LiteralPath $runner).Hash
        $owner=@{root=$root;ids=@{app=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')};state=@{packageIdentity=('A'*64);address='192.0.2.98'}}
        $script:scheduleTask=$null;$script:scheduleRegisters=0;$script:scheduleRunning=0
        $script:scheduleReady=$true;$script:scheduleCycleValid=$true;$script:scheduleTickFault=$false;$script:scheduleCalls=0;$script:scheduleEnrollmentFault=$false
        $script:scheduleEnableFault=$false;$script:scheduleDisableFault=$false;$script:scheduleReadbackFault=$false
        $script:scheduleUpdateFault=$false
        $script:scheduleProjectionFault=$false
        $script:scheduleFolder=[pscustomobject]@{}
        $script:scheduleFolder | Add-Member ScriptMethod GetTasks { param($flags); if ($script:scheduleTask) { return @($script:scheduleTask) }; return @() }
        $script:scheduleFolder | Add-Member ScriptMethod GetTask { param($name); if (-not $script:scheduleTask -or $script:scheduleTask.Name -cne $name) { throw 'Missing task' }; return $script:scheduleTask }
        $script:scheduleFolder | Add-Member ScriptMethod RegisterTaskDefinition {
            param($name,$definition,$flags,$user,$password,$logon,$sddl)
            if ($flags -notin @(18,20) -or $user -cne 'SYSTEM' -or $null -ne $password -or $logon -ne 5) { throw 'Unexpected registration/credential mode' }
            if ($flags -eq 20 -and -not $script:scheduleTask) { throw 'Update must not create a task' }
            $script:scheduleRegisters++
            $script:scheduleTask=[pscustomobject]@{Name=$name;Path=('\'+$name);SavedXml=$definition.XmlText;EnabledValue=$false;Sddl=$sddl}
            $script:scheduleTask | Add-Member ScriptProperty Enabled { $this.EnabledValue } {
                param($value)
                if (-not $value -and $script:scheduleDisableFault) {throw 'Injected task control failure'}
                $this.EnabledValue=$value
                if ($value -and $script:scheduleEnableFault) {$script:scheduleEnableFault=$false;throw 'Injected setter failure after effect'}
            }
            $script:scheduleTask | Add-Member ScriptProperty Definition {
                if ($this.Enabled -and $script:scheduleReadbackFault) {$script:scheduleReadbackFault=$false;throw 'Injected enabled readback failure'}
                $copy=$script:scheduleNative.NewTask(0);$copy.XmlText=$this.SavedXml;$copy.Settings.Enabled=$this.Enabled;return $copy
            }
            $script:scheduleTask | Add-Member ScriptMethod GetSecurityDescriptor { param($flags); return $this.Sddl }
            $script:scheduleTask | Add-Member ScriptMethod SetSecurityDescriptor { param($sddl,$flags); if ($flags -ne 16) {throw 'Unexpected ACL mode'}; $this.Sddl=$sddl }
            $script:scheduleTask | Add-Member ScriptMethod GetInstances { param($flags); return @(for($i=0;$i -lt $script:scheduleRunning;$i++){1}) }
            if ($flags -eq 20 -and $script:scheduleUpdateFault) { $script:scheduleUpdateFault=$false;throw 'Injected registration failure after effect' }
            return $script:scheduleTask
        }
        $script:scheduleAdapter=[pscustomobject]@{}
        $script:scheduleAdapter | Add-Member ScriptMethod NewTask { param($flags);return $script:scheduleNative.NewTask(0) }
        $script:scheduleAdapter | Add-Member ScriptMethod GetFolder { param($path);return $script:scheduleFolder }
        $script:scheduleAdapter | Add-Member ScriptMethod GetRunningTasks {
            param($flags)
            if ($flags -ne 1) {throw 'Hidden instances must be included'}
            @([pscustomobject]@{Path='\Unrelated-task'}) + @(for($i=0;$i -lt $script:scheduleRunning;$i++){
                [pscustomobject]@{Path=$script:scheduleTask.Path}
            })
        }
        Mock Get-CompanionSourceScheduler { $script:scheduleAdapter }
        Mock Assert-PilotDescriptor {}
        Mock Assert-PilotTreeAccess {}
        Mock Assert-PilotStagePermissions {}
        Mock New-PilotDirectory { $null=New-Item -ItemType Directory -Path $Path -ErrorAction Stop }
        Mock Read-CompanionSourceCycleState { if(-not $script:scheduleCycleValid){throw 'Unfinished source cycle'}; @{} }
        Mock Read-CompanionSourceReader { @{status=@{enabled=$false;running=0}} }
        Mock Read-CompanionGatewayEnrollment { @{phase='ready'} }
        Mock Read-CompanionGatewayStatus { @{readyVerified=$script:scheduleReady} }
        Mock Invoke-CompanionSourceCommand {
            if ($Mode -cne 'Refresh' -or -not $Scheduled) {throw 'Unexpected source command'}
            Assert-PilotUuid $Request 'N';$script:scheduleCalls++
            if ($script:scheduleTickFault) {throw 'Retained source acquisition failure'}
            @{schema='companion-source-cycle-complete-1';requestId=$Request;cursor='8'}
        }
    }
    It 'backfills an older verified receipt on enable, updates an unchanged check and projects a failure without private error details' {
        $lastPath=Join-Path $root 'admin/source-last-checked.json'
        $statusPath=Join-Path $root 'backend/source-check-status.json'
        $receipt=@{schema='companion-source-observation-1';instanceId=$owner.ids.app;sourceInstanceId=$owner.ids.source;requestId=[guid]::NewGuid().ToString('N');
            outcome='published';generationId=('a'*64);cursor='14';capturedAtUtc='2026-11-18T10:00:00Z';checkedAtUtc='2026-11-18T10:02:00Z'}
        Write-PilotNewJson $lastPath $receipt
        $before=(Get-FileHash $lastPath).Hash
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        $null=Enable-CompanionSourceSchedule $owner
        $initial=Read-PilotJson $statusPath
        $initial.schema | Should Be 'companion-source-check-status-1'
        $initial.instanceId | Should Be $owner.ids.app
        $initial.sourceInstanceId | Should Be $owner.ids.source
        $initial.lastSuccess.checkedAtUtc | Should Be $receipt.checkedAtUtc
        $initial.lastSuccess.outcome | Should Be 'published'
        (Get-FileHash $lastPath).Hash | Should Be $before
        # A previous writer stopped mid-copy; the old public file remains valid to
        # a reader holding it open across atomic replacement.
        [IO.File]::WriteAllText(($statusPath+'.pending'),'interrupted')
        $snapshot=[IO.FileStream]::new($statusPath,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
        $old=[IO.StreamReader]::new($snapshot)
        try {
            Write-CompanionSourceCheck $owner ([guid]::NewGuid().ToString('N')) 'unchanged' $receipt.generationId '2026-11-20T00:02:03.1000000Z' '14'
            $null=Invoke-CompanionSourceScheduleTick $owner
            $current=Read-PilotJson $statusPath
            $current.lastSuccess.outcome | Should Be 'unchanged'
            $current.lastSuccess.generationId | Should Be $receipt.generationId
            $current.lastSuccess.checkedAtUtc | Should Be (Read-CompanionSourceObservation $owner).checkedAtUtc
            $current.lastSuccess.cursor | Should Be '14'
            ((ConvertFrom-Json $old.ReadToEnd()).lastSuccess.outcome) | Should Be 'published'
        } finally { $old.Dispose() }
        $script:scheduleTickFault=$true
        { Invoke-CompanionSourceScheduleTick $owner } | Should Throw 'Retained source acquisition failure'
        $failed=Read-PilotJson $statusPath
        $original=Read-PilotRuntimeJson (Join-Path $root 'admin/source-schedule/failure.json')
        $failed.failedAtUtc | Should Be $original.observedAtUtc
        $failed.lastSuccess.checkedAtUtc | Should Be $current.lastSuccess.checkedAtUtc
        (@($failed.PSObject.Properties.Name | Sort-Object) -join ',') | Should Be 'failedAtUtc,instanceId,lastSuccess,schema,sourceInstanceId'
        (@($failed.lastSuccess.PSObject.Properties.Name | Sort-Object) -join ',') | Should Be 'checkedAtUtc,cursor,generationId,outcome'
        ([IO.File]::ReadAllText($statusPath)).Contains($original.error) | Should Be $false
        Test-Path -LiteralPath ($statusPath+'.pending') | Should Be $false
        Test-Path -LiteralPath (Join-Path $root 'admin/source-check-projection.lock') | Should Be $false
    }
    It 'does not manufacture a success or let an interrupted display update stop scheduled capture' {
        $statusPath=Join-Path $root 'backend/source-check-status.json'
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        $null=Enable-CompanionSourceSchedule $owner
        $null -eq (Read-PilotJson $statusPath).lastSuccess | Should Be $true
        Write-CompanionSourceCheck $owner ([guid]::NewGuid().ToString('N')) 'published' ('a'*64) '2026-11-20T00:02:03Z' '15'
        $lastPath=Join-Path $root 'admin/source-last-checked.json'
        $foreign=Read-PilotRuntimeJson $lastPath
        $foreign.sourceInstanceId=[guid]::NewGuid().ToString('D')
        [IO.File]::WriteAllText($lastPath,($foreign | ConvertTo-Json -Compress))
        $null=Invoke-CompanionSourceScheduleTick $owner
        $null -eq (Read-PilotJson $statusPath).lastSuccess | Should Be $true
        $script:scheduleProjectionFault=$true
        Mock Assert-PilotTreeAccess {throw 'Projected permissions differ'} -ParameterFilter {$script:scheduleProjectionFault -and $Relative -ceq 'backend/source-check-status.json.pending'}
        (Invoke-CompanionSourceScheduleTick $owner).cursor | Should Be '8'
        $script:scheduleTask.Enabled | Should Be $true
        Test-Path -LiteralPath (Join-Path $root 'admin/source-schedule/failure.json') | Should Be $false
    }
    It 'backfills failed capture archives, distinguishes harmless skipped ticks and accepts the next successful check' {
        $receipt=@{schema='companion-source-observation-1';instanceId=$owner.ids.app;sourceInstanceId=$owner.ids.source;requestId=[guid]::NewGuid().ToString('N');
            outcome='unchanged';generationId=('e'*64);cursor='16';capturedAtUtc='2026-09-03T10:00:00Z';checkedAtUtc='2026-09-03T10:01:00Z'}
        Write-PilotNewJson (Join-Path $root 'admin/source-last-checked.json') $receipt
        $statusPath=Join-Path $root 'backend/source-check-status.json'
        foreach ($instant in @('2026-09-03T11:01:00Z','2026-09-03T09:00:00Z','2026-09-03T10:31:00.1000000Z')) {
            $id=[guid]::NewGuid().ToString('N')
            $dir=Join-Path $root ('admin/source-failures/'+$id)
            $null=New-Item -ItemType Directory -Path $dir -Force
            $intent=Join-Path $dir 'intent.json';$claim=Join-Path $dir 'failed-claim.json'
            Write-PilotNewJson $claim @{synthetic='claim';requestId=$id}
            $nativeName='failure-'+[guid]::NewGuid().ToString('N')+'.json'
            $native=Join-Path $dir $nativeName
            $nativeTime=([DateTimeOffset]$instant).AddSeconds(-8).UtcDateTime.ToString('o')
            Write-PilotNewJson $native @{schema='pcmrp-source-failure-1';stage=40;observedAtUtc=$nativeTime}
            $entry=@{name=$nativeName;directory=$false;files=@(@{name=$nativeName;sha256=(Get-FileHash $native).Hash;bytes=(Get-Item $native).Length})}
            Write-PilotNewJson $intent @{schema='companion-failed-acquisition-archive-1';requestId=$id;instanceId=$owner.ids.app;
                sourceInstanceId=$owner.ids.source;claimSha256=(Get-FileHash $claim).Hash;previousStateSha256=('d'*64);entries=@($entry)}
            Write-PilotNewJson (Join-Path $dir 'complete.json') @{schema='companion-failed-acquisition-archived-1';requestId=$id;instanceId=$owner.ids.app;
                sourceInstanceId=$owner.ids.source;claimSha256=(Get-FileHash $claim).Hash;intentSha256=(Get-FileHash $intent).Hash.ToLowerInvariant();
                previousStateSha256=('d'*64);observedAtUtc=$instant;archived=$true;published=$false}
        }
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        $null=Enable-CompanionSourceSchedule $owner
        $status=Read-PilotJson $statusPath
        $status.failedAtUtc | Should Be '2026-09-03T11:00:52.0000000Z'
        $status.lastSuccess.checkedAtUtc | Should Be $receipt.checkedAtUtc
        $script:scheduleSkip='capture-unavailable'
        Mock Invoke-CompanionSourceCommand { @{status='skipped';reason=$script:scheduleSkip} } -ParameterFilter {$script:scheduleSkip}
        foreach ($skip in @('capture-unavailable','lifecycle-busy','source-volume-headroom')) {
            $script:scheduleSkip=$skip
            (Invoke-CompanionSourceScheduleTick $owner).reason | Should Be $skip
            (Read-PilotJson $statusPath).failedAtUtc | Should Be $status.failedAtUtc
        }
        $script:scheduleSkip=$null
        Write-CompanionSourceCheck $owner ([guid]::NewGuid().ToString('N')) 'published' ('f'*64) '2026-11-20T00:02:03Z' '17'
        $null=Invoke-CompanionSourceScheduleTick $owner
        $healthy=Read-PilotJson $statusPath
        $healthy.lastSuccess.outcome | Should Be 'published'
        $null -eq $healthy.failedAtUtc | Should Be $true
        $script:scheduleTask.Enabled | Should Be $true
    }
    It 'creates an inert SYSTEM controller and preserves the existing reader credential boundary' {
        $result=Install-CompanionSourceSchedule $owner $runner $runnerSha
        $result.installed | Should Be $true;$result.enabled | Should Be $false;$result.passwordRequired | Should Be $false
        $script:scheduleRegisters | Should Be 1
        $schedule=Read-CompanionSourceSchedule $owner
        $schedule.task.Enabled | Should Be $false
        $schedule.task.Definition.Triggers.Item(1).Repetition.Interval | Should Be 'PT30M'
        $result.intervalSeconds | Should Be 1800
        $schedule.task.Definition.Settings.MultipleInstances | Should Be 2
        $script:scheduleCalls | Should Be 0
        { Install-CompanionSourceSchedule $owner $runner $runnerSha } | Should Throw 'retained enrollment'
        $script:scheduleRegisters | Should Be 1
    }
    It 'accepts the same Windows-normalized start instant but rejects changed or missing timezone' {
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        $schedule=Read-CompanionSourceSchedule $owner
        $definition=$script:scheduleTask.Definition
        $definition.Triggers.Item(1).StartBoundary=([DateTimeOffset]$schedule.record.startBoundary).ToOffset([TimeSpan]::FromHours(-5)).ToString('yyyy-MM-ddTHH:mm:sszzz')
        $script:scheduleTask.SavedXml=$definition.XmlText
        $null=Assert-CompanionSourceScheduleTask $script:scheduleTask $schedule.record
        $definition.Triggers.Item(1).StartBoundary=([DateTimeOffset]$schedule.record.startBoundary).AddSeconds(1).ToString('yyyy-MM-ddTHH:mm:ssZ')
        $script:scheduleTask.SavedXml=$definition.XmlText
        { Assert-CompanionSourceScheduleTask $script:scheduleTask $schedule.record } | Should Throw 'start instant'
        $definition.Triggers.Item(1).StartBoundary='2026-10-26T11:43:04'
        $script:scheduleTask.SavedXml=$definition.XmlText
        { Assert-CompanionSourceScheduleTask $script:scheduleTask $schedule.record } | Should Throw 'start instant'
    }
    It 'preserves retained task bytes across daylight-saving serialization of the same instant' {
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        $schedule=Read-CompanionSourceSchedule $owner
        $oldStart=([DateTimeOffset]$schedule.record.startBoundary).ToOffset([TimeSpan]::FromHours(-5)).ToString('yyyy-MM-ddTHH:mm:sszzz')
        $retained=$script:scheduleTask.Definition.XmlText -replace '<StartBoundary>[^<]+</StartBoundary>',('<StartBoundary>'+$oldStart+'</StartBoundary>')
        $path=Join-Path $root 'admin/source-schedule/task.xml'
        [IO.File]::WriteAllText($path,$retained,[Text.Encoding]::Unicode)
        $recordPath=Join-Path $root 'admin/source-schedule/enrollment.json'
        $record=Read-PilotRuntimeJson $recordPath;$record.definitionSha256=(Get-FileHash $path).Hash
        [IO.File]::WriteAllText($recordPath,($record|ConvertTo-Json -Compress))
        $before=(Get-FileHash $path).Hash;$recordBefore=(Get-FileHash $recordPath).Hash
        $definition=$script:scheduleTask.Definition
        $definition.Triggers.Item(1).StartBoundary=([DateTimeOffset]$record.startBoundary).ToOffset([TimeSpan]::FromHours(-6)).ToString('yyyy-MM-ddTHH:mm:sszzz')
        $script:scheduleTask.SavedXml=$definition.XmlText
        (Read-CompanionSourceSchedule $owner).task.Enabled | Should Be $false
        (Get-FileHash $path).Hash | Should Be $before
        (Get-FileHash $recordPath).Hash | Should Be $recordBefore
        $script:scheduleRegisters | Should Be 1
        # Other XML drift must still fail, including fields outside the narrow
        # task-property checks. Do not normalize unrelated Windows metadata.
        $definition.RegistrationInfo.Author='unreviewed author'
        $script:scheduleTask.SavedXml=$definition.XmlText
        { Read-CompanionSourceSchedule $owner } | Should Throw 'Windows definition changed'
    }
    It 'migrates a retained one-minute controller to thirty minutes within the same verified package' {
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        $legacy=Read-CompanionSourceSchedule $owner
        $legacy.record.schema='companion-source-schedule-1'
        $definition=$legacy.task.Definition
        $definition.Triggers.Item(1).Repetition.Interval='PT1M'
        $script:scheduleTask.SavedXml=$definition.XmlText
        $xml=Join-Path $legacy.directory 'task.xml'
        [IO.File]::WriteAllText($xml,$definition.XmlText,[Text.Encoding]::Unicode)
        $legacy.record.definitionSha256=(Get-FileHash -LiteralPath $xml).Hash
        [IO.File]::WriteAllText((Join-Path $legacy.directory 'enrollment.json'),($legacy.record | ConvertTo-Json -Compress))
        { Enable-CompanionSourceSchedule $owner } | Should Throw 'Rebind the one-minute'
        [IO.File]::WriteAllText((Join-Path $root 'admin/source-cycle-state.json'),'unchanged source checkpoint')
        $before=(Get-FileHash (Join-Path $root 'admin/source-cycle-state.json')).Hash
        $next=Join-Path $root 'next-controller.ps1';[IO.File]::WriteAllText($next,'# corrected controller, not executed')
        $nextSha=(Get-FileHash $next).Hash;$id=[guid]::NewGuid().ToString('N')
        $result=New-CompanionScheduleRebind $owner $owner.state.packageIdentity @() $next $nextSha $id
        $result.rebound | Should Be $true;$result.enabled | Should Be $false
        $result.passwordRequired | Should Be $false
        $journal=Join-Path $root ('admin/source-schedule/rebinds/'+$id)
        $prepared=Read-PilotJson (Join-Path $journal 'prepared.json')
        $prepared.previous | Should Be $owner.state.packageIdentity
        $prepared.next | Should Be $owner.state.packageIdentity
        @($prepared.updates).Count | Should Be 0
        $newSchedule=Read-CompanionSourceSchedule $owner
        $newSchedule.record.runner | Should Be $next
        $newSchedule.record.schema | Should Be 'companion-source-schedule-2'
        $newSchedule.record.startBoundary | Should Be $legacy.record.startBoundary
        $newSchedule.task.Definition.Triggers.Item(1).Repetition.Interval | Should Be 'PT30M'
        (Read-PilotJson (Join-Path $journal 'enrollment.old')).schema | Should Be 'companion-source-schedule-1'
        (Get-FileHash (Join-Path $root 'admin/source-cycle-state.json')).Hash | Should Be $before
        (Get-FileHash $runner).Hash | Should Be $runnerSha
        $script:scheduleRegisters | Should Be 2
    }
    It 'refuses a same-package runner migration with unchanged bytes or package journal claims: <fault>' -TestCases @(
        @{fault='bytes'},@{fault='journals'}
    ) {
        param($fault)
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        [IO.File]::WriteAllText((Join-Path $root 'admin/source-cycle-state.json'),'unchanged checkpoint')
        $next=Join-Path $root 'next-controller.ps1'
        $journals=@()
        if ($fault -eq 'bytes') { [IO.File]::Copy($runner,$next) } else {
            [IO.File]::WriteAllText($next,'# new controller');$journals=@('unrelated update')
        }
        { New-CompanionScheduleRebind $owner $owner.state.packageIdentity $journals $next (Get-FileHash $next).Hash ([guid]::NewGuid().ToString('N')) } | Should Throw
        (Test-Path (Join-Path $root 'admin/source-schedule/rebinds')) | Should Be $false
        $script:scheduleRegisters | Should Be 1
    }
    It 'preserves and explicitly completes a same-package rebind after registration acknowledgement is lost' {
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        [IO.File]::WriteAllText((Join-Path $root 'admin/source-cycle-state.json'),'unchanged checkpoint')
        $next=Join-Path $root 'next-controller.ps1';[IO.File]::WriteAllText($next,'# new controller')
        $nextSha=(Get-FileHash $next).Hash;$id=[guid]::NewGuid().ToString('N')
        $script:scheduleUpdateFault=$true
        { New-CompanionScheduleRebind $owner $owner.state.packageIdentity @() $next $nextSha $id } | Should Throw 'Injected registration failure'
        $journal=Join-Path $root ('admin/source-schedule/rebinds/'+$id)
        (Test-Path (Join-Path $journal 'complete.json')) | Should Be $false
        (Complete-CompanionScheduleRebind $owner $id $next $nextSha).rebound | Should Be $true
        $script:scheduleRegisters | Should Be 2
        (Read-CompanionSourceSchedule $owner).task.Enabled | Should Be $false
    }
    It 'enables only after readiness and runs through the maintained scheduled admission' {
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        (Invoke-CompanionSourceScheduleTick $owner).reason | Should Be 'schedule-disabled'
        $script:scheduleCalls | Should Be 0
        (Enable-CompanionSourceSchedule $owner).enabled | Should Be $true
        (Invoke-CompanionSourceScheduleTick $owner).cursor | Should Be '8'
        $script:scheduleCalls | Should Be 1
        { Enable-CompanionSourceSchedule $owner } | Should Throw 'already enabled'
    }
    It 'withdraws future triggers without stopping an in-flight cycle' {
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        $null=Enable-CompanionSourceSchedule $owner
        $script:scheduleRunning=1
        # Reproduce the real host: the registered-task method hides this task.
        $script:scheduleTask | Add-Member ScriptMethod GetInstances { param($flags);return @() } -Force
        (Get-CompanionSourceScheduleRunningCount $script:scheduleTask) | Should Be 1
        $result=Disable-CompanionSourceSchedule $owner
        $result.enabled | Should Be $false;$result.running | Should Be 1
        (Invoke-CompanionSourceScheduleTick $owner).reason | Should Be 'schedule-disabled'
        $script:scheduleCalls | Should Be 0
    }
    It 'pauses on failure and retains the exact attempt without retrying it' {
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        $null=Enable-CompanionSourceSchedule $owner;$script:scheduleTickFault=$true
        { Invoke-CompanionSourceScheduleTick $owner } | Should Throw 'retained evidence'
        $script:scheduleTask.Enabled | Should Be $false
        $failure=Read-PilotRuntimeJson (Join-Path $root 'admin/source-schedule/failure.json')
        $failure.instanceId | Should Be $owner.ids.app
        $failure.error | Should Be 'Retained source acquisition failure'
        { Enable-CompanionSourceSchedule $owner } | Should Throw 'retains a failure'
        $script:scheduleTask.Enabled=$true # Simulate a direct external enable.
        { Invoke-CompanionSourceScheduleTick $owner } | Should Throw 'unresolved failure'
        $script:scheduleCalls | Should Be 1
        $script:scheduleTask.Enabled | Should Be $false
    }
    It 'does not pause after a harmless maintenance skip' {
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        $null=Enable-CompanionSourceSchedule $owner
        Mock Invoke-CompanionSourceCommand { @{status='skipped';reason='lifecycle-busy'} }
        (Invoke-CompanionSourceScheduleTick $owner).reason | Should Be 'lifecycle-busy'
        $script:scheduleTask.Enabled | Should Be $true
        Test-Path -LiteralPath (Join-Path $root 'admin/source-schedule/failure.json') | Should Be $false
    }
    It 'retains a failed request even when disabling Windows scheduling fails' {
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        $null=Enable-CompanionSourceSchedule $owner;$script:scheduleTickFault=$true
        $script:scheduleDisableFault=$true
        { Invoke-CompanionSourceScheduleTick $owner } | Should Throw 'retained evidence'
        $failure=Read-PilotRuntimeJson (Join-Path $root 'admin/source-schedule/failure.json')
        $failure.disableError | Should Match 'Injected task control failure'
        { Invoke-CompanionSourceScheduleTick $owner } | Should Throw 'unresolved failure'
        $script:scheduleCalls | Should Be 1
    }
    It 'withdraws activation that took effect before an error: <fault>' -TestCases @(@{fault='setter'},@{fault='readback'}) {
        param($fault)
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        if ($fault -eq 'setter') {$script:scheduleEnableFault=$true} else {$script:scheduleReadbackFault=$true}
        { Enable-CompanionSourceSchedule $owner } | Should Throw 'activation failed'
        $script:scheduleTask.Enabled | Should Be $false
        (Read-PilotRuntimeJson (Join-Path $root 'admin/source-schedule/failure.json')).operation | Should Be 'enable'
        { Enable-CompanionSourceSchedule $owner } | Should Throw 'retains a failure'
        $script:scheduleCalls | Should Be 0
    }
    It 'leaves partial registration disabled and refuses adoption after enrollment write fails' {
        $script:scheduleEnrollmentFault=$true
        Mock Write-PilotNewJson { throw 'Injected enrollment write failure' } -ParameterFilter { $script:scheduleEnrollmentFault -and $Path.EndsWith('enrollment.json') }
        { Install-CompanionSourceSchedule $owner $runner $runnerSha } | Should Throw 'enrollment write failure'
        $script:scheduleTask.Enabled | Should Be $false
        $script:scheduleCalls | Should Be 0
        { Install-CompanionSourceSchedule $owner $runner $runnerSha } | Should Throw 'retained enrollment'
        $script:scheduleRegisters | Should Be 1
    }
    It 'refuses stale enrollment or changed controls before capture: <fault>' -TestCases @(@{fault='runner'},@{fault='manifest'},@{fault='source'},@{fault='definition'},@{fault='acl'}) {
        param($fault)
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        $null=Enable-CompanionSourceSchedule $owner
        $originalXml=$script:scheduleTask.SavedXml;$originalSddl=$script:scheduleTask.Sddl
        $originalManifest=$owner.state.packageIdentity;$originalSource=$owner.ids.source
        $originalRunner=[IO.File]::ReadAllText($runner)
        switch($fault) {
            'runner' {[IO.File]::AppendAllText($runner,'changed')}
            'manifest' {$owner.state.packageIdentity='B'*64}
            'source' {$owner.ids.source=[guid]::NewGuid().ToString('D')}
            'definition' {$script:scheduleTask.SavedXml=$script:scheduleTask.SavedXml.Replace('PT15M','PT16M')}
            'acl' {$script:scheduleTask.Sddl='O:BAG:SYD:P(A;;GA;;;SY)(A;;GA;;;WD)'}
        }
        { Invoke-CompanionSourceScheduleTick $owner } | Should Throw
        $script:scheduleCalls | Should Be 0
        Test-Path -LiteralPath (Join-Path $root 'admin/source-schedule/failure.json') | Should Be $true
        if ($fault -eq 'runner') {$script:scheduleTask.Enabled | Should Be $false}
        else {$script:scheduleTask.Enabled | Should Be $true} # Changed ownership was not mutated.
        [IO.File]::WriteAllText($runner,$originalRunner)
        $owner.state.packageIdentity=$originalManifest;$owner.ids.source=$originalSource
        $script:scheduleTask.SavedXml=$originalXml;$script:scheduleTask.Sddl=$originalSddl
        $script:scheduleTask.Enabled=$true
        { Invoke-CompanionSourceScheduleTick $owner } | Should Throw 'unresolved failure'
        $script:scheduleCalls | Should Be 0
    }
    It 'refuses enabling with unresolved source work or a backend that is not ready: <fault>' -TestCases @(@{fault='source'},@{fault='backend'}) {
        param($fault)
        $null=Install-CompanionSourceSchedule $owner $runner $runnerSha
        if($fault -eq 'source'){$script:scheduleCycleValid=$false}else{$script:scheduleReady=$false}
        { Enable-CompanionSourceSchedule $owner } | Should Throw
        $script:scheduleTask.Enabled | Should Be $false
    }
    It 'rebinds only the disabled SYSTEM controller and preserves its old enrollment and source state' {
        $next=Initialize-ScheduleRebindFixture $owner $runner $runnerSha
        $result=New-CompanionScheduleRebind $owner ('A'*64) @($script:rebindUpdate) $next.runner $next.sha $next.id
        $result.rebound | Should Be $true;$result.enabled | Should Be $false;$result.passwordRequired | Should Be $false
        $script:scheduleRegisters | Should Be 2;$script:scheduleCalls | Should Be 0
        $schedule=Read-CompanionSourceSchedule $owner
        $schedule.record.runner | Should Be $next.runner;$schedule.record.manifestSha256 | Should Be ('B'*64)
        $journal=Join-Path $root ('admin/source-schedule/rebinds/'+$next.id)
        (Read-PilotJson (Join-Path $journal 'enrollment.old')).manifestSha256 | Should Be ('A'*64)
        [IO.File]::ReadAllText((Join-Path $journal 'runner.old')) | Should Be '# synthetic controller, not executed'
        [IO.File]::ReadAllText((Join-Path $root 'admin/source-cycle-state.json')) | Should Be 'synthetic stable checkpoint'
        { Complete-CompanionScheduleRebind $owner $next.id $next.runner $next.sha } | Should Throw 'Completed'
        $script:scheduleRegisters | Should Be 2
        (Enable-CompanionSourceSchedule $owner).enabled | Should Be $true
    }
    It 'resumes only known state after interrupted rebind: <fault>' -TestCases @(
        @{fault='registration'},@{fault='definition'},@{fault='enrollment'},@{fault='completion'}
    ) {
        param($fault)
        $next=Initialize-ScheduleRebindFixture $owner $runner $runnerSha
        $script:scheduleRebindFault=$fault
        if($fault -eq 'registration') { $script:scheduleUpdateFault=$true }
        Mock Replace-PilotUpdateFile {
            & $script:scheduleReplace $Source $Target $Before $After
            if (($script:scheduleRebindFault -eq 'definition' -and $Target.EndsWith('task.xml')) -or
                ($script:scheduleRebindFault -eq 'enrollment' -and $Target.EndsWith('enrollment.json'))) {
                $script:scheduleRebindFault='';throw 'Injected replacement failure after effect'
            }
        }
        Mock Write-PilotNewJson { throw 'Injected completion failure' } -ParameterFilter {
            $script:scheduleRebindFault -eq 'completion' -and $Path.EndsWith('.pending.json')
        }
        { New-CompanionScheduleRebind $owner ('A'*64) @($script:rebindUpdate) $next.runner $next.sha $next.id } | Should Throw
        $script:scheduleTask.Enabled | Should Be $false
        { Enable-CompanionSourceSchedule $owner } | Should Throw
        { New-CompanionScheduleRebind $owner ('A'*64) @($script:rebindUpdate) $next.runner $next.sha ([guid]::NewGuid().ToString('N')) } | Should Throw
        $script:scheduleRebindFault=''
        (Complete-CompanionScheduleRebind $owner $next.id $next.runner $next.sha).rebound | Should Be $true
        $script:scheduleRegisters | Should Be 2;$script:scheduleCalls | Should Be 0
        $script:scheduleTask.Enabled | Should Be $false
    }
    It 'resumes actual package lineage after schedule acknowledgement loss: <profile>/<file>/<unknown>' -TestCases @(
        @{profile='Report';file='task.xml';unknown=$false},@{profile='Report';file='enrollment.json';unknown=$false},
        @{profile='Report';file='task.xml';unknown=$true},@{profile='Report';file='enrollment.json';unknown=$true},
        @{profile='Document';file='task.xml';unknown=$false},@{profile='Document';file='enrollment.json';unknown=$false},
        @{profile='Document';file='task.xml';unknown=$true},@{profile='Document';file='enrollment.json';unknown=$true},
        @{profile='DocumentGateway';file='task.xml';unknown=$false},@{profile='DocumentGateway';file='enrollment.json';unknown=$false},
        @{profile='DocumentGateway';file='task.xml';unknown=$true},@{profile='DocumentGateway';file='enrollment.json';unknown=$true},
        @{profile='DocumentCombined';file='task.xml';unknown=$false},@{profile='DocumentCombined';file='enrollment.json';unknown=$false},
        @{profile='DocumentCombined';file='task.xml';unknown=$true},@{profile='DocumentCombined';file='enrollment.json';unknown=$true}
    ) {
        param($profile,$file,$unknown)
        $next=Initialize-ReportScheduleRebindFixture $owner $runner $runnerSha -ExistingDocument:($profile -cne 'Report') -GatewayOnly:($profile -ceq 'DocumentGateway') -IncludeGateway:($profile -ceq 'DocumentCombined')
        $script:reportRebindFault=$file
        Mock Replace-PilotUpdateFile {
            & $script:scheduleReplace $Source $Target $Before $After
            if($script:reportRebindFault -and $Target.EndsWith($script:reportRebindFault)){
                $script:reportRebindFault='';throw 'Synthetic schedule replacement acknowledgement loss'
            }
        }
        { New-CompanionScheduleRebind $owner $next.previous @($next.journal) $next.runner $next.sha $next.id } | Should Throw 'Synthetic schedule replacement acknowledgement loss'
        $script:scheduleTask.Enabled | Should Be $false
        if($unknown){
            $path=Join-Path $root ('admin/source-schedule/'+$file)
            [IO.File]::WriteAllText($path,'unknown schedule bytes; preserve without overwrite')
            { Complete-CompanionScheduleRebind $owner $next.id $next.runner $next.sha } | Should Throw 'Unknown schedule metadata'
            [IO.File]::ReadAllText($path) | Should Be 'unknown schedule bytes; preserve without overwrite'
        }else{
            (Complete-CompanionScheduleRebind $owner $next.id $next.runner $next.sha).rebound | Should Be $true
        }
        $script:scheduleTask.Enabled | Should Be $false
        $script:scheduleRegisters | Should Be 2
        $script:scheduleCalls | Should Be 0
    }
    It 'refuses rebind while a controller, reader or source prerequisite differs: <fault>' -TestCases @(
        @{fault='enabled'},@{fault='running'},@{fault='source'},@{fault='reader'},@{fault='backend'},@{fault='failure'},@{fault='runner'}
    ) {
        param($fault)
        $next=Initialize-ScheduleRebindFixture $owner $runner $runnerSha
        switch($fault) {
            'enabled' { $script:scheduleTask.Enabled=$true }
            'running' { $script:scheduleRunning=1 }
            'source' { $script:scheduleCycleValid=$false }
            'reader' { Mock Read-CompanionSourceReader { @{status=@{enabled=$true;running=0}} } }
            'backend' { $script:scheduleReady=$false }
            'failure' { [IO.File]::WriteAllText((Join-Path $root 'admin/source-schedule/failure.json'),'{}') }
            'runner' { [IO.File]::AppendAllText($next.runner,'changed') }
        }
        { New-CompanionScheduleRebind $owner ('A'*64) @($script:rebindUpdate) $next.runner $next.sha $next.id } | Should Throw
        $script:scheduleRegisters | Should Be 1;$script:scheduleCalls | Should Be 0
        Test-Path -LiteralPath (Join-Path $root 'admin/source-schedule/rebinds') | Should Be $false
    }
    It 'preserves unknown or unsafe state during interrupted rebind recovery: <fault>' -TestCases @(
        @{fault='definition'},@{fault='enrollment'},@{fault='task'},@{fault='acl'},@{fault='state'},
        @{fault='runner'},@{fault='old-runner'},@{fault='proof'},@{fault='enabled'},@{fault='running'}
    ) {
        param($fault)
        $next=Initialize-ScheduleRebindFixture $owner $runner $runnerSha
        $script:scheduleUpdateFault=$true
        { New-CompanionScheduleRebind $owner ('A'*64) @($script:rebindUpdate) $next.runner $next.sha $next.id } | Should Throw
        switch($fault) {
            'definition' { [IO.File]::AppendAllText((Join-Path $root 'admin/source-schedule/task.xml'),'unknown') }
            'enrollment' { [IO.File]::AppendAllText((Join-Path $root 'admin/source-schedule/enrollment.json'),'unknown') }
            'task' { $script:scheduleTask.SavedXml=$script:scheduleTask.SavedXml.Replace('PT15M','PT16M') }
            'acl' { $script:scheduleTask.Sddl='O:BAG:SYD:P(A;;GA;;;SY)(A;;GA;;;WD)' }
            'state' { [IO.File]::AppendAllText((Join-Path $root 'admin/source-cycle-state.json'),'changed') }
            'runner' { [IO.File]::AppendAllText($next.runner,'changed') }
            'old-runner' { [IO.File]::AppendAllText($runner,'changed') }
            'proof' { [IO.File]::AppendAllText((Join-Path $script:rebindUpdate 'prepared.json'),'changed') }
            'enabled' { $script:scheduleTask.Enabled=$true }
            'running' { $script:scheduleRunning=1 }
        }
        Mock Replace-PilotUpdateFile { throw 'Must not replace unknown state' }
        { Complete-CompanionScheduleRebind $owner $next.id $next.runner $next.sha } | Should Throw
        $script:scheduleRegisters | Should Be 2;$script:scheduleCalls | Should Be 0
        Assert-MockCalled Replace-PilotUpdateFile -Exactly 0 -Scope It
        Test-Path -LiteralPath (Join-Path $root ('admin/source-schedule/rebinds/'+$next.id+'/complete.json')) | Should Be $false
    }
    It 'blocks activation and retry when preparation fails before producing a complete journal' {
        $next=Initialize-ScheduleRebindFixture $owner $runner $runnerSha
        Mock Write-PilotNewJson { throw 'Injected preparation failure' } -ParameterFilter { $Path.EndsWith('prepared.json') }
        { New-CompanionScheduleRebind $owner ('A'*64) @($script:rebindUpdate) $next.runner $next.sha $next.id } | Should Throw
        { Enable-CompanionSourceSchedule $owner } | Should Throw
        { Complete-CompanionScheduleRebind $owner $next.id $next.runner $next.sha } | Should Throw
        { New-CompanionScheduleRebind $owner ('A'*64) @($script:rebindUpdate) $next.runner $next.sha $next.id } | Should Throw
        $script:scheduleRegisters | Should Be 1;$script:scheduleTask.Enabled | Should Be $false
    }
    It 'reserves bounded history before starting a rebind while permitting reads of a full history' {
        $next=Initialize-ScheduleRebindFixture $owner $runner $runnerSha
        $history=Join-Path $root 'admin/source-schedule/rebinds'
        $null=New-Item -ItemType Directory -Path $history
        for($i=0;$i -lt 64;$i++) {
            $id=[guid]::NewGuid().ToString('N');$journal=Join-Path $history $id
            $null=New-Item -ItemType Directory -Path $journal
            [IO.File]::WriteAllText((Join-Path $journal 'prepared.json'),'{}')
            Write-PilotNewJson (Join-Path $journal 'complete.json') @{schema='companion-source-schedule-rebound-1';instanceId=$owner.ids.app;
                sourceInstanceId=$owner.ids.source;rebindId=$id;preparedSha256=(Get-FileHash -LiteralPath (Join-Path $journal 'prepared.json')).Hash}
        }
        Assert-CompanionScheduleRebindsComplete $owner
        Assert-CompanionScheduleRebindsComplete $owner $id
        { New-CompanionScheduleRebind $owner ('A'*64) @($script:rebindUpdate) $next.runner $next.sha $next.id } | Should Throw 'no free slot'
        @(Get-ChildItem -LiteralPath $history).Count | Should Be 64
        $script:scheduleRegisters | Should Be 1;$script:scheduleTask.Enabled | Should Be $false
    }
    It 'does not adopt a matching pre-existing task without its enrollment' {
        $script:scheduleTask=[pscustomobject]@{Name=(Get-CompanionSourceScheduleName $owner.ids.app)}
        { Install-CompanionSourceSchedule $owner $runner $runnerSha } | Should Throw 'already exists'
        $script:scheduleRegisters | Should Be 0
        Test-Path -LiteralPath (Join-Path $root 'admin/source-schedule') | Should Be $false
    }
}
