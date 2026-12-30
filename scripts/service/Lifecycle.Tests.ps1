# Real synthetic preparation/native receipts, mocked SCM/controller mutations.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostRuntime','HostSetup','HostLifecycle')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }
Add-Type -AssemblyName System.ServiceProcess
$script:realCompanionReady=${function:Read-CompanionReady}

function Write-LifecycleFixture([string]$Path,$Value) { [IO.File]::WriteAllText($Path,($Value | ConvertTo-Json -Depth 8 -Compress)) }
function New-PreparedFixture([string]$Profile, [string]$LibrarySha256='', [string]$DocumentSha256='', [string]$BookSha256='') {
    $spec=Get-CompanionServiceProfile $Profile
    $request=[guid]::NewGuid().ToString('N'); $boot=[guid]::NewGuid().ToString('N')
    $operation=if ($Profile -ceq 'app') { 'PrepareAppBoot' } else { 'PrepareDatabaseBoot' }
    $value=@{schema='companion-boot-prepared-1';instanceId=$enrollment[$Profile];profile=$Profile;previousBoot=$null;bootToken=$boot;files=@()}
    if ($Profile -ceq 'app') { $value.sourceInstanceId=$enrollment.source }
    if($LibrarySha256){$value.libraryConfigurationSha256=$LibrarySha256}
    if($DocumentSha256){$value.documentConfigurationSha256=$DocumentSha256}
    if($BookSha256){$value.bookChecklistConfigurationSha256=$BookSha256}
    $directory=Join-Path $root ('admin/operations/'+$request)
    $archive=Join-Path $root ('admin/boots/'+$Profile+'/initial')
    foreach ($path in @($directory,$archive)) { New-Item -ItemType Directory -Path $path -Force | Out-Null }
    Write-LifecycleFixture (Join-Path $directory 'operation.json') $value
    foreach ($name in @('preparation.json','complete.json')) { Write-LifecycleFixture (Join-Path $archive $name) $value }
    [IO.File]::WriteAllText((Join-Path $root ($spec.runtime+'/boot.id')),$boot)
    [IO.File]::WriteAllText((Join-Path $directory 'setup.launch'),'companion-setup-1')
    Write-LifecycleFixture (Join-Path $directory 'setup.result.json') @{schema='companion-setup-result-1';requestId=$request;operation=$operation;exitCode=0;jobEmpty=$true;forcedStop=$false;operationVerified=$true;operationSha256=(Get-FileHash -LiteralPath (Join-Path $directory 'operation.json')).Hash;observedAtUtc='2026-10-09T17:00:00Z'}
    return $request
}
function New-LibraryLifecycleFixture {
    $resource=[guid]::NewGuid().ToString('D')
    foreach($name in @('runtime/library/attempts','runtime/library/commands')){New-Item -ItemType Directory -Path (Join-Path $root $name) -Force|Out-Null}
    Write-LifecycleFixture (Join-Path $root 'backend/library.json') @{
        schema='companion-library-enrollment-1';instance_id=$enrollment.app;resource_id=$resource;drive_id='test-drive';folder_id='test-folder'
    }
    $path=Join-Path $root 'backend/library-worker.json'
    Write-LifecycleFixture $path @{schema='companion-library-worker-1';instance_id=$enrollment.app;resource_id=$resource;
        drive_id='test-drive';folder_id='test-folder';download_host='test.sharepoint.com';tenant_id=[guid]::NewGuid().ToString('D');
        application_id=[guid]::NewGuid().ToString('D');certificate_thumbprint=('A'*40);certificate_sha256=('b'*64);deadline_seconds=30}
    return (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()
}
function Set-TerminalFixture([string]$Profile) {
    $spec=Get-CompanionServiceProfile $Profile
    $boot=[guid]::NewGuid().ToString('N')
    foreach ($name in @('boot.id','supervisor.launch')) { [IO.File]::WriteAllText((Join-Path $root ($spec.runtime+'/'+$name)),$boot) }
    $value=@{schema=$spec.schema;instanceId=$enrollment[$Profile];bootToken=$boot;phase='stopped';jobEmpty=$true;forcedStop=$false;observedAtUtc='2026-10-09T17:00:00Z'}
    $value[$spec.exitField]=0
    if ($Profile -ceq 'app') { $value.sourceInstanceId=$enrollment.source }
    Write-LifecycleFixture (Join-Path $root ($spec.runtime+'/supervisor.json')) $value
    $script:services[$spec.name].ExitCode=0
}

Describe 'Companion private service lifecycle' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $enrollment=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}
        foreach ($name in @('admin/operations','admin/start-intents','database','backend','runtime/temp','runtime/views','database-runtime/temp')) {
            New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null
        }
        foreach ($item in @(@('admin/service.id','app'),@('admin/cluster.id','database'),@('admin/source-instance.id','source'),@('database/instance.id','database'),@('backend/instance.id','app'),@('backend/source-instance.id','source'))) {
            [IO.File]::WriteAllText((Join-Path $root $item[0]),$enrollment[$item[1]])
        }
        $script:services=@{}; $script:events=@(); $script:startFailure=$false; $script:stopFailure=$false; $script:dependencies=@()
        foreach ($profile in @('app','database')) {
            $spec=Get-CompanionServiceProfile $profile
            $script:services[$spec.name]=[pscustomobject]@{Name=$spec.name;PathName=('"'+(Join-Path $root $spec.executable)+'"');StartName=('NT SERVICE\'+$spec.name);State='Stopped';StartMode='Disabled';ProcessId=0;ExitCode=1077;ServiceSpecificExitCode=0}
        }
        Mock Get-CimInstance { $script:services[($Filter -replace "^Name='|'$",'')] }
        Mock Read-CompanionReady { & $script:realCompanionReady -Root $Root -Profile $Profile -Enrollment $Enrollment -CertificateSha256 $CertificateSha256 }
        Mock Assert-PilotDescriptor {}
        Mock Set-Service { $script:events+=('mode-'+$Name+'-'+$StartupType); $script:services[$Name].StartMode=$StartupType }
        Mock Stop-Service {
            $serviceName=@($Name)[0]
            $script:events+=('stop-'+$serviceName)
            if ($script:stopFailure -and $serviceName -ceq 'PCMRPCompanion') { throw 'synthetic stop failure' }
            $script:services[$serviceName].State='Stopped'; $script:services[$serviceName].ProcessId=0
        }
        Mock New-PilotServiceController {
            $value=[pscustomobject]@{Name=$Name;ServicesDependedOn=$script:dependencies}
            $value | Add-Member ScriptMethod Start {
                $script:events+=('start-'+$this.Name)
                if ($script:startFailure) { throw 'synthetic start failure' }
                $script:services[$this.Name].State='Running'; $script:services[$this.Name].ProcessId=123
            }
            $value | Add-Member ScriptMethod WaitForStatus { param($status,$timeout) $script:events+=('wait-'+$this.Name+'-'+$status) }
            $value | Add-Member ScriptMethod Dispose { $script:events+=('dispose-'+$this.Name) }
            return $value
        }
    }
    It 'distinguishes never-started from a verified unused preparation for <profile>' -TestCases @(@{profile='app'},@{profile='database'}) {
        param($profile)
        (Read-CompanionStoppedState $root $profile $enrollment).kind | Should Be 'never-started'
        $request=New-PreparedFixture $profile
        (Read-CompanionStoppedState $root $profile $enrollment $request).kind | Should Be 'prepared-unused'
        { Read-CompanionStoppedState $root $profile $enrollment } | Should Throw
        Assert-MockCalled Set-Service -Scope It -Exactly 0
        Assert-MockCalled Stop-Service -Scope It -Exactly 0
    }
    It 'admits an initialized library workspace only with its native prepared binding' {
        $digest=New-LibraryLifecycleFixture
        $request=New-PreparedFixture 'app' $digest
        (Read-CompanionUnusedBoot $root 'app' $enrollment $request).libraryConfigurationSha256 | Should Be $digest
        (Test-Path -LiteralPath (Join-Path $root 'runtime/library/attempts')) | Should Be $true
        Assert-MockCalled Set-Service -Scope It -Exactly 0
    }
    It 'admits Report work only with its unchanged native boot binding' {
        $work=Join-Path $root 'runtime/documents'
        New-Item -ItemType Directory -Path $work | Out-Null
        $config=Join-Path $root 'backend/document-worker.json'
        Write-LifecycleFixture $config @{schema='companion-document-worker-1';instance_id=$enrollment.app}
        $digest=(Get-FileHash -LiteralPath $config).Hash.ToLowerInvariant()
        $request=New-PreparedFixture 'app' '' $digest
        (Read-CompanionUnusedBoot $root 'app' $enrollment $request).documentConfigurationSha256 | Should Be $digest
        [IO.File]::AppendAllText($config,' ')
        { Read-CompanionUnusedBoot $root 'app' $enrollment $request } | Should Throw 'configuration changed'
        Assert-MockCalled Set-Service -Scope It -Exactly 0
    }
    It 'admits Book rendering only with its unchanged native boot binding' {
        New-Item -ItemType Directory -Path (Join-Path $root 'runtime/documents'),(Join-Path $root 'runtime/book-render') | Out-Null
        $document=Join-Path $root 'backend/document-worker.json'
        Write-LifecycleFixture $document @{schema='companion-document-worker-1';instance_id=$enrollment.app}
        $book=Join-Path $root 'backend/book-checklist.json'
        Write-LifecycleFixture $book @{schema='companion-book-checklist-1';instance_id=$enrollment.app;renderer_sha256=('a'*64)}
        $documentHash=(Get-FileHash -LiteralPath $document).Hash.ToLowerInvariant()
        $bookHash=(Get-FileHash -LiteralPath $book).Hash.ToLowerInvariant()
        $request=New-PreparedFixture 'app' '' $documentHash $bookHash
        (Read-CompanionUnusedBoot $root 'app' $enrollment $request).bookChecklistConfigurationSha256 | Should Be $bookHash
        [IO.File]::AppendAllText($book,' ')
        {Read-CompanionUnusedBoot $root 'app' $enrollment $request} | Should Throw 'checklist configuration changed'
        Assert-MockCalled Set-Service -Scope It -Exactly 0
    }
    It 'refuses retained Report attempts before a first lifetime' {
        New-Item -ItemType Directory -Path (Join-Path $root 'runtime/documents') | Out-Null
        Write-LifecycleFixture (Join-Path $root 'backend/document-worker.json') @{schema='companion-document-worker-1';instance_id=$enrollment.app}
        (Read-CompanionStoppedState $root 'app' $enrollment).kind | Should Be 'never-started'
        [IO.File]::WriteAllText((Join-Path $root 'runtime/documents/request.json'),'retain')
        { Read-CompanionStoppedState $root 'app' $enrollment } | Should Throw 'retained work'
    }
    It 'rejects absent, wrong or changed Report enrollment before start: <fault>' -TestCases @(
        @{fault='unenrolled'},@{fault='wrong-instance'},@{fault='missing-binding'},@{fault='initial-work'}
    ) {
        param($fault)
        New-Item -ItemType Directory -Path (Join-Path $root 'runtime/documents') | Out-Null
        $config=Join-Path $root 'backend/document-worker.json'
        Write-LifecycleFixture $config @{schema='companion-document-worker-1';instance_id=$enrollment.app}
        $digest=(Get-FileHash -LiteralPath $config).Hash.ToLowerInvariant()
        if($fault -ceq 'missing-binding'){$digest=''}
        $request=New-PreparedFixture 'app' '' $digest
        if($fault -ceq 'unenrolled'){Remove-Item -LiteralPath $config}
        if($fault -ceq 'wrong-instance'){Write-LifecycleFixture $config @{schema='companion-document-worker-1';instance_id=[guid]::NewGuid().ToString('D')}}
        if($fault -ceq 'initial-work'){[IO.File]::WriteAllText((Join-Path $root 'runtime/documents/original.pdf'),'retain')}
        { Read-CompanionUnusedBoot $root 'app' $enrollment $request } | Should Throw
        $script:events.Count | Should Be 0
    }
    It 'permits only empty enrolled library work before the first service lifetime' {
        $null=New-LibraryLifecycleFixture
        (Read-CompanionStoppedState $root 'app' $enrollment).kind | Should Be 'never-started'
        [IO.File]::WriteAllText((Join-Path $root 'runtime/library/pending.json'),'retain')
        { Read-CompanionStoppedState $root 'app' $enrollment } | Should Throw 'retained work'
        Assert-MockCalled Set-Service -Scope It -Exactly 0
    }
    It 'refuses changed, missing or unexplained prepared library state: <fault>' -TestCases @(
        @{fault='changed-config'},@{fault='missing-binding'},@{fault='unknown'},@{fault='initial-pending'}
    ) {
        param($fault)
        $digest=New-LibraryLifecycleFixture
        $request=New-PreparedFixture 'app' $(if($fault -eq 'missing-binding'){''}else{$digest})
        switch($fault){
            'changed-config' {[IO.File]::AppendAllText((Join-Path $root 'backend/library-worker.json'),' ')}
            'unknown' {[IO.File]::WriteAllText((Join-Path $root 'runtime/library/unknown'),'preserve')}
            'initial-pending' {[IO.File]::WriteAllText((Join-Path $root 'runtime/library/pending.json'),'preserve')}
        }
        { Read-CompanionUnusedBoot $root 'app' $enrollment $request } | Should Throw
        Assert-MockCalled Set-Service -Scope It -Exactly 0
    }
    It 'never infers cleanup from missing receipts after <fault>' -TestCases @(@{fault='start-intent'},@{fault='boot'},@{fault='history'},@{fault='SCM-exit'},@{fault='PID'},@{fault='temporary'},@{fault='ready'}) {
        param($fault)
        switch ($fault) {
            'start-intent' { [IO.File]::WriteAllText((Join-Path $root 'admin/start-intents/app-old.json'),'{}') }
            'boot' { [IO.File]::WriteAllText((Join-Path $root 'runtime/boot.id'),'a'*32) }
            'history' { New-Item -ItemType Directory -Path (Join-Path $root 'admin/boots/app') -Force | Out-Null }
            'SCM-exit' { $script:services.PCMRPCompanion.ExitCode=0 }
            'PID' { $script:services.PCMRPCompanion.ProcessId=123 }
            'temporary' { [IO.File]::WriteAllText((Join-Path $root 'runtime/temp/work'),'retained') }
            'ready' { [IO.File]::WriteAllText((Join-Path $root 'runtime/ready.json'),'{}') }
        }
        { Read-CompanionStoppedState $root 'app' $enrollment } | Should Throw
    }
    It 'requires exact unused boot archive, receipt and membership: <fault>' -TestCases @(
        @{fault='complete'},@{fault='preparation'},@{fault='operation'},@{fault='boot'},@{fault='launch'},@{fault='start-intent'},@{fault='views'},@{fault='identity'}
    ) {
        param($fault)
        $request=New-PreparedFixture 'app'
        $boot=Read-PilotText (Join-Path $root 'runtime/boot.id') 32
        switch ($fault) {
            'complete' { [IO.File]::WriteAllText((Join-Path $root 'admin/boots/app/initial/complete.json'),'{}') }
            'preparation' { [IO.File]::WriteAllText((Join-Path $root 'admin/boots/app/initial/preparation.json'),'{}') }
            'operation' { [IO.File]::WriteAllText((Join-Path $root ('admin/operations/'+$request+'/operation.json')),'{}') }
            'boot' { [IO.File]::WriteAllText((Join-Path $root 'runtime/boot.id'),'a'*32) }
            'launch' { [IO.File]::WriteAllText((Join-Path $root 'runtime/supervisor.launch'),$boot) }
            'start-intent' { [IO.File]::WriteAllText((Join-Path $root ('admin/start-intents/app-'+$boot+'.json')),'{}') }
            'views' { [IO.File]::WriteAllText((Join-Path $root 'runtime/views/stray'),'retained') }
            'identity' { $enrollment.source=[guid]::NewGuid().ToString('D') }
        }
        { Read-CompanionUnusedBoot $root 'app' $enrollment $request } | Should Throw
    }
    It 'retains native terminal detail and rejects missing terminal cleanup' {
        Set-TerminalFixture 'app'
        (Read-CompanionStoppedState $root 'app' $enrollment).terminal.jobEmpty | Should Be $true
        Remove-Item -LiteralPath (Join-Path $root 'runtime/supervisor.json')
        { Read-CompanionStoppedState $root 'app' $enrollment } | Should Throw
    }
    It 'creates a single start intent before SCM changes and then verifies readiness: <profile>' -TestCases @(@{profile='app'},@{profile='database'}) {
        param($profile)
        $request=New-PreparedFixture $profile
        Mock Read-CompanionReady { $script:events+=('ready-'+$Profile); @{ready=$true} }
        $result=Start-CompanionPrivateService $root $profile $enrollment $request ('A'*64)
        $result.ready | Should Be $true
        $spec=Get-CompanionServiceProfile $profile
        $boot=Read-PilotText (Join-Path $root ($spec.runtime+'/boot.id')) 32
        $intent=Read-PilotRuntimeJson (Join-Path $root ('admin/start-intents/'+$profile+'-'+$boot+'.json'))
        $intent.preparationRequest | Should Be $request
        $intent.sourceInstanceId | Should Be $enrollment.source
        $script:services[$spec.name].StartMode | Should Be 'Manual'
        $script:services[$spec.name].State | Should Be 'Running'
        { Start-CompanionPrivateService $root $profile $enrollment $request ('A'*64) } | Should Throw
        Assert-MockCalled Set-Service -Scope It -Exactly 1
    }
    It 'refuses startup dependencies, absent database readiness and bad certificate before start' {
        $request=New-PreparedFixture 'app'
        { Start-CompanionPrivateService $root 'app' $enrollment $request '' } | Should Throw
        { Start-CompanionPrivateService $root 'app' $enrollment $request ('A'*64) } | Should Throw
        Mock Read-CompanionReady { @{ready=$true} }
        $script:dependencies=@('unrelated-service')
        { Start-CompanionPrivateService $root 'app' $enrollment $request ('A'*64) } | Should Throw 'dependencies'
        @(Get-ChildItem -LiteralPath (Join-Path $root 'admin/start-intents')).Count | Should Be 0
        Assert-MockCalled Set-Service -Scope It -Exactly 0
    }
    It 'retains uncertain start intent and refuses blind retry even after SCM returns stopped' {
        $request=New-PreparedFixture 'database'
        $script:startFailure=$true
        { Start-CompanionPrivateService $root 'database' $enrollment $request } | Should Throw 'start failure'
        $script:services.PCMRPCompanionDatabase.StartMode='Disabled'
        { Start-CompanionPrivateService $root 'database' $enrollment $request } | Should Throw 'start attempt'
        { Read-CompanionStoppedState $root 'database' $enrollment $request } | Should Throw 'start attempt'
        Assert-MockCalled Set-Service -Scope It -Exactly 1
    }
    It 'stops app before database with exact native receipts, retaining all cleanup failures' {
        foreach ($profile in @('app','database')) {
            Set-TerminalFixture $profile
            $spec=Get-CompanionServiceProfile $profile
            $script:services[$spec.name].State='Running'; $script:services[$spec.name].ProcessId=123
        }
        $result=Disable-CompanionRuntime $root $enrollment
        if (-not $result.verified) { throw ($result.errors | ConvertTo-Json -Compress) }
        $result.verified | Should Be $true
        ($script:events | Where-Object { $_ -like 'stop-*' }) | Should Be @('stop-PCMRPCompanion','stop-PCMRPCompanionDatabase')
        Assert-MockCalled Stop-Service -Scope It -Exactly 2 -ParameterFilter { $NoWait -and -not $Force }
        $script:services.PCMRPCompanion.State='Running'; $script:services.PCMRPCompanion.ProcessId=123
        $script:stopFailure=$true
        $result=Disable-CompanionRuntime $root $enrollment
        $result.verified | Should Be $false
        $result.errors.Count | Should Be 2
        $result.receipts.ContainsKey('database') | Should Be $true
    }
    It 'never controls an unowned service while still attempting the owned peer' {
        $script:services.PCMRPCompanion.StartName='LocalSystem'
        $result=Disable-CompanionRuntime $root $enrollment
        $result.verified | Should Be $false
        $result.errors[0].stage | Should Be 'ownership'
        Assert-MockCalled Set-Service -Scope It -Exactly 0 -ParameterFilter { $Name -ceq 'PCMRPCompanion' }
        Assert-MockCalled Set-Service -Scope It -Exactly 1 -ParameterFilter { $Name -ceq 'PCMRPCompanionDatabase' }
    }
}
