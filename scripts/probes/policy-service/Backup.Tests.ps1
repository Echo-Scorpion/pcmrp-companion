# No host mutation: the controller is exercised through fixed inert boundaries.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','Set-UpPilotHost.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot backup syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Database-only backup lifetime admission' {
    BeforeEach {
        Mock Get-PilotOwnedService { @{State='Stopped';StartMode='Disabled'} }
        Mock Read-PilotReady { @{deadlineTick=1000000} }
        Mock Get-PilotUptime { 1000 }
        Mock Read-PilotCleanup { @{jobEmpty=$true} }
    }
    It 'requires a stopped app, its cleanup and eighty seconds of database lifetime' {
        Assert-PilotSetupState $TestDrive 'ExportBackup' ([guid]::NewGuid().ToString('D'))
        Assert-MockCalled Read-PilotReady -Scope It -Exactly 1 -ParameterFilter { $Profile -ceq 'database' }
        Assert-MockCalled Read-PilotCleanup -Scope It -Exactly 1 -ParameterFilter { $Profile -ceq 'app' }
        Mock Read-PilotReady { @{deadlineTick=80000} }
        { Assert-PilotSetupState $TestDrive 'ExportBackup' ([guid]::NewGuid().ToString('D')) } | Should Throw 'deadline'
    }
    It 'rejects a live app or uncertain app cleanup' {
        Mock Get-PilotOwnedService { @{State='Running';StartMode='Manual'} }
        { Assert-PilotSetupState $TestDrive 'ExportBackup' ([guid]::NewGuid().ToString('D')) } | Should Throw 'stopped'
        Mock Get-PilotOwnedService { @{State='Stopped';StartMode='Disabled'} }
        Mock Read-PilotCleanup { throw 'uncertain app job' }
        { Assert-PilotSetupState $TestDrive 'ExportBackup' ([guid]::NewGuid().ToString('D')) } | Should Throw 'uncertain'
    }
}

