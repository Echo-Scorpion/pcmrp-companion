# Real cycle state, interruption claims, atomic replacement and exclusive locks.
# Acquisition/native/publication/retention owners have separate full-file suites.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostRuntime','HostSetup','HostInstallation','HostSource','HostSourceRetention','HostAcquisition','HostSourcePreparation','HostRefresh','HostGatewayLifecycle','HostSourceCycle')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}

Describe 'Companion initial publication transition' {
    BeforeEach {
        $owner=@{ids=@{app=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}}
        $prepared=@{generationId=('a'*64);snapshotSha256=('b'*64);receiptSha256=('c'*64);capturedAtUtc='2026-10-21T14:00:00Z'}
        $storage=[guid]::NewGuid().ToString('N');$digest='d'*64
        $request=@{schema='companion-source-refresh-1';instance_id=$owner.ids.app;source_instance_id=$owner.ids.source;
            request_id=[guid]::NewGuid().ToString('D');boot_id=[guid]::NewGuid().ToString('D');
            generation=@{storage_key=$storage;generation_id=$prepared.generationId;snapshot_sha256=$prepared.snapshotSha256;
                receipt_sha256=$prepared.receiptSha256;captured_at=$prepared.capturedAtUtc}}
        $finished=@{requestSha256=$digest}
        $result=@{request_id=$request.request_id;boot_id=$request.boot_id;request_sha256=$digest}
        $stopped=@{disabledVerified=$true;stopped=@{app=@{kind='terminal';terminal=@{bootToken=([guid]$request.boot_id).ToString('N')}}}}
    }
    It 'binds the acknowledged result and shutdown to the pinned request and prepared generation' {
        Assert-CompanionInitialSourcePublication $owner $prepared $request $finished $result $stopped $digest $storage
    }
    It 'rejects contradictory retained provenance: <fault>' -TestCases @(
        @{fault='resultBoot'},@{fault='terminalBoot'},@{fault='finishedDigest'},@{fault='requestIdentity'},
        @{fault='generation'},@{fault='storage'},@{fault='snapshot'},@{fault='receipt'},@{fault='capturedAt'}
    ) {
        param($fault)
        switch ($fault) {
            'resultBoot' { $result.boot_id=[guid]::NewGuid().ToString('D') }
            'terminalBoot' { $stopped.stopped.app.terminal.bootToken=[guid]::NewGuid().ToString('N') }
            'finishedDigest' { $finished.requestSha256='e'*64 }
            'requestIdentity' { $result.request_id=[guid]::NewGuid().ToString('D') }
            'generation' { $request.generation.generation_id='e'*64 }
            'storage' { $request.generation.storage_key=[guid]::NewGuid().ToString('N') }
            'snapshot' { $request.generation.snapshot_sha256='e'*64 }
            'receipt' { $request.generation.receipt_sha256='e'*64 }
            'capturedAt' { $request.generation.captured_at='2026-10-20T14:00:00Z' }
        }
        { Assert-CompanionInitialSourcePublication $owner $prepared $request $finished $result $stopped $digest $storage } | Should Throw
    }
}

