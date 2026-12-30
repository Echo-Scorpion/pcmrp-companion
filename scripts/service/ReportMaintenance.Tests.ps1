# Actual bounded selection/receipt/journal files; SCM, task and privileged ACL
# boundaries are fixtures. No service starts or database connections occur.
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')){
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle',
    'HostSource','HostRefresh','HostSourceRetention','HostAcquisition','HostSourcePreparation','HostSourceCycle','HostWorkerUpdate',
    'HostLibraryPayload','HostReportRelease','HostDocumentRelease','HostSourceScheduleTask','HostSourceScheduleRebind','HostSourceSchedule','HostReportMaintenance')){
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
$script:maintenanceRealRebindChain=${function:Read-CompanionScheduleRebindChain}
function New-MaintenanceNativeFixture([string]$Operation) {
    $request=[guid]::NewGuid().ToString('N');$directory=Join-Path $script:maintenanceRoot ('admin/operations/'+$request)
    New-Item -ItemType Directory -Path $directory | Out-Null
    [IO.File]::WriteAllText((Join-Path $directory 'setup.launch'),'companion-setup-1')
    Write-PilotNewJson (Join-Path $directory 'operation.json') @{fixture='native result boundary';operation=$Operation}
    $record=@{schema='companion-setup-result-1';requestId=$request;operation=$Operation;exitCode=0;jobEmpty=$true;forcedStop=$false;operationVerified=$true;
        operationSha256=(Get-FileHash -LiteralPath (Join-Path $directory 'operation.json')).Hash;observedAtUtc='2026-11-04T18:00:00Z'}
    if($script:maintenanceFault -ceq 'native-cleanup' -or
        ($script:maintenanceFault -ceq 'schema-cleanup' -and $Operation -cin @('UpgradeReports','ReconcileReports'))){$record.jobEmpty=$false}
    Write-PilotNewJson (Join-Path $directory 'setup.result.json') $record
    return $record
}
function New-MaintenanceSelectionFixture {
    $value=@{schema='companion-report-upgrade-1';instance_id=$owner.ids.app;source_instance_id=$owner.ids.source;cluster_id=$owner.ids.database;
        command_id=$command;previous_sha256=('a'*64);next_sha256=('b'*64);manifest_sha256=('b'*64)}
    Write-PilotNewJson (Join-Path $root 'admin/report-upgrade.json') $value
    [IO.File]::WriteAllText((Join-Path $root 'admin/report-upgrade.launch'),(Get-FileHash -LiteralPath (Join-Path $root 'admin/report-upgrade.json')).Hash.ToLowerInvariant())
}
Describe 'Protected Report maintenance lifetime controller' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        foreach($name in @('admin/operations','admin/gateway','admin/source-schedule','backend','runtime','database-runtime')){
            New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null
        }
        $ids=@{app=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D')}
        $owner=@{root=$root;ids=$ids;state=@{packageIdentity=('B'*64);address='192.0.2.98'};
            plan=@{'runtime/documents'=@{grants=@{'S-1-5-80-1-2-3-4-5'='Modify'};inherit=$true}};
            manifest=@{files=@(@{path='setup-host/Pcmrp.CompanionSetup.exe';sha256=('C'*64)})}}
        $gateway=@{phase='disabled';preparations=@{};backendCertificate=('E'*64)}
        Write-PilotNewJson (Join-Path $root 'admin/source-schedule/enrollment.json') @{manifestSha256=('A'*64)}
        $command=[guid]::NewGuid().ToString('D');$journal=[guid]::NewGuid().ToString('N')
        $script:maintenanceOwner=$owner;$script:maintenanceGateway=$gateway;$script:maintenanceRoot=$root
        $script:maintenanceEvents=@();$script:maintenanceFault='';$script:maintenanceRunning=$false
        $script:maintenanceRefreshEnabled=$false;$script:maintenanceRefreshRunning=0;$script:maintenancePending=$false
        $script:maintenanceExpectedPrevious='A'*64;$script:maintenanceUnused=''
        Mock Read-CompanionWorkerUpdateHost { @{owner=$script:maintenanceOwner;gateway=$script:maintenanceGateway} }
        Mock Read-CompanionScheduleRebindChain {
            if($PreviousSha256 -cne $script:maintenanceExpectedPrevious -or $Journals.Count -ne 1){throw 'Unproved refresh package lineage'}
            return @{previousOwner=@{state=@{packageIdentity=$PreviousSha256}};journals=@(@{path=$Journals[0];preparedSha256=('D'*64);completeSha256=('E'*64)})}
        }
        Mock Read-CompanionSourceSchedule {
            if($Owner.state.packageIdentity -cne $script:maintenanceExpectedPrevious){throw 'Refresh owner was fabricated from the new package'}
            return @{task=@{Enabled=$script:maintenanceRefreshEnabled}}
        }
        Mock Get-CompanionSourceScheduleRunningCount { $script:maintenanceRefreshRunning }
        Mock Read-CompanionSourceCycleState { if($script:maintenancePending){throw 'Pending source work'};@{state=@{}} }
        Mock Read-CompanionSourceReader { @{} }
        Mock Assert-CompanionReaderDisabled {}
        Mock Assert-PilotStagePermissions {}
        Mock Assert-PilotTreeAccess {}
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path | Out-Null }
        Mock Read-CompanionGatewayStatus {
            $stopped=if($script:maintenanceUnused){@{kind='prepared-unused';preparationRequest=$script:maintenanceUnused}}else{@{kind='terminal'}}
            return @{disabledVerified=(-not $script:maintenanceRunning);stopped=@{database=$stopped;app=@{kind='terminal'}}}
        }
        Mock Read-CompanionUnusedBoot { @{bootToken=('1'*32)} }
        Mock Save-OwnedHostState {
            $script:maintenanceEvents+='save-preparation'
            [IO.File]::WriteAllText((Join-Path $Root 'ownership.json'),($Enrollment | ConvertTo-Json -Depth 8))
        }
        Mock Set-PilotTreeAccess { $script:maintenanceEvents+='database-access' }
        Mock Start-CompanionPrivateService {
            if($Profile -cne 'database'){throw 'Maintenance started the application'}
            if($script:maintenanceGateway.preparations.database -cne $PreparationRequest){throw 'Database start preceded its retained preparation'}
            $script:maintenanceEvents+='database-start';$script:maintenanceRunning=$true
            if($script:maintenanceFault -ceq 'start'){throw 'Synthetic lost database start acknowledgement'}
            return @{}
        }
        Mock Invoke-CompanionSetup {
            $script:maintenanceEvents+=('setup-'+$Operation)
            if($script:maintenanceFault -ceq 'prepare' -and $Operation -ceq 'PrepareDatabaseBoot'){throw 'Synthetic uncertain boot preparation'}
            if($Operation -cin @('UpgradeReports','ReconcileReports')){
                if(-not $script:maintenanceRunning){throw 'Schema setup has no ready database'}
                $claim=Join-Path $Root 'admin/report-upgrade.launch'
                if(-not(Test-Path -LiteralPath $claim)){[IO.File]::WriteAllText($claim,(Get-FileHash -LiteralPath (Join-Path $Root 'admin/report-upgrade.json')).Hash.ToLowerInvariant())}
                if($script:maintenanceFault -ceq 'schema'){throw 'Synthetic unknown SQL acknowledgement'}
                $config=Join-Path $Root 'backend/document-worker.json'
                if(-not(Test-Path -LiteralPath $config)){Write-PilotNewJson $config @{schema='companion-document-worker-1';instance_id=$script:maintenanceOwner.ids.app}}
            }
            New-MaintenanceNativeFixture $Operation
        }
        Mock Disable-CompanionGateway {
            $script:maintenanceEvents+='containment';$script:maintenanceRunning=$false
            return @{verified=($script:maintenanceFault -cne 'containment')}
        }
    }
    It 'retains intent and native proofs, starts only the database and finishes disabled' {
        $result=Invoke-CompanionReportMaintenance 'Upgrade' '192.0.2.98' ('B'*64) @('retained-report-journal') $command ('a'*64) ('b'*64) $journal
        $result.disabledVerified | Should Be $true
        $script:maintenanceEvents -join '|' | Should Be 'setup-PrepareDatabaseBoot|save-preparation|database-access|database-start|setup-UpgradeReports|containment'
        $directory=Join-Path $root ('admin/report-maintenance/'+$journal)
        foreach($name in @('intent','database-prepared','database-started','schema-result','containment','complete')){(Test-Path -LiteralPath (Join-Path $directory ($name+'.json'))) | Should Be $true}
        (Read-PilotJson (Join-Path $directory 'containment.json')).verified | Should Be $true
        (Read-PilotJson (Join-Path $root 'admin/report-upgrade.json')).command_id | Should Be $command
        (Get-FileHash -LiteralPath (Join-Path $root 'admin/report-upgrade.json')).Hash.ToLowerInvariant() | Should Be $result.selectionSha256
        { Invoke-CompanionReportMaintenance 'Upgrade' '192.0.2.98' ('B'*64) @('retained-report-journal') $command ('a'*64) ('b'*64) $journal } | Should Throw
        @($script:maintenanceEvents | Where-Object { $_ -ceq 'setup-UpgradeReports' }).Count | Should Be 1
    }
    It 'reconciles only the same protected command and leaves retained originals untouched' {
        New-MaintenanceSelectionFixture
        New-Item -ItemType Directory -Path (Join-Path $root 'runtime/documents') | Out-Null
        [IO.File]::WriteAllText((Join-Path $root 'runtime/documents/original.pdf'),'original retained bytes')
        $result=Invoke-CompanionReportMaintenance 'Reconcile' '192.0.2.98' ('B'*64) @('retained-report-journal') $command ('a'*64) ('b'*64) $journal
        $result.operation | Should Be 'ReconcileReports'
        @($script:maintenanceEvents | Where-Object { $_ -ceq 'setup-UpgradeReports' }).Count | Should Be 0
        [IO.File]::ReadAllText((Join-Path $root 'runtime/documents/original.pdf')) | Should Be 'original retained bytes'
    }
    It 'reuses a verified unused database preparation without invoking another boot command' {
        $saved=New-MaintenanceNativeFixture 'PrepareDatabaseBoot';$script:maintenanceUnused=$saved.requestId
        $null=Invoke-CompanionReportMaintenance 'Upgrade' '192.0.2.98' ('B'*64) @('retained-report-journal') $command ('a'*64) ('b'*64) $journal
        @($script:maintenanceEvents | Where-Object { $_ -ceq 'setup-PrepareDatabaseBoot' }).Count | Should Be 0
        $script:maintenanceGateway.preparations.database | Should Be $saved.requestId
    }
    It 'uses the current verified refresh owner without claiming old update journals after rebind' {
        New-MaintenanceSelectionFixture
        Write-PilotNewJson (Join-Path $root 'admin/source-schedule/current.json') @{unused='fixture'}
        [IO.File]::WriteAllText((Join-Path $root 'admin/source-schedule/enrollment.json'),'{"manifestSha256":"'+('B'*64)+'"}')
        $script:maintenanceExpectedPrevious='B'*64
        Mock Read-CompanionScheduleRebindChain { & $script:maintenanceRealRebindChain $Owner $PreviousSha256 $Journals }
        (Invoke-CompanionReportMaintenance 'Reconcile' '192.0.2.98' ('B'*64) @() $command ('a'*64) ('b'*64) $journal).disabledVerified | Should Be $true
    }
    It 'contains uncertain lifetime or native evidence without a second schema invocation: <fault>' -TestCases @(
        @{fault='prepare'},@{fault='start'},@{fault='schema'},@{fault='native-cleanup'},@{fault='schema-cleanup'},@{fault='containment'}
    ) {
        param($fault)
        $script:maintenanceFault=$fault
        { Invoke-CompanionReportMaintenance 'Upgrade' '192.0.2.98' ('B'*64) @('retained-report-journal') $command ('a'*64) ('b'*64) $journal } | Should Throw
        $directory=Join-Path $root ('admin/report-maintenance/'+$journal)
        (Test-Path -LiteralPath (Join-Path $directory 'intent.json')) | Should Be $true
        (Test-Path -LiteralPath (Join-Path $directory 'containment.json')) | Should Be $true
        (Test-Path -LiteralPath (Join-Path $directory 'complete.json')) | Should Be $false
        @($script:maintenanceEvents | Where-Object { $_ -ceq 'containment' }).Count | Should Be 1
        @($script:maintenanceEvents | Where-Object { $_ -ceq 'setup-UpgradeReports' }).Count | Should BeLessThan 2
        $expectedPhase=switch -CaseSensitive ($fault){'prepare' {'database-preparation'} 'native-cleanup' {'database-preparation'} 'start' {'database-start'} 'schema' {'schema-maintenance'} 'schema-cleanup' {'schema-maintenance'} 'containment' {$null}}
        (Read-PilotJson (Join-Path $directory 'containment.json')).failedPhase | Should Be $expectedPhase
        $expectedSchemaCalls=if($fault -cin @('schema','schema-cleanup','containment')){1}else{0}
        @($script:maintenanceEvents | Where-Object { $_ -ceq 'setup-UpgradeReports' }).Count | Should Be $expectedSchemaCalls
        $script:maintenanceRunning | Should Be $false
        $eventsBefore=$script:maintenanceEvents.Count;$script:maintenanceFault=''
        { Invoke-CompanionReportMaintenance 'Upgrade' '192.0.2.98' ('B'*64) @('retained-report-journal') $command ('a'*64) ('b'*64) $journal } | Should Throw
        $script:maintenanceEvents.Count | Should Be $eventsBefore
    }
    It 'rejects changed authority or active refresh before any controller intent: <fault>' -TestCases @(
        @{fault='enabled'},@{fault='running'},@{fault='pending'},@{fault='lineage'},@{fault='selection'},@{fault='unclaimed-reconcile'},@{fault='retained-work'}
    ) {
        param($fault)
        $mode='Upgrade'
        switch -CaseSensitive ($fault){
            'enabled' {$script:maintenanceRefreshEnabled=$true}
            'running' {$script:maintenanceRefreshRunning=1}
            'pending' {$script:maintenancePending=$true}
            'lineage' {$script:maintenanceExpectedPrevious='F'*64}
            'selection' {Write-PilotNewJson (Join-Path $root 'admin/report-upgrade.json') @{schema='unrelated'}}
            'unclaimed-reconcile' {$mode='Reconcile'}
            'retained-work' {New-Item -ItemType Directory -Path (Join-Path $root 'runtime/documents') | Out-Null;[IO.File]::WriteAllText((Join-Path $root 'runtime/documents/unknown'),'retain')}
        }
        { Invoke-CompanionReportMaintenance $mode '192.0.2.98' ('B'*64) @('retained-report-journal') $command ('a'*64) ('b'*64) $journal } | Should Throw
        (Test-Path -LiteralPath (Join-Path $root ('admin/report-maintenance/'+$journal))) | Should Be $false
        $script:maintenanceEvents.Count | Should Be 0
    }
}