Describe 'Protected export orchestration and independent cleanup' {
    BeforeEach {
        $script:backupEvents=@(); $script:backupFault=''
        $script:backupOwner=@{phase='disabled';instanceId=([guid]::NewGuid().ToString('D'));packageIdentity=('A'*64);
            identities=@{app='S-1-5-80-1-2-3-4-5';database='S-1-5-80-2-2-3-4-5';pool='S-1-5-82-1-2-3-4-5'}}
        Mock Assert-PilotAdministrator {}
        Mock Read-PilotHostState { $script:backupOwner }
        Mock Assert-PilotHostPrerequisites { $script:backupEvents+='prerequisites' }
        Mock Assert-PilotDisabledHost { $script:backupEvents+='disabled'; if ($script:backupFault -eq 'disabled') { throw 'not disabled' } }
        Mock Read-PilotPayload { $script:backupEvents+='payload'; @{files=@(@{path='setup-host/Pcmrp.PilotSetup.exe';sha256=('A'*64)})} }
        Mock Assert-PilotHostEnrollment { $script:backupEvents+='enrollment'; if ($script:backupFault -eq 'enrollment') { throw 'changed enrollment' } }
        Mock Read-PilotCleanup {
            $script:backupEvents+=('cleanup-read-'+$Profile)
            if ($script:backupFault -eq ('prior-'+$Profile)) { throw 'prior cleanup missing' }
        }
        Mock Invoke-PilotSetup {
            $script:backupEvents+=$Operation
            if ($script:backupFault -eq $Operation) { throw 'injected native failure' }
            @{requestId=('c'*32);exitCode=0;jobEmpty=$true;forcedStop=$false}
        }
        Mock Set-PilotTreeAccess { $script:backupEvents+='permissions'; if ($script:backupFault -eq 'permissions') { throw 'permissions failure' } }
        Mock Start-PilotPrivateService {
            $script:backupEvents+=('start-'+$Profile)
            if ($Profile -cne 'database') { throw 'Backup must never start the app' }
            if ($script:backupFault -eq 'start') { throw 'database startup failure' }
        }
        Mock Read-PilotRuntimeJson {
            if ($script:backupFault -eq 'result') { throw 'missing export result' }
            [pscustomobject]@{schema='pilot-backup-export-1';synthetic=$true;instanceId=$script:backupOwner.instanceId;
                requestId=('c'*32);packageIdentity=('A'*64);manifestSha256=('D'*64);archiveSha256=('E'*64)}
        }
        Mock Assert-PilotSingleFile { if ($script:backupFault -eq 'archive') { throw 'linked archive' } }
        Mock Disable-PilotHost { $script:backupEvents+='disable'; @{verified=($script:backupFault -ne 'cleanup');errors=@()} }
        Mock Save-PilotHostState { $script:backupEvents+='save'; if ($script:backupFault -eq 'save') { throw 'state write failure' } }
        Mock Read-PilotHostStatus { @{disabledVerified=($script:backupFault -ne 'cleanup');existingLayoutUnchanged=$true} }
        Mock Start-PilotHost { throw 'Backup must never activate the application' }
        Mock Start-PilotIis { throw 'Backup must never publish an endpoint' }
    }
    It 'validates disabled enrollment and starts only the database before one export and cleanup' {
        $result=Invoke-PilotHostOperation $TestDrive $TestDrive ('A'*64) 'ExportBackup' '10.211.89.98'
        $result.operationSucceeded | Should Be $true
        $result.archive.manifestSha256 | Should Be ('D'*64)
        ($script:backupEvents -join ',') | Should Be 'prerequisites,disabled,payload,enrollment,disabled,cleanup-read-app,cleanup-read-database,PrepareDatabaseBoot,permissions,start-database,ExportBackup,disable,save'
        $script:backupOwner.phase | Should Be 'disabled'
    }
    It 'refuses ready hosts, changed enrollment and missing prior receipts without a new boot' {
        $script:backupOwner.phase='ready'
        { Invoke-PilotHostOperation $TestDrive $TestDrive ('A'*64) 'ExportBackup' '10.211.89.98' } | Should Throw 'disabled ownership'
        $script:backupOwner.phase='disabled'
        foreach ($fault in @('disabled','enrollment','prior-app','prior-database')) {
            $script:backupFault=$fault
            { Invoke-PilotHostOperation $TestDrive $TestDrive ('A'*64) 'ExportBackup' '10.211.89.98' } | Should Throw
        }
        Assert-MockCalled Invoke-PilotSetup -Scope It -Exactly 0
        Assert-MockCalled Start-PilotPrivateService -Scope It -Exactly 0
    }
    It 'attempts cleanup after each partial operation failure without retry or implicit recovery' {
        foreach ($fault in @('PrepareDatabaseBoot','permissions','start','ExportBackup','result','archive')) {
            $script:backupEvents=@(); $script:backupFault=$fault
            $result=Invoke-PilotHostOperation $TestDrive $TestDrive ('A'*64) 'ExportBackup' '10.211.89.98'
            $result.operationSucceeded | Should Be $false
            $result.cleanup.verified | Should Be $true
            $result.operationError | Should Not BeNullOrEmpty
            @($script:backupEvents | Where-Object { $_ -ceq 'disable' }).Count | Should Be 1
            @($script:backupEvents | Where-Object { $_ -ceq 'RecoverReport' }).Count | Should Be 0
        }
    }
    It 'retains successful archive evidence when cleanup or state publication fails' {
        foreach ($fault in @('cleanup','save')) {
            $script:backupOwner.phase='disabled'; $script:backupFault=$fault
            $result=Invoke-PilotHostOperation $TestDrive $TestDrive ('A'*64) 'ExportBackup' '10.211.89.98'
            $result.operationSucceeded | Should Be $false
            $result.archive.manifestSha256 | Should Be ('D'*64)
            $result.receipt.requestId | Should Be ('c'*32)
        }
    }
}