Describe 'Companion source restart from initial enrollment' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null=New-Item -ItemType Directory -Path (Join-Path $root 'runtime') -Force
        $owner=@{root=$root};$runtime=Join-Path $root 'runtime/source-refresh.json'
        [IO.File]::WriteAllText($runtime,'verified prior publication')
        $script:initialRestart=@{intent=@{legacyBoot=[guid]::NewGuid().ToString('D');legacyRuntimeSha256=(Get-FileHash -LiteralPath $runtime).Hash.ToLowerInvariant()}}
        $script:initialStopped=@{disabledVerified=$true;stopped=@{app=@{kind='terminal';terminal=@{bootToken=([guid]$script:initialRestart.intent.legacyBoot).ToString('N')}}}}
        Mock Read-CompanionSourceCycleState { @{state=@{retainedRequests=@()}} }
        Mock Read-CompanionSourceCycleEnrollment { $script:initialRestart }
        Mock Read-CompanionGatewayStatus { $script:initialStopped }
    }
    It 'admits the exact enrolled legacy result before and after native boot archival' {
        Assert-CompanionSourceRestart $owner @{}
        [IO.File]::Delete($runtime)
        Assert-CompanionSourceRestart $owner @{}
    }
    It 'rejects contradictory legacy cleanup: <fault>' -TestCases @(@{fault='result'},@{fault='boot'},@{fault='active'},@{fault='unused'}) {
        param($fault)
        switch ($fault) {
            'result' { [IO.File]::AppendAllText($runtime,' ') }
            'boot' { $script:initialStopped.stopped.app.terminal.bootToken=[guid]::NewGuid().ToString('N') }
            'active' { $script:initialStopped.disabledVerified=$false }
            'unused' { $script:initialStopped.stopped.app.kind='prepared-unused' }
        }
        { Assert-CompanionSourceRestart $owner @{} } | Should Throw
    }
}

Describe 'Companion legacy runtime serialization admission' {
    BeforeEach {
        $runtime=Join-Path $TestDrive 'legacy-runtime.json'
        $record=@{schema='companion-source-refresh-result-1';instance_id=[guid]::NewGuid().ToString('D');source_instance_id=[guid]::NewGuid().ToString('D');
            boot_id=[guid]::NewGuid().ToString('D');request_sha256=('a'*64);request_id=[guid]::NewGuid().ToString('D');
            generation_id=('b'*64);cursor='2';outcome='published';observed_at_utc='2026-10-21T14:20:43Z'}
        $published=($record | ConvertTo-Json -Compress | ConvertFrom-Json)
        [IO.File]::WriteAllText($runtime,($record | ConvertTo-Json))
    }
    It 'pins verified runtime bytes even when the equivalent archive has different formatting' {
        [IO.File]::ReadAllText($runtime) | Should Not Be ($published | ConvertTo-Json -Compress)
        (Read-CompanionInitialRuntimeDigest $published $runtime) | Should Be (Get-FileHash -LiteralPath $runtime).Hash.ToLowerInvariant()
    }
    It 'rejects a contradictory field or additional field: <fault>' -TestCases @(@{fault='boot'},@{fault='extra'}) {
        param($fault)
        if ($fault -eq 'boot') { $record.boot_id=[guid]::NewGuid().ToString('D') }
        else { $record['unexpected']='field' }
        [IO.File]::WriteAllText($runtime,($record | ConvertTo-Json))
        { Read-CompanionInitialRuntimeDigest $published $runtime } | Should Throw
    }
}

