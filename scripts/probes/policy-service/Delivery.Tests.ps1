# Real archive/launcher/file-lock tests with inert payloads; no host installation.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','PilotLauncher.ps1','Build-PilotPackage.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot delivery syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Complete offline delivery package' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $bundle=Join-Path $fixture 'bundle'; $output=Join-Path $fixture 'delivery'
        New-Item -ItemType Directory -Path $bundle -Force | Out-Null
        $members=@('worker/PilotServiceWorker.exe','report-worker/PilotReportWorker.exe','enrollment/PilotBackendEnrollment.exe',
            'service/Pcmrp.PilotService.exe','database-service/Pcmrp.PilotDatabase.exe','report-host/Pcmrp.ReportHost.exe',
            'setup-host/Pcmrp.PilotSetup.exe','site/bin/Pcmrp.BridgeProof.dll','postgres/bin/pg_ctl.exe','postgres/bin/initdb.exe','postgres/bin/postgres.exe')
        $files=@(foreach ($name in $members) {
            $path=Join-Path $bundle ('payload/'+$name)
            New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($path)) -Force | Out-Null
            [IO.File]::WriteAllText($path,'inert test bytes')
            @{path=$name;bytes=16;sha256=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash}
        })
        Write-PilotNewJson (Join-Path $bundle 'payload-manifest.json') @{schema='pilot-payload-1';synthetic=$true;stage='inputs-only';files=$files}
        $pin=(Get-FileHash -LiteralPath (Join-Path $bundle 'payload-manifest.json') -Algorithm SHA256).Hash
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path | Out-Null }
        Mock Assert-PilotDescriptor {}
    }
    It 'creates a syntactically valid pinned launcher and a complete stageable archive' {
        $receipt=New-PilotHostPackage $bundle $pin $output $PSScriptRoot
        $receipt.files | Should Be 11
        $path=Join-Path $output 'SetUpPolicyPilot.ps1'
        (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash | Should Be $receipt.launcherSha256
        $text=Get-Content -LiteralPath $path -Raw
        $text.Contains($receipt.archive.archiveSha256) | Should Be $true
        $text.Contains($receipt.archive.controls['HostSecurity.ps1']) | Should Be $true
        $tokens=$null; $errors=$null
        $null=[Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$errors)
        $errors.Count | Should Be 0
        $base=Join-Path $fixture 'protected-fixture'
        $null=New-PilotStage (Join-Path $output 'PilotHost.zip') $base $receipt.archive
        $content=Read-PilotStage $base $receipt.archive $true
        (Get-FileHash -LiteralPath (Join-Path $content 'Set-UpPilotHost.ps1')).Hash | Should Be $receipt.archive.controls['Set-UpPilotHost.ps1']
    }
    It 'rejects changed bundle bytes before creating a delivery directory' {
        [IO.File]::AppendAllText((Join-Path $bundle 'payload/service/Pcmrp.PilotService.exe'),'changed')
        { New-PilotHostPackage $bundle $pin $output $PSScriptRoot } | Should Throw 'file differs'
        Test-Path -LiteralPath $output | Should Be $false
    }
    It 'stages new correction controls through Disable before Start and principal inspection' {
        # Exercise real archive assembly, extraction and launcher dispatch. Only
        # privileged admission and host operations are substituted with inert fixtures.
        $sources=Join-Path $fixture 'controls'
        New-Item -ItemType Directory -Path $sources | Out-Null
        foreach ($name in @('HostPackage.ps1','PilotLauncher.ps1')) {
            Copy-Item -LiteralPath (Join-Path $PSScriptRoot $name) -Destination (Join-Path $sources $name)
        }
        foreach ($name in @('HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1')) {
            [IO.File]::WriteAllText((Join-Path $sources $name),'# inert host fixture')
        }
        [IO.File]::WriteAllText((Join-Path $sources 'Set-UpPilotHost.ps1'),@'
function Invoke-PilotHostOperation($Root,$Content,$Manifest,$Mode) {
    $script:correctionOperations+=$Mode
    return @{operationSucceeded=$true;disabledVerified=($Mode -ceq 'Disable');mode=$Mode}
}
'@)
        $receipt=New-PilotHostPackage $bundle $pin $output $sources
        $script:correctionBase=Join-Path $fixture 'packages'
        $script:correctionRoot=Join-Path $fixture 'installed'
        New-Item -ItemType Directory -Path $script:correctionBase,$script:correctionRoot | Out-Null
        Write-PilotNewJson (Join-Path $script:correctionBase 'ownership.json') @{schema='pilot-package-base-1';path=$script:correctionBase}
        $retained=Join-Path $script:correctionRoot 'retained.txt'
        [IO.File]::WriteAllText($retained,'existing installation fixture')
        $retainedHash=(Get-FileHash -LiteralPath $retained).Hash
        $script:correctionOperations=@()
        Mock Assert-PilotAdministrator {}
        Mock Assert-PilotAssignedAddress {}
        Mock Get-PilotHostLocations { @{packages=$script:correctionBase;root=$script:correctionRoot} }
        $archive=Join-Path $output 'PilotHost.zip'
        $stage=Join-Path $script:correctionBase $receipt.archive.archiveSha256

        # The originally supplied Start-first sequence must fail before host dispatch.
        { Invoke-PilotLauncher 'Start' '10.211.89.98' '' '' $archive $receipt.archive } | Should Throw $receipt.archive.archiveSha256
        $script:correctionOperations.Count | Should Be 0
        Test-Path -LiteralPath $stage | Should Be $false

        $disabled=Invoke-PilotLauncher 'Disable' '10.211.89.98' '' '' $archive $receipt.archive
        $disabled.disabledVerified | Should Be $true
        Test-Path -LiteralPath (Join-Path $stage 'complete.json') | Should Be $true
        $started=Invoke-PilotLauncher 'Start' '10.211.89.98' '' '' $archive $receipt.archive
        $started.operationSucceeded | Should Be $true
        $read=Invoke-PilotLauncher 'ReadPrincipal' '10.211.89.98' '' '' $archive $receipt.archive
        $read.operationSucceeded | Should Be $true
        ($script:correctionOperations -join ',') | Should Be 'Disable,Start,ReadPrincipal'
        (Get-FileHash -LiteralPath $retained).Hash | Should Be $retainedHash
        @(Get-ChildItem -LiteralPath $script:correctionRoot).Count | Should Be 1
    }
    It 'never replaces an existing delivery directory or writes inside an input' {
        New-Item -ItemType Directory -Path $output | Out-Null
        { New-PilotHostPackage $bundle $pin $output $PSScriptRoot } | Should Throw 'already exists'
        { New-PilotHostPackage $bundle $pin (Join-Path $bundle 'nested') $PSScriptRoot } | Should Throw 'overlap'
    }
}

Describe 'Exclusive host mutation handle' {
    BeforeEach {
        $base=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $base | Out-Null
        Write-PilotNewJson (Join-Path $base 'ownership.json') @{schema='pilot-package-base-1';path=$base}
        Mock Assert-PilotDescriptor {}
    }
    It 'blocks concurrent mutation and releases the existing lock file on disposal' {
        $first=Open-PilotOperationLock $base
        try { { Open-PilotOperationLock $base } | Should Throw } finally { $first.Dispose() }
        $second=Open-PilotOperationLock $base
        $second.Dispose()
        Test-Path -LiteralPath (Join-Path $base 'operation.lock') | Should Be $true
    }
    It 'refuses an aliased existing lock before acquiring it' {
        $path=Join-Path $base 'operation.lock'
        [IO.File]::WriteAllText($path,'')
        New-Item -ItemType HardLink -Path (Join-Path $base 'alias') -Target $path | Out-Null
        { Open-PilotOperationLock $base } | Should Throw 'unaliased'
    }
}

Describe 'Pinned launcher admission' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $script:launcherContent=Join-Path $fixture 'content'
        New-Item -ItemType Directory -Path $script:launcherContent -Force | Out-Null
        foreach ($name in @('HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1')) { [IO.File]::WriteAllText((Join-Path $script:launcherContent $name),'# inert fixture') }
        [IO.File]::WriteAllText((Join-Path $script:launcherContent 'Set-UpPilotHost.ps1'),@'
function Invoke-PilotHostOperation($Root,$Content,$Manifest,$Mode,$Address,$Client,$AllowedSid,$Revision,$Role,$Enabled,$StockroomSid) {
    $script:launcherEvents+='operation-'+$Mode
    if ($script:launcherFailure -eq 'operation') { throw 'synthetic operation failure' }
    return @{mode=$Mode;root=$Root;revision=$Revision;role=$Role;enabled=$Enabled;allowedSid=$AllowedSid;stockroomSid=$StockroomSid}
}
'@)
        $pins=@{archiveSha256=('A'*64);archiveBytes=100;controls=@{}}
        foreach ($name in (Get-PilotControlNames)) { $pins.controls[$name]='B'*64 }
        $script:launcherEvents=@(); $script:launcherFailure=''; $script:launcherDisposed=$false
        $script:launcherRoot=Join-Path $fixture 'root'; $script:launcherBase=Join-Path $fixture 'packages'
        $script:launcherLock=[pscustomobject]@{}
        $script:launcherLock | Add-Member ScriptMethod Dispose { $script:launcherDisposed=$true }
        Mock Assert-PilotAdministrator { $script:launcherEvents+='administrator' }
        Mock Assert-PilotAssignedAddress { $script:launcherEvents+='host'; if ($script:launcherFailure -eq 'host') { throw 'address is not assigned' } }
        Mock Get-PilotHostLocations { @{packages=$script:launcherBase;root=$script:launcherRoot} }
        Mock New-PilotStage { $script:launcherEvents+='stage' }
        Mock Read-PilotStage {
            $script:launcherEvents+=('verify-'+$VerifyPayload)
            if ($script:launcherFailure -eq 'controls') { throw 'damaged controls' }
            $script:launcherContent
        }
        Mock Open-PilotOperationLock { $script:launcherEvents+='lock'; $script:launcherLock }
    }
    It 'verifies complete staged inputs before executing Install under the mutation lock' {
        $result=Invoke-PilotLauncher 'Install' '10.211.89.98' '10.211.89.40' 'S-1-5-21-1-2-3-1001' 'unused.zip' $pins
        $result.root | Should Be $script:launcherRoot
        ($script:launcherEvents -join ',') | Should Be 'administrator,host,stage,verify-True,lock,operation-Install'
        $script:launcherDisposed | Should Be $true
    }
    It 'preserves the two separate installation identities and rejects selection on later launches' {
        $admin='S-1-5-21-1-2-3-1001'; $stockroom='S-1-5-21-1-2-3-1002'
        $result=Invoke-PilotLauncher 'Install' '10.211.89.98' '10.211.89.40' $admin 'unused.zip' $pins -StockroomSid $stockroom
        $result.allowedSid | Should Be $admin
        $result.stockroomSid | Should Be $stockroom
        { Invoke-PilotLauncher 'Start' '10.211.89.98' '' '' '' $pins -StockroomSid $stockroom } | Should Throw 'initial installation'
        Assert-MockCalled Open-PilotOperationLock -Scope It -Exactly 1
    }
    It 'executes containment using verified controls without complete payload admission' {
        New-Item -ItemType Directory -Path (Join-Path $script:launcherBase $pins.archiveSha256) -Force | Out-Null
        $null=Invoke-PilotLauncher 'Disable' '10.211.89.98' '' '' '' $pins
        ($script:launcherEvents -join ',') | Should Be 'administrator,verify-False,lock,operation-Disable'
    }
    It 'holds the existing operation lock and verifies full inputs for principal reads and writes' {
        foreach ($mode in @('ReadPrincipal','ChangePrincipal')) {
            $script:launcherEvents=@(); $script:launcherDisposed=$false
            $result=Invoke-PilotLauncher $mode '10.211.89.98' '' '' '' $pins '2' 'Operator' 'false'
            ($script:launcherEvents -join ',') | Should Be ('administrator,host,verify-True,lock,operation-'+$mode)
            $result.revision | Should Be '2'; $result.role | Should Be 'Operator'; $result.enabled | Should Be 'false'
            $script:launcherDisposed | Should Be $true
        }
    }
    It 'stages a separately pinned correction before disabling an existing installation' {
        $null=Invoke-PilotLauncher 'Disable' '10.211.89.98' '' '' 'unused.zip' $pins
        ($script:launcherEvents -join ',') | Should Be 'administrator,host,stage,verify-False,lock,operation-Disable'
        Assert-MockCalled New-PilotStage -Scope It -Exactly 1
        $script:launcherDisposed | Should Be $true
    }
    It 'does not stage containment controls on the wrong host or execute a rejected archive' {
        $script:launcherFailure='host'
        { Invoke-PilotLauncher 'Disable' '10.211.89.99' '' '' 'unused.zip' $pins } | Should Throw 'not assigned'
        Assert-MockCalled New-PilotStage -Scope It -Exactly 0
        $script:launcherFailure=''
        Mock New-PilotStage { throw 'synthetic archive rejected' }
        { Invoke-PilotLauncher 'Disable' '10.211.89.98' '' '' 'unused.zip' $pins } | Should Throw 'archive rejected'
        Assert-MockCalled Open-PilotOperationLock -Scope It -Exactly 0
        ($script:launcherEvents -join ',') | Should Be 'administrator,host,administrator,host'
    }
    It 'stages separately pinned repair controls and requires full payload admission under the same lock' {
        $null=Invoke-PilotLauncher 'ResumeInitialDatabase' '10.211.89.98' '' '' 'unused.zip' $pins
        ($script:launcherEvents -join ',') | Should Be 'administrator,host,stage,verify-True,lock,operation-ResumeInitialDatabase'
        $script:launcherDisposed | Should Be $true
    }
    It 'verifies finalization controls and payload under the same host mutation lock' {
        $null=Invoke-PilotLauncher 'FinalizeEnrollment' '10.211.89.98' '' '' 'unused.zip' $pins
        ($script:launcherEvents -join ',') | Should Be 'administrator,host,stage,verify-True,lock,operation-FinalizeEnrollment'
        $script:launcherDisposed | Should Be $true
    }
    It 'keeps Status read-only without acquiring the mutation file' {
        $null=Invoke-PilotLauncher 'Status' '10.211.89.98' '' '' '' $pins
        ($script:launcherEvents -join ',') | Should Be 'administrator,verify-False,operation-Status'
    }
    It 'never loads controls when staging verification fails' {
        $script:launcherFailure='controls'
        { Invoke-PilotLauncher 'Start' '10.211.89.98' '' '' '' $pins } | Should Throw 'damaged controls'
        ($script:launcherEvents -join ',') | Should Be 'administrator,host,verify-True'
    }
    It 'rejects the wrong host before staging any package or creating a lock' {
        $script:launcherFailure='host'
        { Invoke-PilotLauncher 'Install' '10.211.89.99' '' '' '' $pins } | Should Throw 'not assigned'
        ($script:launcherEvents -join ',') | Should Be 'administrator,host'
    }
    It 'releases mutation ownership after an operation failure' {
        $script:launcherFailure='operation'
        { Invoke-PilotLauncher 'Disable' '10.211.89.98' '' '' '' $pins } | Should Throw 'operation failure'
        $script:launcherDisposed | Should Be $true
    }
}
