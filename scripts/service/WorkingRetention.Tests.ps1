# Complete synthetic native/staging/publication receipts and real tiny working
# copies. ACL/SCM admission is substituted; no service or source task runs.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostRuntime','HostSecurity','HostSetup','HostInstallation','HostSource','HostRefresh','HostSourceRetention')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }
$script:workingPublishedReader=(Get-Command Read-CompanionPublishedSource).ScriptBlock

Describe 'Companion two successful working-copy retention' {
    BeforeEach {
        $parent=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $root=Join-Path $parent 'Companion'; $reader=Join-Path $parent 'PCMRPSourceReader'
        foreach ($name in @('admin','backend','runtime','generations')) { $null=New-Item -ItemType Directory -Path (Join-Path $root $name) -Force }
        $ids=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}
        foreach ($pair in @(@('admin/service.id','app'),@('admin/cluster.id','database'),@('admin/source-instance.id','source'),@('backend/instance.id','app'),@('backend/source-instance.id','source'))) {
            [IO.File]::WriteAllText((Join-Path $root $pair[0]),$ids[$pair[1]])
        }
        $owner=@{root=$root;ids=$ids;plan=@{};backendCertificate=('A'*64)}
        $policy=@{schema='companion-source-retention-1';instanceId=$ids.app;sourceInstanceId=$ids.source;keepSuccessfulWorkingCopies=2;
            migrationCaptures=@(@{captureId=[guid]::NewGuid().ToString('N');receiptSha256=('a'*64)},@{captureId=[guid]::NewGuid().ToString('N');receiptSha256=('b'*64)})}
        Write-PilotNewJson (Join-Path $root 'admin/source-retention.json') $policy
        $script:workingReady=@{boot_id=[guid]::NewGuid().ToString('D');generation_id=('a'*64)}
        $script:workingRemovalFailure=$false
        $script:workingRemovalDirectory=$null
        $script:workingAliasedPublication=$null
        Mock Read-CompanionReady { $script:workingReady }
        Mock New-PilotDirectory { if (Test-Path -LiteralPath $Path) { throw 'Existing directory' }; $null=New-Item -ItemType Directory -Path $Path }
        Mock Assert-PilotDescriptor {}
        Mock Assert-PilotTreeAccess {}
        Mock Set-PilotTreeAccess {}
        Mock Remove-Item {
            if ($script:workingRemovalFailure -and $LiteralPath.EndsWith('BOM.DBF') -and
                ($null -eq $script:workingRemovalDirectory -or $LiteralPath.StartsWith($script:workingRemovalDirectory+'\',[StringComparison]::Ordinal))) {
                throw 'Interrupted working removal'
            }
            [IO.File]::Delete($LiteralPath)
        }
        $records=@(foreach ($number in 1..3) {
            $request=[guid]::NewGuid().ToString('N'); $capture=[guid]::NewGuid().ToString('N')
            $working=Join-Path $reader ('captures/'+$capture)
            $operation=Join-Path $root ('admin/operations/'+$request)
            $generation=Join-Path $operation 'generation'; $decoded=Join-Path $generation 'source'
            foreach ($path in @($working,$decoded)) { $null=New-Item -ItemType Directory -Path $path -Force }
            $files=@(foreach ($name in @('PARTMAST.DBF','BOM.DBF','SALES.DBF','PURCHASE.DBF','BOM.FPT')) {
                $path=Join-Path $working $name; [IO.File]::WriteAllText($path,('synthetic '+$number+' '+$name))
                [IO.File]::Copy($path,(Join-Path $decoded $name))
                @{name=$name;bytes=(Get-Item -LiteralPath $path).Length;sha256=(Get-FileHash -LiteralPath $path).Hash;lastWriteUtcTicks=639270019445714197L}
            })
            $receipt=@{schema='pcmrp-source-capture-2';instanceId=$ids.source;captureId=$capture;files=$files}
            Write-PilotNewJson (Join-Path $working 'complete.json') $receipt
            [IO.File]::Copy((Join-Path $working 'complete.json'),(Join-Path $generation 'capture.json'))
            $receiptHash=(Get-FileHash -LiteralPath (Join-Path $working 'complete.json')).Hash.ToLowerInvariant()
            $selection=@{schema='companion-source-capture-1';instance_id=$ids.app;source_instance_id=$ids.source;capture_id=$capture;
                reader_configuration_sha256=('c'*64);receipt_sha256=$receiptHash}
            $selectionPath=Join-Path $root 'admin/source-capture.json'
            [IO.File]::WriteAllText($selectionPath,($selection | ConvertTo-Json -Compress))
            $selectionHash=(Get-FileHash -LiteralPath $selectionPath).Hash.ToLowerInvariant()
            [IO.File]::WriteAllText((Join-Path $generation 'snapshot.db'),('sealed fixture '+$number))
            $metadata=@{schema='pcmrp-prepared-source-1';backendPublished=$false;capturedAtUtc='2026-10-21T14:09:20Z';
                receipt=@{instanceId=$ids.source;captureId=$capture;receiptSha256=$receiptHash};
                snapshotBytes=(Get-Item -LiteralPath (Join-Path $generation 'snapshot.db')).Length;
                snapshotSha256=(Get-FileHash -LiteralPath (Join-Path $generation 'snapshot.db')).Hash.ToLowerInvariant()}
            Write-PilotNewJson (Join-Path $generation 'generation.json') $metadata
            $prepared=@{schema='companion-source-prepared-1';instanceId=$ids.app;sourceInstanceId=$ids.source;requestId=$request;
                captureId=$capture;selectionSha256=$selectionHash;readerConfigurationSha256=('c'*64);
                generationId=(Get-FileHash -LiteralPath (Join-Path $generation 'generation.json')).Hash.ToLowerInvariant();
                snapshotSha256=$metadata.snapshotSha256;receiptSha256=$receiptHash;capturedAtUtc=$metadata.capturedAtUtc}
            [IO.File]::WriteAllText((Join-Path $operation 'setup.launch'),'companion-setup-1')
            Write-PilotNewJson (Join-Path $operation 'operation.json') $prepared
            Write-PilotNewJson (Join-Path $operation 'setup.result.json') @{schema='companion-setup-result-1';requestId=$request;operation='PrepareSource';exitCode=0;
                jobEmpty=$true;forcedStop=$false;operationVerified=$true;operationSha256=(Get-FileHash -LiteralPath (Join-Path $operation 'operation.json')).Hash;
                observedAtUtc='2026-10-21T14:09:30Z'}
            $staged=Stage-CompanionPreparedSource $owner $request $selectionHash
            $sent=Submit-CompanionSourceRefresh $owner $request
            $result=@{schema='companion-source-refresh-result-1';instance_id=$ids.app;source_instance_id=$ids.source;boot_id=$script:workingReady.boot_id;
                request_sha256=$sent.requestSha256;request_id=$sent.requestId;generation_id=$staged.generationId;cursor=($number+1).ToString();
                outcome='published';observed_at_utc='2026-10-21T14:10:00Z'}
            [IO.File]::WriteAllText((Join-Path $root 'runtime/source-refresh.json'),($result | ConvertTo-Json -Compress))
            $null=Read-CompanionRefreshCompletion $owner
            @{request=$request;capture=$capture;working=$working;decoded=$decoded;operation=$operation;generation=$generation;staged=$staged}
        })
        $old=$records[0]; $newer=@($records[1].request,$records[2].request)
        $claim=Join-Path $old.operation 'working-copy-removal'
        function Change-WorkingJson([string]$Path,[string]$Field,$Value) {
            $data=Read-PilotJson $Path; $data.$Field=$Value
            [IO.File]::WriteAllText($Path,($data | ConvertTo-Json -Depth 8 -Compress))
        }
    }
    It 'removes only the oldest raw copies after two newer acknowledgements and preserves sealed history' {
        $result=Remove-CompanionOlderWorkingCopy $owner $old.request $newer
        $result.sourceWorkingRemoved | Should Be $true; $result.decoderWorkingRemoved | Should Be $true
        Test-Path -LiteralPath $old.working | Should Be $false
        Test-Path -LiteralPath $old.decoded | Should Be $false
        foreach ($item in $records) {
            (Read-CompanionPublishedSource $owner $item.request).staged.captureId | Should Be $item.capture
            Test-Path -LiteralPath (Join-Path $item.generation 'capture.json') | Should Be $true
            Test-Path -LiteralPath (Join-Path $item.generation 'snapshot.db') | Should Be $true
        }
        foreach ($item in $records[1..2]) {
            (Read-CompanionWorkingCapture $item.working $ids.source $item.capture $item.staged.receiptSha256).files.Count | Should Be 6
            (Get-ChildItem -LiteralPath $item.decoded).Count | Should Be 5
        }
        { Remove-CompanionOlderWorkingCopy $owner $old.request $newer } | Should Throw 'retained evidence'
        (Read-CompanionWorkingRemoval $owner $old.request).captureId | Should Be $old.capture
    }
    It 'does not accept an incomplete or contradicted removal record: <fault>' -TestCases @(
        @{fault='missing'},@{fault='false'},@{fault='successor'},@{fault='intent'},@{fault='remaining'},@{fault='receipt'},
        @{fault='inventory'},@{fault='bytes'}
    ) {
        param($fault)
        $null=Remove-CompanionOlderWorkingCopy $owner $old.request $newer
        $complete=Join-Path $claim 'complete.json'
        switch ($fault) {
            'missing' { [IO.File]::Delete($complete) }
            'false' { Change-WorkingJson $complete decoderWorkingRemoved $false }
            'successor' { Change-WorkingJson $complete newerRequests @($newer[0],$newer[0]) }
            'intent' { Change-WorkingJson (Join-Path $claim 'intent.json') setupRequest ([guid]::NewGuid().ToString('N')) }
            'remaining' { $null=New-Item -ItemType Directory -Path $old.decoded }
            'receipt' { [IO.File]::AppendAllText((Join-Path $old.generation 'capture.json'),'changed') }
            default {
                $saved=Read-PilotJson (Join-Path $claim 'intent.json')
                if ($fault -eq 'inventory') { $saved.capture.files=@() } else { $saved.capture.bytes=1 }
                [IO.File]::WriteAllText((Join-Path $claim 'intent.json'),($saved | ConvertTo-Json -Depth 12))
            }
        }
        { Read-CompanionWorkingRemoval $owner $old.request } | Should Throw
    }
    It 'cannot remove one of the latest two or count the same newer request twice' {
        { Remove-CompanionOlderWorkingCopy $owner $records[1].request @($records[0].request,$records[2].request) } | Should Throw 'newer successful'
        { Remove-CompanionOlderWorkingCopy $owner $old.request @($records[2].request,$records[2].request) } | Should Throw 'distinct'
        { Remove-CompanionOlderWorkingCopy $owner $old.request @($records[2].request) } | Should Throw 'distinct'
        Assert-MockCalled Remove-Item -Exactly 0 -Scope It
    }
    It 'never prunes original migration history' {
        $policy.migrationCaptures[0].captureId=$old.capture
        [IO.File]::WriteAllText((Join-Path $root 'admin/source-retention.json'),($policy | ConvertTo-Json -Depth 5 -Compress))
        { Remove-CompanionOlderWorkingCopy $owner $old.request $newer } | Should Throw 'Original migration'
        Assert-MockCalled Remove-Item -Exactly 0 -Scope It
    }
    It 'cannot count separate publication requests for the same capture as two newer copies' {
        $script:workingAliasedPublication=Read-CompanionPublishedSource $owner $records[2].request
        $script:workingAliasedPublication.staged.captureId=$records[1].capture
        Mock Read-CompanionPublishedSource {
            if ($null -ne $script:workingAliasedPublication) { $script:workingAliasedPublication }
            else { & $script:workingPublishedReader $Owner $Request }
        } -ParameterFilter { $Request -ceq $records[2].request }
        { Remove-CompanionOlderWorkingCopy $owner $old.request $newer } | Should Throw 'distinct newer'
        Assert-MockCalled Remove-Item -Exactly 0 -Scope It
    }
    It 'rejects missing or uncertain acknowledgement <fault>' -TestCases @(@{fault='missing'},@{fault='not_confirmed'},@{fault='wrongGeneration'},@{fault='sameCursor'},@{fault='requestDigest'}) {
        param($fault)
        $resultPath=Join-Path $root ('admin/source-refresh/'+$records[2].request+'/result.json')
        if ($fault -eq 'missing') { [IO.File]::Delete($resultPath) }
        if ($fault -eq 'not_confirmed') { Change-WorkingJson $resultPath outcome 'not_confirmed' }
        if ($fault -eq 'wrongGeneration') { Change-WorkingJson $resultPath generation_id ('f'*64) }
        if ($fault -eq 'sameCursor') { Change-WorkingJson $resultPath cursor '3' }
        if ($fault -eq 'requestDigest') { Change-WorkingJson $resultPath request_sha256 ('f'*64) }
        { Remove-CompanionOlderWorkingCopy $owner $old.request $newer } | Should Throw
        Assert-MockCalled Remove-Item -Exactly 0 -Scope It
        Test-Path -LiteralPath $claim | Should Be $false
    }
    It 'requires terminal decoder cleanup even when publication is acknowledged' {
        Change-WorkingJson (Join-Path $old.operation 'setup.result.json') jobEmpty $false
        { Remove-CompanionOlderWorkingCopy $owner $old.request $newer } | Should Throw 'completion differs'
        Assert-MockCalled Remove-Item -Exactly 0 -Scope It
    }
    It 'keeps two complete newer working copies, not just their published snapshots' -TestCases @(@{kind='reader'},@{kind='decoder'}) {
        param($kind)
        $directory=if ($kind -eq 'reader') { $records[2].working } else { $records[2].decoded }
        [IO.File]::Delete((Join-Path $directory 'BOM.DBF'))
        { Remove-CompanionOlderWorkingCopy $owner $old.request $newer } | Should Throw
        Assert-MockCalled Remove-Item -Exactly 0 -Scope It
        Test-Path -LiteralPath $claim | Should Be $false
    }
    It 'checks every deletion target before removing any file: <fault>' -TestCases @(@{fault='readerBytes'},@{fault='decoderBytes'},@{fault='decoderExtra'},@{fault='decoderLink'},@{fault='receipt'},@{fault='snapshot'}) {
        param($fault)
        if ($fault -eq 'readerBytes') { [IO.File]::AppendAllText((Join-Path $old.working 'BOM.DBF'),'changed') }
        if ($fault -eq 'decoderBytes') { [IO.File]::AppendAllText((Join-Path $old.decoded 'BOM.DBF'),'changed') }
        if ($fault -eq 'decoderExtra') { [IO.File]::WriteAllText((Join-Path $old.decoded 'extra'),'retained') }
        if ($fault -eq 'decoderLink') { $null=New-Item -ItemType HardLink -Path (Join-Path $parent 'linked') -Target (Join-Path $old.decoded 'BOM.DBF') }
        if ($fault -eq 'receipt') { [IO.File]::AppendAllText((Join-Path $old.generation 'capture.json'),'changed') }
        if ($fault -eq 'snapshot') { [IO.File]::AppendAllText((Join-Path $root ('generations/'+$old.request+'/snapshot.db')),'changed') }
        { Remove-CompanionOlderWorkingCopy $owner $old.request $newer } | Should Throw
        Assert-MockCalled Remove-Item -Exactly 0 -Scope It
        Test-Path -LiteralPath $claim | Should Be $false
    }
    It 'retains partial-removal evidence without a false completion or automatic retry' {
        $script:workingRemovalFailure=$true
        { Remove-CompanionOlderWorkingCopy $owner $old.request $newer } | Should Throw 'Interrupted working removal'
        Test-Path -LiteralPath (Join-Path $claim 'intent.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $claim 'complete.json') | Should Be $false
        (Read-CompanionPublishedSource $owner $old.request).staged.captureId | Should Be $old.capture
        $script:workingRemovalFailure=$false
        { Remove-CompanionOlderWorkingCopy $owner $old.request $newer } | Should Throw 'retained evidence'
    }
    It 'retains provenance when decoder removal fails after the reader duplicate is gone' {
        $script:workingRemovalFailure=$true; $script:workingRemovalDirectory=$old.decoded
        { Remove-CompanionOlderWorkingCopy $owner $old.request $newer } | Should Throw 'Interrupted working removal'
        Test-Path -LiteralPath $old.working | Should Be $false
        Test-Path -LiteralPath (Join-Path $claim 'intent.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $claim 'complete.json') | Should Be $false
        (Read-CompanionPublishedSource $owner $old.request).staged.captureId | Should Be $old.capture
        Test-Path -LiteralPath (Join-Path $old.generation 'capture.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $old.generation 'generation.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $old.generation 'snapshot.db') | Should Be $true
        { Remove-CompanionOlderWorkingCopy $owner $old.request $newer } | Should Throw 'retained evidence'
    }
}