Describe 'Companion maintained source update cycle' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        foreach ($name in @('admin','backend','runtime')) { $null=New-Item -ItemType Directory -Path (Join-Path $root $name) -Force }
        $ids=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}
        $owner=@{root=$root;ids=$ids;backendCertificate=('A'*64)}
        $initial=[guid]::NewGuid().ToString('N'); $request=[guid]::NewGuid().ToString('N')
        $statePath=Join-Path $root 'admin/source-cycle-state.json'
        Write-PilotNewJson $statePath @{schema='companion-source-cycle-state-1';instanceId=$ids.app;sourceInstanceId=$ids.source;
            lastRequest=$initial;retainedRequests=@();cursor='0'}
        $initialPath=Join-Path $root 'admin/source-cycle-initial-state.json'
        [IO.File]::Copy($statePath,$initialPath)
        $enrollmentIntent=Join-Path $root 'admin/source-cycle-enrollment-intent.json'
        Write-PilotNewJson $enrollmentIntent @{schema='companion-source-cycle-enrollment-1';instanceId=$ids.app;sourceInstanceId=$ids.source;
            previousNativeRequest=$initial;legacyCapture=[guid]::NewGuid().ToString('N');legacyGeneration=('a'*64);
            legacyBoot=[guid]::NewGuid().ToString('D');legacyRuntimeSha256=('b'*64);retention=2}
        $enrollmentPath=Join-Path $root 'admin/source-cycle-enrollment.json'
        Write-PilotNewJson $enrollmentPath @{schema='companion-source-cycle-enrolled-1';instanceId=$ids.app;sourceInstanceId=$ids.source;
            previousNativeRequest=$initial;stateSha256=(Get-FileHash -LiteralPath $initialPath).Hash.ToLowerInvariant();
            intentSha256=(Get-FileHash -LiteralPath $enrollmentIntent).Hash.ToLowerInvariant();readerDisabled=$true;gatewayDisabled=$true;observedAtUtc='2026-10-21T16:00:00Z'}
        [IO.File]::WriteAllText((Join-Path $root 'admin/source-capture.json'),'synthetic selection')
        $pending=Join-Path $root 'admin/source-cycle.pending.json'
        $script:cycleReaderLock=Join-Path $root 'reader.lock'; [IO.File]::WriteAllText($script:cycleReaderLock,'')
        $script:cycleReady=@{boot_id=[guid]::NewGuid().ToString('D');generation_id=('a'*64)}
        $script:cycleCalls=[Collections.Generic.List[string]]::new()
        $script:cyclePublished=@{}; $script:cycleResult=$null; $script:cycleSequence=2L
        $script:cycleFault=''; $script:cycleStatePath=$statePath; $script:cycleHeldState=$null; $script:cycleReviewed=$null
        $script:cycleReader=@{status=@{enabled=$false;running=0}}
        Mock Assert-PilotDescriptor {}
        Mock Read-CompanionSourceRetentionPolicy { @{keepSuccessfulWorkingCopies=2} }
        Mock Read-CompanionSourceReader { $script:cycleReader }
        Mock Read-CompanionReady { $script:cycleReady }
        Mock Read-CompanionPreparedSource { @{prepared=@{captureId='verified'}} }
        Mock Read-CompanionPublishedSource {
            if (-not $script:cyclePublished.ContainsKey($Request)) { throw 'No acknowledged publication' }
            $script:cyclePublished[$Request]
        }
        Mock Assert-CompanionReviewedHandoffAvailable {}
        Mock Stage-CompanionReviewedSource {
            $journal=Join-Path $Owner.root ('admin/reviewed-source/'+$Request)
            $null=New-Item -ItemType Directory -Path $journal -Force
            $script:cycleReviewed=@{generationId=(('b'*32)+$Request);captureId=$Request;setupRequest=$Request;
                previousNativeRequest=$PreviousNativeRequest;schema='companion-reviewed-source-staged-1'}
            $script:cycleReviewed
        }
        Mock Read-CompanionStagedSource { $script:cycleReviewed }
        Mock Read-CompanionRefreshCompletion { $script:cycleResult }
        Mock New-PilotDirectory { if (Test-Path -LiteralPath $Path) { throw 'Existing claim' }; $null=New-Item -ItemType Directory -Path $Path }
        Mock Invoke-CompanionSourceAcquisition {
            $script:cycleCalls.Add('acquire')
            if ($script:cycleFault -eq 'acquire') { throw 'Capture failed' }
            @{captureId=$Request}
        }
        Mock Prepare-CompanionAcquiredSource {
            $script:cycleCalls.Add('prepare')
            if ($script:cycleFault -eq 'prepare') { throw 'Preparation failed' }
            if ($script:cycleFault -eq 'boot') { $script:cycleReady=@{boot_id=[guid]::NewGuid().ToString('D');generation_id=('a'*64)} }
            @{generationId=(('b'*32)+$Request)}
        }
        Mock Submit-CompanionSourceRefresh {
            $script:cycleCalls.Add('submit')
            if ($script:cycleFault -eq 'submit') { throw 'Submission failed' }
            [IO.File]::WriteAllText((Join-Path $Owner.root 'backend/source-refresh.json'),$SetupRequest)
            @{bootId=$script:cycleReady.boot_id}
        }
        Mock Wait-CompanionSourcePublication {
            $script:cycleCalls.Add('publish')
            if ($script:cycleFault -eq 'publish') { throw 'Acknowledgement uncertain' }
            $script:cycleSequence++
            $script:cycleResult=@{request_id=([guid]$Request).ToString('D');boot_id=$script:cycleReady.boot_id;
                generation_id=(('b'*32)+$Request);cursor=$script:cycleSequence.ToString()}
            $script:cyclePublished[$Request]=@{cursor=$script:cycleSequence;staged=@{generationId=$script:cycleResult.generation_id;captureId=$Request;setupRequest=$Request}}
            if ($script:cycleFault -eq 'state') {
                $script:cycleHeldState=[IO.FileStream]::new($script:cycleStatePath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
            }
            $script:cycleResult
        }
        Mock Open-CompanionReaderLock {
            [IO.FileStream]::new($script:cycleReaderLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        }
        Mock Remove-CompanionOlderWorkingCopy {
            $script:cycleCalls.Add('prune:'+$Request)
            { $held=[IO.FileStream]::new($script:cycleReaderLock,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$held.Dispose() } | Should Throw
            $NewerRequests.Count | Should Be 2
            foreach ($next in $NewerRequests) { $script:cyclePublished[$next].cursor | Should BeGreaterThan $script:cyclePublished[$Request].cursor }
            if ($script:cycleFault -eq 'prune') { throw 'Removal incomplete' }
        }
        Mock Read-CompanionWorkingRemoval {
            $script:cycleCalls.Add('verify-prune')
            if ($script:cycleFault -eq 'verify-prune') { throw 'Removal completion unavailable' }
            @{sourceWorkingRemoved=$true}
        }
    }
    It 'publishes reviewed bytes without acquisition and resumes native preparation from the last native selection' {
        $review=@{stateSha256=(Get-FileHash -LiteralPath $statePath).Hash.ToLowerInvariant();
            expectedGeneration=$script:cycleReady.generation_id;evidenceDirectory=$root;generationId=(('b'*32)+$request)}
        $published=Invoke-CompanionSourceCycle $owner $request $review
        $published.generationId | Should Be $review.generationId
        (Read-CompanionSourceCycleState $owner).state.lastRequest | Should Be $request
        Assert-MockCalled Invoke-CompanionSourceAcquisition -Exactly 0 -Scope It
        Assert-MockCalled Stage-CompanionReviewedSource -Exactly 1 -Scope It -ParameterFilter { $PreviousNativeRequest -ceq $initial }
        $native=[guid]::NewGuid().ToString('N')
        $null=Invoke-CompanionSourceCycle $owner $native
        (Read-CompanionSourceCycleState $owner).state.lastRequest | Should Be $native
        Assert-MockCalled Prepare-CompanionAcquiredSource -Exactly 1 -Scope It -ParameterFilter { $PreviousRequest -ceq $initial }
        Assert-MockCalled Remove-CompanionOlderWorkingCopy -Exactly 0 -Scope It
    }
    It 'rejects a source change before staging a reviewed snapshot' {
        $review=@{stateSha256=(Get-FileHash -LiteralPath $statePath).Hash.ToLowerInvariant();
            expectedGeneration=('c'*64);evidenceDirectory=$root;generationId=(('b'*32)+$request)}
        { Invoke-CompanionSourceCycle $owner $request $review } | Should Throw 'differs from the reviewed handoff'
        Assert-MockCalled Stage-CompanionReviewedSource -Exactly 0 -Scope It
        Assert-MockCalled Submit-CompanionSourceRefresh -Exactly 0 -Scope It
    }
    It 'resumes an acknowledged reviewed publication after checkpoint replacement fails' {
        $review=@{stateSha256=(Get-FileHash -LiteralPath $statePath).Hash.ToLowerInvariant();
            expectedGeneration=$script:cycleReady.generation_id;evidenceDirectory=$root;generationId=(('b'*32)+$request)}
        $script:cycleFault='state'
        { Invoke-CompanionSourceCycle $owner $request $review } | Should Throw
        $script:cycleHeldState.Dispose()
        $script:cycleHeldState=$null
        $pending=Join-Path $root 'admin/source-cycle.pending.json'
        Test-Path -LiteralPath $pending | Should Be $true
        $ack=$script:cycleResult
        $script:cycleResult=$null
        { Resume-CompanionReviewedSourceCycle $owner $request } | Should Throw 'not confirmed'
        Test-Path -LiteralPath $pending | Should Be $true
        $script:cycleResult=$ack
        (Resume-CompanionReviewedSourceCycle $owner $request).generationId | Should Be $review.generationId
        (Read-CompanionSourceCycleState $owner).state.lastRequest | Should Be $request
        Test-Path -LiteralPath $pending | Should Be $false
        Assert-MockCalled Submit-CompanionSourceRefresh -Exactly 1 -Scope It
    }
    AfterEach { if ($null -ne $script:cycleHeldState) { $script:cycleHeldState.Dispose() } }
    It 'allows only exact-claim readback for failed acquisition inspection without admitting refresh' {
        [IO.File]::WriteAllText($pending,'synthetic failed claim')
        $digest=(Get-FileHash -LiteralPath $pending).Hash
        { Read-CompanionSourceCycleState $owner } | Should Throw 'unfinished'
        { Read-CompanionSourceCycleState $owner ('F'*64) } | Should Throw 'unfinished'
        (Read-CompanionSourceCycleState $owner $digest).state.lastRequest | Should Be $initial
        { Invoke-CompanionSourceCycle $owner $request } | Should Throw 'unfinished'
        [IO.File]::WriteAllText(($statePath+'.pending'),'uncertain replacement')
        { Read-CompanionSourceCycleState $owner $digest } | Should Throw 'unfinished'
    }
    It 'blocks partial or changed enrollment before acquisition: <fault>' -TestCases @(
        @{fault='missingCompletion'},@{fault='partialCompletion'},@{fault='changedIntent'},@{fault='changedInitial'},@{fault='changedState'}
    ) {
        param($fault)
        switch ($fault) {
            'missingCompletion' { [IO.File]::Delete($enrollmentPath) }
            'partialCompletion' { [IO.File]::WriteAllText($enrollmentPath,'{') }
            'changedIntent' { [IO.File]::AppendAllText($enrollmentIntent,' ') }
            'changedInitial' { [IO.File]::AppendAllText($initialPath,' ') }
            'changedState' { [IO.File]::AppendAllText($statePath,' ') }
        }
        { Invoke-CompanionSourceCycle $owner $request } | Should Throw
        $script:cycleCalls.Count | Should Be 0
        Test-Path -LiteralPath $pending | Should Be $false
    }
    It 'runs three successive updates and keeps only the latest two acknowledged working copies' {
        $requests=@(1..3 | ForEach-Object { [guid]::NewGuid().ToString('N') })
        foreach ($next in $requests) {
            (Invoke-CompanionSourceCycle $owner $next).requestId | Should Be $next
            (Read-CompanionSourceCycleState $owner).state.lastRequest | Should Be $next
            Test-Path -LiteralPath $pending | Should Be $false
        }
        $state=(Read-CompanionSourceCycleState $owner).state
        ($state.retainedRequests -join ',') | Should Be ($requests[1..2] -join ',')
        ($script:cycleCalls -join ',') | Should Be ('acquire,prepare,submit,publish,acquire,prepare,submit,publish,acquire,prepare,submit,publish,prune:'+$requests[0]+',verify-prune')
        foreach ($next in $requests) {
            Test-Path -LiteralPath (Join-Path $root ('admin/source-cycles/'+$next+'/finished-claim.json')) | Should Be $true
        }
    }
    It 'retains an interrupted <fault> cycle and blocks a different request' -TestCases @(
        @{fault='acquire'},@{fault='prepare'},@{fault='submit'},@{fault='publish'},@{fault='boot'},@{fault='state'},@{fault='prune'},@{fault='verify-prune'}
    ) {
        param($fault)
        if ($fault -in @('prune','verify-prune')) {
            $null=Invoke-CompanionSourceCycle $owner ([guid]::NewGuid().ToString('N'))
            $null=Invoke-CompanionSourceCycle $owner ([guid]::NewGuid().ToString('N'))
        }
        $beforeHash=(Get-FileHash -LiteralPath $statePath).Hash
        $script:cycleFault=$fault
        { Invoke-CompanionSourceCycle $owner $request } | Should Throw
        (Get-FileHash -LiteralPath $statePath).Hash | Should Be $beforeHash
        Test-Path -LiteralPath $pending | Should Be $true
        $calls=$script:cycleCalls.Count
        { Invoke-CompanionSourceCycle $owner ([guid]::NewGuid().ToString('N')) } | Should Throw 'unfinished work'
        $script:cycleCalls.Count | Should Be $calls
        if ($fault -eq 'boot') { Assert-MockCalled Submit-CompanionSourceRefresh -Exactly 0 -Scope It }
    }
    It 'refuses another acquisition for a running reader, unresolved publication or reused identity' {
        $script:cycleReader.status.enabled=$true
        { Invoke-CompanionSourceCycle $owner $request } | Should Throw 'disabled'
        $script:cycleReader.status.enabled=$false
        { Invoke-CompanionSourceCycle $owner $initial } | Should Throw 'fresh request'
        [IO.File]::WriteAllText((Join-Path $root 'backend/source-refresh.json'),'unresolved')
        { Invoke-CompanionSourceCycle $owner $request } | Should Throw 'Prior source'
        Test-Path -LiteralPath $pending | Should Be $false
        $script:cycleCalls.Count | Should Be 0
    }
    It 'rejects changed current state or missing completion before capturing again: <fault>' -TestCases @(
        @{fault='completion'},@{fault='state'},@{fault='order'},@{fault='missingClaim'},@{fault='changedClaim'},@{fault='changedIntent'}
    ) {
        param($fault)
        $null=Invoke-CompanionSourceCycle $owner $request
        if ($fault -eq 'completion') { [IO.File]::Delete((Join-Path $root ('admin/source-cycles/'+$request+'/complete.json'))) }
        if ($fault -eq 'state') { [IO.File]::AppendAllText($statePath,' ') }
        if ($fault -eq 'order') { $script:cyclePublished[$request].cursor=99 }
        $journal=Join-Path $root ('admin/source-cycles/'+$request)
        if ($fault -eq 'missingClaim') { [IO.File]::Delete((Join-Path $journal 'finished-claim.json')) }
        if ($fault -eq 'changedClaim') { [IO.File]::AppendAllText((Join-Path $journal 'finished-claim.json'),' ') }
        if ($fault -eq 'changedIntent') { [IO.File]::AppendAllText((Join-Path $journal 'intent.json'),' ') }
        $calls=$script:cycleCalls.Count
        { Invoke-CompanionSourceCycle $owner ([guid]::NewGuid().ToString('N')) } | Should Throw
        $script:cycleCalls.Count | Should Be $calls
    }
    It 'refuses leftover publisher output before acquiring any new files: <name>' -TestCases @(
        @{name='source-refresh.json'},@{name='source-refresh.json.next'}
    ) {
        param($name)
        [IO.File]::WriteAllText((Join-Path $root ('runtime/'+$name)),'unresolved')
        $beforeHash=(Get-FileHash -LiteralPath $statePath).Hash
        { Invoke-CompanionSourceCycle $owner $request } | Should Throw 'publication is unresolved'
        $script:cycleCalls.Count | Should Be 0
        Test-Path -LiteralPath $pending | Should Be $false
        (Get-FileHash -LiteralPath $statePath).Hash | Should Be $beforeHash
    }
}
