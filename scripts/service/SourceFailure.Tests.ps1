# Real files, hashes, bounded membership, preservation and interruption claims.
# Installed admission/ACLs and preceding published-state validation are separately tested.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostRuntime','HostSourceRetention','HostAcquisition','HostSourceCycle','HostSourceObservation','HostSourceFailure')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }
Describe 'Preserved failed source acquisition' {
    BeforeEach {
        $base=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $root=Join-Path $base 'service';$captures=Join-Path $base 'reader/captures'
        $request=[guid]::NewGuid().ToString('N');$capture=[guid]::NewGuid().ToString('N');$prior=[guid]::NewGuid().ToString('N')
        $owner=@{root=$root;ids=@{app=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}}
        $cycle=Join-Path $root ('admin/source-cycles/'+$request)
        $acquisition=Join-Path $root ('admin/source-acquisitions/'+$request)
        $working=Join-Path $captures $capture
        foreach ($path in @($cycle,$acquisition,$working)) { $null=New-Item -ItemType Directory -Path $path -Force }
        $script:failureLock=Join-Path $captures 'reader.lock';[IO.File]::WriteAllText($script:failureLock,'')
        [IO.File]::WriteAllText((Join-Path $working 'PARTMAST.DBF'),'partial synthetic bytes')
        $script:failureStatePath=Join-Path $root 'admin/source-cycle-state.json'
        [IO.File]::WriteAllText($script:failureStatePath,'unchanged acknowledged state')
        $script:failurePrior=$prior
        $script:failurePending=Join-Path $root 'admin/source-cycle.pending.json'
        $intent=@{schema='companion-source-cycle-intent-1';instanceId=$owner.ids.app;sourceInstanceId=$owner.ids.source;
            requestId=$request;previousRequest=$prior;previousStateSha256=(Get-FileHash $script:failureStatePath).Hash.ToLowerInvariant();bootId=[guid]::NewGuid().ToString('D')}
        Write-PilotNewJson (Join-Path $cycle 'intent.json') $intent
        [IO.File]::Copy((Join-Path $cycle 'intent.json'),$script:failurePending)
        $script:failureReader=@{captures=$captures;configurationSha256=('a'*64);status=@{enabled=$false;running=0}}
        Write-PilotNewJson (Join-Path $acquisition 'intent.json') @{schema='companion-source-acquisition-1';instanceId=$owner.ids.app;
            sourceInstanceId=$owner.ids.source;requestId=$request;configurationSha256=('a'*64);before=@('reader.lock')}
        Write-PilotNewJson (Join-Path $acquisition 'failed.json') @{schema='companion-source-acquisition-failed-1';requestId=$request;captureError='Synthetic capture failed';cleanupError=$null}
        Write-PilotNewJson (Join-Path $acquisition 'reader-stopped.json') @{schema='companion-reader-stopped-1';sourceInstanceId=$owner.ids.source;requestId=$request;disabled=$true;running=0}
        Mock Read-CompanionSourceReader {$script:failureReader}
        Mock Open-CompanionReaderLock { [IO.FileStream]::new($script:failureLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None) }
        Mock Read-CompanionSourceCycleState {
            if (Test-Path -LiteralPath $script:failurePending) {
                if ((Get-FileHash $script:failurePending).Hash -cne $PendingClaimSha256) {throw 'Unfinished work'}
            }
            @{state=@{lastRequest=$script:failurePrior};sha256=(Get-FileHash $script:failureStatePath).Hash.ToLowerInvariant()}
        }
        Mock Assert-PilotTreeAccess {}
        Mock Assert-PilotDescriptor {}
        Mock Set-Acl {}
        Mock New-PilotDirectory { $null=New-Item -ItemType Directory -Path $Path -ErrorAction Stop }
        $archive=Join-Path $root ('admin/source-failures/'+$request)
    }
    It 'allows a later scheduled tick only after a verified, bounded capture failure: <case>' -TestCases @(
        @{case='concurrent-write'},@{case='sharing-violation'},@{case='wrong-stage'},@{case='wrong-user'},@{case='repeated'},@{case='unchanged-check-between-failures'},@{case='missing-diagnostic'}
    ) {
        param($case)
        $script:failureReader.configuration=@{sid='S-1-5-21-1-2-3-1001'}
        $diag=@{schema='pcmrp-source-failure-1';stage=40;errorType='IOException';errorCode=-2146232800;
            context=@{sid=$script:failureReader.configuration.sid;sessionId=0;logonType=4;elevated=$false};observedAtUtc=[DateTime]::UtcNow.ToString('o')}
        if ($case -eq 'sharing-violation') { $diag.errorCode=-2147024864 }
        if ($case -eq 'wrong-stage') { $diag.stage=30 }
        if ($case -eq 'wrong-user') { $diag.context.sid='other' }
        if ($case -ne 'missing-diagnostic') { Write-PilotNewJson (Join-Path $captures ('failure-'+[guid]::NewGuid().ToString('N')+'.json')) $diag }
        if ($case -in @('repeated','unchanged-check-between-failures')) {
            $now=[DateTime]::UtcNow
            if ($case -eq 'unchanged-check-between-failures') {
                Write-PilotNewJson (Join-Path $root 'admin/source-last-checked.json') @{
                    schema='companion-source-observation-1';instanceId=$owner.ids.app;sourceInstanceId=$owner.ids.source
                    requestId=[guid]::NewGuid().ToString('N');outcome='unchanged';generationId=('b'*64);cursor='3'
                    capturedAtUtc=$now.AddDays(-1).ToString('o');checkedAtUtc=$now.AddMinutes(-60).ToString('o')
                }
            }
            1..2|ForEach-Object {
                $id=[guid]::NewGuid().ToString('N')
                $dir=Join-Path $root ('admin/source-failures/'+$id)
                $null=New-Item -ItemType Directory -Path $dir -Force
                Write-PilotNewJson (Join-Path $dir 'complete.json') @{schema='companion-failed-acquisition-archived-1';requestId=$id;
                    previousStateSha256=$intent.previousStateSha256;observedAtUtc=$now.AddMinutes(-30 - 60*($_-1)).ToString('o')}
            }
        }
        if ($case -in @('concurrent-write','sharing-violation','unchanged-check-between-failures')) {
            (Archive-CompanionFailedAcquisition $owner $request -Scheduled).published | Should Be $false
            Test-Path -LiteralPath $script:failurePending | Should Be $false
        } else {
            { Archive-CompanionFailedAcquisition $owner $request -Scheduled } | Should Throw
            Test-Path -LiteralPath $script:failurePending | Should Be $true
        }
        (Get-FileHash -LiteralPath $script:failureStatePath).Hash.ToLowerInvariant() | Should Be $intent.previousStateSha256
    }
    It 'moves partial bytes to retained failure history and releases only the failed claim' {
        $before=(Get-FileHash -LiteralPath (Join-Path $working 'PARTMAST.DBF')).Hash
        $state=(Get-FileHash -LiteralPath $script:failureStatePath).Hash
        $result=Archive-CompanionFailedAcquisition $owner $request
        $result.archived | Should Be $true
        $result.published | Should Be $false
        Test-Path -LiteralPath $working | Should Be $false
        (Get-FileHash -LiteralPath (Join-Path $archive ($capture+'/PARTMAST.DBF'))).Hash | Should Be $before
        (Get-FileHash -LiteralPath $script:failureStatePath).Hash | Should Be $state
        Test-Path -LiteralPath $script:failurePending | Should Be $false
        Test-Path -LiteralPath (Join-Path $archive 'failed-claim.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $acquisition 'failed.json') | Should Be $true
        { Archive-CompanionFailedAcquisition $owner $request } | Should Throw
    }
    It 'preserves an empty partial directory or only a failure diagnostic: <kind>' -TestCases @(@{kind='empty'},@{kind='diagnostic'},@{kind='none'}) {
        param($kind)
        [IO.File]::Delete((Join-Path $working 'PARTMAST.DBF'))
        if ($kind -ne 'empty') { [IO.Directory]::Delete($working) }
        if ($kind -eq 'diagnostic') { [IO.File]::WriteAllText((Join-Path $captures ('failure-'+[guid]::NewGuid().ToString('N')+'.json')),'synthetic failure') }
        (Archive-CompanionFailedAcquisition $owner $request).archived | Should Be $true
    }
    It 'refuses changed or ambiguous acquisition evidence before moving bytes: <fault>' -TestCases @(
        @{fault='claim'},@{fault='state'},@{fault='cleanup'},@{fault='running'},@{fault='newCapture'},@{fault='completed'},
        @{fault='prepared'},@{fault='operation'},@{fault='publication'},@{fault='unexpected'},@{fault='directory'},@{fault='beforeMissing'},@{fault='configuration'}
    ) {
        param($fault)
        switch ($fault) {
            'claim' {[IO.File]::AppendAllText($script:failurePending,' ')}
            'state' {[IO.File]::AppendAllText($script:failureStatePath,' ')}
            'cleanup' {$file=Join-Path $acquisition 'failed.json';$value=Read-PilotJson $file;$value.cleanupError='unverified';[IO.File]::WriteAllText($file,($value|ConvertTo-Json))}
            'running' {$script:failureReader.status.running=1}
            'newCapture' {$null=New-Item -ItemType Directory -Path (Join-Path $captures ([guid]::NewGuid().ToString('N')))}
            'completed' {[IO.File]::WriteAllText((Join-Path $working 'complete.json'),'{}')}
            'prepared' {[IO.File]::WriteAllText((Join-Path $acquisition 'preparation-intent.json'),'{}')}
            'operation' {$null=New-Item -ItemType Directory -Path (Join-Path $root ('admin/operations/'+$request)) -Force}
            'publication' {$null=New-Item -ItemType Directory -Path (Join-Path $root ('admin/source-refresh/'+$request)) -Force}
            'unexpected' {[IO.File]::WriteAllText((Join-Path $working 'other.txt'),'unexpected')}
            'directory' {$null=New-Item -ItemType Directory -Path (Join-Path $working 'BOM.DBF')}
            'beforeMissing' {$file=Join-Path $acquisition 'intent.json';$value=Read-PilotJson $file;$value.before=@('reader.lock','missing');[IO.File]::WriteAllText($file,($value|ConvertTo-Json))}
            'configuration' {$script:failureReader.configurationSha256='b'*64}
        }
        { Archive-CompanionFailedAcquisition $owner $request } | Should Throw
        Test-Path -LiteralPath (Join-Path $working 'PARTMAST.DBF') | Should Be $true
        Test-Path -LiteralPath $script:failurePending | Should Be $true
        Test-Path -LiteralPath $archive | Should Be $false
    }
    It 'keeps the blocking claim when verification after the move fails' {
        Mock Assert-PilotTreeAccess { if ($Root -like '*source-failures*') {throw 'Archive verification failed'} }
        { Archive-CompanionFailedAcquisition $owner $request } | Should Throw 'Archive verification failed'
        Test-Path -LiteralPath $script:failurePending | Should Be $true
        Test-Path -LiteralPath (Join-Path $archive ($capture+'/PARTMAST.DBF')) | Should Be $true
        Test-Path -LiteralPath (Join-Path $archive 'complete.json') | Should Be $false
        { Archive-CompanionFailedAcquisition $owner $request } | Should Throw
    }
}
