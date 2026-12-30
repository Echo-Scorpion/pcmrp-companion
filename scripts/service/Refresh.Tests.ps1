# Real request files, atomic replacement and result journals. SCM/readiness and
# already-verified staging are substituted; no service or database is started.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostRuntime','HostSecurity','HostSetup','HostInstallation','HostSource','HostRefresh','HostGatewayLifecycle','HostSourceCycle')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }
if (-not ('CompanionRefreshTest.DelayedRelease' -as [type])) {
    Add-Type -TypeDefinition @'
namespace CompanionRefreshTest {
    public static class DelayedRelease {
        public static System.Threading.Tasks.Task Run(System.IO.Stream stream) {
            return System.Threading.Tasks.Task.Run(() => { System.Threading.Thread.Sleep(600); stream.Dispose(); });
        }
    }
}
'@
}

Describe 'Companion repeated refresh handoff' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        foreach ($name in @('admin','backend','runtime')) { $null=New-Item -ItemType Directory -Path (Join-Path $root $name) -Force }
        $owner=@{root=$root;ids=@{app=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')};backendCertificate=('A'*64);plan=@{}}
        $script:refreshReady=[pscustomobject]@{boot_id=[guid]::NewGuid().ToString('D');generation_id=('a'*64)}
        $script:refreshStaged=@{storageKey=[guid]::NewGuid().ToString('N');generationId=('b'*64);snapshotSha256=('c'*64);receiptSha256=('d'*64);capturedAtUtc='2026-10-21T14:09:20Z'}
        $request=$script:refreshStaged.storageKey
        $path=Join-Path $root 'backend/source-refresh.json'; $resultPath=Join-Path $root 'runtime/source-refresh.json'
        $journal=Join-Path $root ('admin/source-refresh/'+$request)
        $script:refreshPermissionFails=$false
        $script:refreshHoldRead=$false; $script:refreshReaderRelease=$null
        Mock Read-CompanionReady { $script:refreshReady }
        Mock Read-CompanionStagedSource { $script:refreshStaged }
        $script:refreshStopped=@{disabledVerified=$true;stopped=@{app=@{kind='terminal';terminal=@{bootToken=([guid]$script:refreshReady.boot_id).ToString('N')}}}}
        Mock Read-CompanionGatewayStatus { $script:refreshStopped }
        Mock Read-CompanionSourceCycleState { @{state=@{lastRequest=$script:refreshStaged.storageKey;retainedRequests=@($script:refreshStaged.storageKey)}} }
        $script:refreshArchiveAclFails=$false; $script:refreshArchiveAclPaths=@()
        Mock Set-Acl {
            if ($script:refreshArchiveAclFails) { throw 'Archive permissions failed' }
            Test-Path -LiteralPath $LiteralPath | Should Be $true
            (Get-PilotRuleSignature $AclObject) | Should Be (Get-PilotRuleSignature (New-PilotDescriptor $false))
            $AclObject.AreAccessRulesProtected | Should Be $true
            $AclObject.GetOwner([Security.Principal.SecurityIdentifier]).Value | Should Be 'S-1-5-32-544'
            $script:refreshArchiveAclPaths+=,$LiteralPath
        }
        Mock Assert-PilotDescriptor {}
        Mock Assert-PilotTreeAccess {
            if ($script:refreshPermissionFails -and $Relative -ceq 'backend/source-refresh.json.pending') { throw 'Pending permissions differ' }
            if ($script:refreshHoldRead -and $Relative -ceq 'backend/source-refresh.json.pending') {
                $held=[IO.FileStream]::new((Join-Path $Root 'backend/source-refresh.json'),[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
                $script:refreshReaderRelease=[CompanionRefreshTest.DelayedRelease]::Run($held)
            }
        }
        Mock New-PilotDirectory { if (Test-Path -LiteralPath $Path) { throw 'Existing claim' }; $null=New-Item -ItemType Directory -Path $Path }
        function Write-RefreshFixtureResult([string]$Outcome='published') {
            $live=Read-PilotJson $path
            $value=@{schema='companion-source-refresh-result-1';instance_id=$owner.ids.app;source_instance_id=$owner.ids.source;boot_id=$script:refreshReady.boot_id;
                request_sha256=(Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant();request_id=$live.request_id;generation_id=$live.generation.generation_id;
                cursor='2';outcome=$Outcome;observed_at_utc='2026-10-21T14:10:00.123456+00:00'}
            if ($Outcome -cne 'published') { $value.cursor=$null }
            if ($Outcome -ceq 'rejected') { $value.request_id=$null; $value.generation_id=$null }
            [IO.File]::WriteAllText($resultPath,($value | ConvertTo-Json -Compress))
        }
    }
    It 'submits one complete boot-bound request and archives its exact acknowledged result' {
        $sent=Submit-CompanionSourceRefresh $owner $request
        $sent.published | Should Be $false
        $live=Read-PilotJson $path
        $live.expected_generation | Should Be ('a'*64)
        $live.request_id | Should Be ([guid]$request).ToString('D')
        $live.generation.captured_at | Should Be $script:refreshStaged.capturedAtUtc
        (Get-FileHash -LiteralPath $path).Hash | Should Be (Get-FileHash -LiteralPath (Join-Path $journal 'request.json')).Hash
        (Read-CompanionRefreshCompletion $owner) | Should BeNullOrEmpty
        Write-RefreshFixtureResult
        $value=Read-CompanionRefreshCompletion $owner
        $value.outcome | Should Be 'published'
        $value.generation_id | Should Be ('b'*64)
        (Get-FileHash -LiteralPath (Join-Path $journal 'result.json')).Hash | Should Be (Get-FileHash -LiteralPath $resultPath).Hash
        (Read-CompanionRefreshCompletion $owner).request_id | Should Be $value.request_id
        Test-Path -LiteralPath $path | Should Be $true
        { Submit-CompanionSourceRefresh $owner $request } | Should Throw 'already selected'
    }
    It 'atomically replaces a completed request using the previous publication, not startup data' {
        $first=Submit-CompanionSourceRefresh $owner $request
        Write-RefreshFixtureResult
        $script:refreshStaged.storageKey=[guid]::NewGuid().ToString('N'); $script:refreshStaged.generationId='e'*64
        $next=Submit-CompanionSourceRefresh $owner $script:refreshStaged.storageKey
        $live=Read-PilotJson $path
        $live.expected_generation | Should Be ('b'*64)
        $live.generation.generation_id | Should Be ('e'*64)
        (Read-CompanionRefreshCompletion $owner) | Should BeNullOrEmpty
        Test-Path -LiteralPath (Join-Path $journal 'result.json') | Should Be $true
        (Get-FileHash -LiteralPath (Join-Path $journal 'request.json')).Hash.ToLowerInvariant() | Should Be $first.requestSha256
        Write-RefreshFixtureResult
        (Read-CompanionRefreshCompletion $owner).request_id | Should Be $next.requestId
        Test-Path -LiteralPath ($path+'.pending') | Should Be $false
    }
    It 'does not replace an unacknowledged request' {
        $first=Submit-CompanionSourceRefresh $owner $request
        $script:refreshStaged.storageKey=[guid]::NewGuid().ToString('N'); $script:refreshStaged.generationId='e'*64
        { Submit-CompanionSourceRefresh $owner $script:refreshStaged.storageKey } | Should Throw 'pending'
        (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant() | Should Be $first.requestSha256
        Test-Path -LiteralPath (Join-Path $root ('admin/source-refresh/'+$script:refreshStaged.storageKey)) | Should Be $false
    }
    It 'bounds a persistent sharing conflict and retains both exact request files' {
        [IO.File]::WriteAllText($path,'old'); [IO.File]::WriteAllText(($path+'.pending'),'new')
        $oldHash=(Get-FileHash -LiteralPath $path).Hash; $newHash=(Get-FileHash -LiteralPath ($path+'.pending')).Hash
        $held=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        $watch=[Diagnostics.Stopwatch]::StartNew()
        try { { Replace-CompanionRefreshRequest $root $oldHash $newHash } | Should Throw }
        finally { $held.Dispose() }
        $watch.Elapsed.TotalSeconds | Should BeLessThan 5
        (Get-FileHash -LiteralPath $path).Hash | Should Be $oldHash
        (Get-FileHash -LiteralPath ($path+'.pending')).Hash | Should Be $newHash
    }
    It 'waits briefly for an existing file reader without losing or rebasing either request' {
        $first=Submit-CompanionSourceRefresh $owner $request; Write-RefreshFixtureResult
        $script:refreshStaged.storageKey=[guid]::NewGuid().ToString('N'); $script:refreshStaged.generationId='e'*64
        $script:refreshHoldRead=$true
        try { $next=Submit-CompanionSourceRefresh $owner $script:refreshStaged.storageKey }
        finally { if ($null -ne $script:refreshReaderRelease) { $script:refreshReaderRelease.Wait() } }
        (Read-PilotJson $path).expected_generation | Should Be ('b'*64)
        (Read-PilotJson $path).request_id | Should Be $next.requestId
        (Get-FileHash -LiteralPath (Join-Path $journal 'request.json')).Hash.ToLowerInvariant() | Should Be $first.requestSha256
    }
    It 'retains <outcome> and refuses automatic resubmission' -TestCases @(@{outcome='rejected'},@{outcome='not_confirmed'}) {
        param($outcome)
        $null=Submit-CompanionSourceRefresh $owner $request; Write-RefreshFixtureResult $outcome
        { Read-CompanionRefreshCompletion $owner } | Should Throw 'not confirmed'
        Test-Path -LiteralPath (Join-Path $journal 'result.json') | Should Be $true
        $script:refreshStaged.storageKey=[guid]::NewGuid().ToString('N'); $script:refreshStaged.generationId='e'*64
        { Submit-CompanionSourceRefresh $owner $script:refreshStaged.storageKey } | Should Throw 'not confirmed'
    }
    It 'does not mistake an in-progress result write for completion' {
        $null=Submit-CompanionSourceRefresh $owner $request
        [IO.File]::WriteAllText(($resultPath+'.next'),'partial')
        (Read-CompanionRefreshCompletion $owner) | Should BeNullOrEmpty
        { Submit-CompanionSourceRefresh $owner $request } | Should Throw 'writing its result'
    }
    It 'refuses changed result <field>' -TestCases @(
        @{field='instance_id';value='10000000-0000-0000-0000-000000000001'},
        @{field='source_instance_id';value='10000000-0000-0000-0000-000000000001'},
        @{field='boot_id';value='10000000-0000-0000-0000-000000000001'},
        @{field='request_id';value='10000000-0000-0000-0000-000000000001'},
        @{field='generation_id';value=('f'*64)},@{field='request_sha256';value=('f'*64)},
        @{field='cursor';value='0'},@{field='observed_at_utc';value='invalid'},@{field='outcome';value='unknown'}
    ) {
        param($field,$value)
        $null=Submit-CompanionSourceRefresh $owner $request; Write-RefreshFixtureResult
        $result=Read-PilotRuntimeJson $resultPath; $result.$field=$value
        [IO.File]::WriteAllText($resultPath,($result | ConvertTo-Json -Compress))
        { Read-CompanionRefreshCompletion $owner } | Should Throw
        Test-Path -LiteralPath (Join-Path $journal 'result.json') | Should Be $false
    }
    It 'rejects a changed archived request before trusting runtime output' {
        $null=Submit-CompanionSourceRefresh $owner $request; Write-RefreshFixtureResult
        [IO.File]::AppendAllText((Join-Path $journal 'request.json'),'changed')
        { Read-CompanionRefreshCompletion $owner } | Should Throw 'retained intent'
    }
    It 'rejects a changed already archived completion' {
        $null=Submit-CompanionSourceRefresh $owner $request; Write-RefreshFixtureResult
        $null=Read-CompanionRefreshCompletion $owner
        [IO.File]::AppendAllText((Join-Path $journal 'result.json'),'changed')
        { Read-CompanionRefreshCompletion $owner } | Should Throw 'completion changed'
    }
    It 'refuses previous-boot requests without changing them' {
        $first=Submit-CompanionSourceRefresh $owner $request
        $script:refreshReady.boot_id=[guid]::NewGuid().ToString('D')
        { Read-CompanionRefreshCompletion $owner } | Should Throw 'application boot'
        (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant() | Should Be $first.requestSha256
    }
    It 'preserves a pending request and intent after admission failure' {
        $script:refreshPermissionFails=$true
        { Submit-CompanionSourceRefresh $owner $request } | Should Throw 'permissions differ'
        Test-Path -LiteralPath ($path+'.pending') | Should Be $true
        Test-Path -LiteralPath (Join-Path $journal 'submission.json') | Should Be $true
        Test-Path -LiteralPath $path | Should Be $false
        $script:refreshPermissionFails=$false
        { Submit-CompanionSourceRefresh $owner $request } | Should Throw 'incomplete'
    }
    It 'refuses a halt marker and retains its evidence' {
        $null=Submit-CompanionSourceRefresh $owner $request
        $halt=Join-Path $root 'runtime/source-refresh-halted.json'; [IO.File]::WriteAllText($halt,'{}')
        { Read-CompanionRefreshCompletion $owner } | Should Throw 'halted'
        { Submit-CompanionSourceRefresh $owner $request } | Should Throw 'halted'
        Test-Path -LiteralPath $halt | Should Be $true
    }
    It 'preserves the acknowledged request after shutdown and verifies completed retirement again' {
        $sent=Submit-CompanionSourceRefresh $owner $request
        Write-RefreshFixtureResult
        $null=Read-CompanionRefreshCompletion $owner
        (Retire-CompanionStoppedRefresh $owner @{}).retired | Should Be $true
        Assert-CompanionSourceRestart $owner @{}
        $script:refreshArchiveAclPaths.Count | Should Be 1
        $script:refreshArchiveAclPaths[0] | Should Be (Join-Path $journal 'retired-request.json')
        Test-Path -LiteralPath $path | Should Be $false
        (Get-FileHash -LiteralPath (Join-Path $journal 'retired-request.json')).Hash.ToLowerInvariant() | Should Be $sent.requestSha256
        Test-Path -LiteralPath $resultPath | Should Be $true
        (Retire-CompanionStoppedRefresh $owner @{}).retired | Should Be $true
        [IO.File]::Delete($resultPath)
        Assert-CompanionSourceRestart $owner @{}
    }
    It 'cannot retire an active, unconfirmed or different boot: <fault>' -TestCases @(
        @{fault='active'},@{fault='boot'},@{fault='unused'},@{fault='unacknowledged'},@{fault='result'},@{fault='pending'}
    ) {
        param($fault)
        $sent=Submit-CompanionSourceRefresh $owner $request
        Write-RefreshFixtureResult
        if ($fault -ne 'unacknowledged') { $null=Read-CompanionRefreshCompletion $owner }
        switch ($fault) {
            'active' { $script:refreshStopped.disabledVerified=$false }
            'boot' { $script:refreshStopped.stopped.app.terminal.bootToken=[guid]::NewGuid().ToString('N') }
            'unused' { $script:refreshStopped.stopped.app.kind='prepared-unused' }
            'result' { [IO.File]::AppendAllText($resultPath,' ') }
            'pending' { [IO.File]::WriteAllText(($resultPath+'.next'),'unfinished') }
        }
        { Retire-CompanionStoppedRefresh $owner @{} } | Should Throw
        (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant() | Should Be $sent.requestSha256
        Test-Path -LiteralPath (Join-Path $journal 'retirement-intent.json') | Should Be $false
    }
    It 'retains a blocked retirement without retrying it' {
        $null=Submit-CompanionSourceRefresh $owner $request
        Write-RefreshFixtureResult; $null=Read-CompanionRefreshCompletion $owner
        $held=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        try { { Retire-CompanionStoppedRefresh $owner @{} } | Should Throw } finally { $held.Dispose() }
        Test-Path -LiteralPath $path | Should Be $true
        Test-Path -LiteralPath (Join-Path $journal 'retirement-intent.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $journal 'retired.json') | Should Be $false
        { Retire-CompanionStoppedRefresh $owner @{} } | Should Throw 'retained work'
    }
    It 'refuses incomplete or changed retirement after the live request is gone: <fault>' -TestCases @(
        @{fault='completion'},@{fault='intent'},@{fault='bytes'}
    ) {
        param($fault)
        $null=Submit-CompanionSourceRefresh $owner $request
        Write-RefreshFixtureResult; $null=Read-CompanionRefreshCompletion $owner
        $null=Retire-CompanionStoppedRefresh $owner @{}
        switch ($fault) {
            'completion' { [IO.File]::Delete((Join-Path $journal 'retired.json')) }
            'intent' { [IO.File]::Delete((Join-Path $journal 'retirement-intent.json')) }
            'bytes' { [IO.File]::AppendAllText((Join-Path $journal 'retired-request.json'),' ') }
        }
        { Retire-CompanionStoppedRefresh $owner @{} } | Should Throw
        { Assert-CompanionSourceRestart $owner @{} } | Should Throw
        Test-Path -LiteralPath $resultPath | Should Be $true
    }
    It 'retains an archive permission failure without admitting retirement' {
        $null=Submit-CompanionSourceRefresh $owner $request
        Write-RefreshFixtureResult; $null=Read-CompanionRefreshCompletion $owner
        $script:refreshArchiveAclFails=$true
        { Retire-CompanionStoppedRefresh $owner @{} } | Should Throw 'Archive permissions failed'
        Test-Path -LiteralPath $path | Should Be $false
        Test-Path -LiteralPath (Join-Path $journal 'retirement-intent.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $journal 'retired-request.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $journal 'retired.json') | Should Be $false
        $script:refreshArchiveAclFails=$false
        { Retire-CompanionStoppedRefresh $owner @{} } | Should Throw
        { Assert-CompanionSourceRestart $owner @{} } | Should Throw
    }
    It 'refuses starting before retirement even though publication succeeded' {
        $null=Submit-CompanionSourceRefresh $owner $request
        Write-RefreshFixtureResult; $null=Read-CompanionRefreshCompletion $owner
        { Assert-CompanionSourceRestart $owner @{} } | Should Throw 'Retire'
        Test-Path -LiteralPath (Join-Path $journal 'retirement-intent.json') | Should Be $false
    }
}
