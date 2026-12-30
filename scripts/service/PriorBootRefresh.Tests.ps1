foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostRuntime','HostRefresh','HostSourceCycle','HostSourceScheduleTask','HostSourceSchedule','HostAcquisition')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }

Describe 'Verified refresh predecessor across a completed service boot' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $app=[guid]::NewGuid().ToString('D');$source=[guid]::NewGuid().ToString('D')
        $owner=@{root=$root;ids=@{app=$app;source=$source}}
        $script:pbOld=[guid]::NewGuid().ToString('D');$id=[guid]::NewGuid().ToString('N')
        $new=[guid]::NewGuid().ToString('N');$boot=[guid]::NewGuid().ToString('D')
        $generation='a'*64;$req='b'*64
        $ready=@{boot_id=$boot;generation_id=$generation}
        $arc=Join-Path $root ('admin/boots/app/'+([guid]$script:pbOld).ToString('N'))
        foreach($dir in @($arc,(Join-Path $root 'runtime'),(Join-Path $root 'backend'),(Join-Path $root 'admin/source-schedule'))){
            $null=New-Item -ItemType Directory -Path $dir -Force
        }
        Write-PilotNewJson (Join-Path $root 'backend/source-refresh.json') @{boot_id=$script:pbOld}
        $published=@{schema='companion-source-refresh-result-1';instance_id=$app;source_instance_id=$source;boot_id=$script:pbOld;
            request_sha256=$req;request_id=([guid]$id).ToString('D');generation_id=$generation;cursor='14';outcome='published';observed_at_utc='2026-11-17T16:00:00Z'}
        $archived=Join-Path $arc 'source-refresh.json';Write-PilotNewJson $archived $published
        $resSha=(Get-FileHash -LiteralPath $archived).Hash
        $meta=@{profile='app';instanceId=$app;sourceInstanceId=$source;previousBoot=([guid]$script:pbOld).ToString('N');files=@(@{path='source-refresh.json';sha256=$resSha})}
        Write-PilotNewJson (Join-Path $arc 'preparation.json') $meta
        [IO.File]::Copy((Join-Path $arc 'preparation.json'),(Join-Path $arc 'complete.json'))
        $runtime=$published.Clone();$runtime.boot_id=$boot;$runtime.outcome='rejected';$runtime.request_id=$null;$runtime.generation_id=$null;$runtime.cursor=$null
        $reject=Join-Path $root 'runtime/source-refresh.json';Write-PilotNewJson $reject $runtime
        $script:pbSelected=@{value=@{request_id=$published.request_id};sha256=$req}
        $script:pbPublished=@{requestSha256=$req;resultSha256=$resSha.ToLowerInvariant();cursor=14L;staged=@{generationId=$generation}}
        $script:pbState=@{state=@{lastRequest=$id;cursor='14'}}
        Mock Read-CompanionSourceCycleState {$script:pbState}
        Mock Read-CompanionPublishedSource {$script:pbPublished}
        Mock Read-CompanionRefreshRequest { if($Ready.boot_id -cne $script:pbOld){throw 'Unexpected old boot'};$script:pbSelected }
    }
    It 'accepts only the originally published, archived predecessor and rejection of those exact bytes: <case>' -TestCases @(
        @{case='verified'},@{case='active-differs'},@{case='wrong-checkpoint'},@{case='corrupt-archive'},@{case='partial-archive'},@{case='wrong-digest'},@{case='uncertain-result'},@{case='unrelated-claim'}
    ) {
        param($case)
        switch($case){
            'active-differs' {$ready.generation_id='d'*64}
            'wrong-checkpoint' {$script:pbState.state.cursor='9'}
            'corrupt-archive' {[IO.File]::AppendAllText($archived,' ')}
            'partial-archive' {[IO.File]::AppendAllText((Join-Path $arc 'complete.json'),' ')}
            'wrong-digest' {$runtime.request_sha256='c'*64}
            'uncertain-result' {$runtime.outcome='not_confirmed'}
            'unrelated-claim' {Write-PilotNewJson (Join-Path $root 'admin/source-cycle.pending.json') @{requestId='unexpected'}}
        }
        if($case -in @('wrong-digest','uncertain-result')){[IO.File]::WriteAllText($reject,($runtime|ConvertTo-Json))}
        if($case -eq 'verified'){
            $value=Read-CompanionAcknowledgedPriorBoot $owner $ready $new
            $value.boot_id | Should Be $script:pbOld
            $value.outcome | Should Be 'published'
        } else { {Read-CompanionAcknowledgedPriorBoot $owner $ready $new} | Should Throw }
        Test-Path -LiteralPath $reject | Should Be $true
    }
    It 'archives a pre-acquisition boot diagnostic only after independently proving that prior publication: <case>' -TestCases @(
        @{case='verified'},@{case='not-boot'},@{case='partial-cycle'},@{case='active'},@{case='wrong-generation'}
    ) {
        param($case)
        $schedule=Join-Path $root 'admin/source-schedule';$path=Join-Path $schedule 'failure.json'
        $failure=@{schema='companion-source-schedule-failed-1';instanceId=$app;requestId=$new;operation='tick';observedAtUtc='2026-11-18T01:00:00Z';
            error=('Companion source request '+$new+' failed or is uncertain; inspect retained evidence. Refresh request differs from this application boot.');disableError=$null}
        if($case -eq 'not-boot'){$failure.error='different failure'}
        if($case -eq 'partial-cycle'){$null=New-Item -ItemType Directory -Path (Join-Path $root ('admin/source-cycles/'+$new)) -Force}
        if($case -eq 'wrong-generation'){$ready.generation_id='d'*64}
        Write-PilotNewJson $path $failure
        $script:pbSchedule=@{task=@{Enabled=($case -eq 'active')};directory=$schedule}
        $script:pbReady=$ready
        Mock Read-CompanionSourceSchedule {$script:pbSchedule}
        Mock Get-CompanionSourceScheduleRunningCount {0}
        Mock Read-CompanionSourceReader {@{status=@{enabled=$false;running=0}}}
        Mock Read-CompanionReady {$script:pbReady}
        if($case -eq 'verified'){
            Archive-CompanionScheduleBootFailure $owner
            Test-Path -LiteralPath $path | Should Be $false
            (Read-PilotRuntimeJson (Join-Path $schedule ('boot-mismatch-'+$new+'.json'))).requestId | Should Be $new
        } else {{Archive-CompanionScheduleBootFailure $owner} | Should Throw;Test-Path -LiteralPath $path | Should Be $true}
    }
}
