# Real synthetic manifests, native completion records and copied bytes. Only
# administrator ACL transitions are substituted; no source task or service runs.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostSecurity','HostRuntime','HostSetup','HostInstallation')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }
if (Test-Path -LiteralPath (Join-Path $PSScriptRoot 'HostSource.ps1')) { . (Join-Path $PSScriptRoot 'HostSource.ps1') }
$script:sourceCopyImplementation=(Get-Command Copy-CompanionPinnedInput).ScriptBlock

Describe 'Companion prepared source staging' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $ids=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}
        $request=[guid]::NewGuid().ToString('N'); $capture=[guid]::NewGuid().ToString('N')
        $operation=Join-Path $root ('admin/operations/'+$request)
        $source=Join-Path $operation 'generation'; $destination=Join-Path $root ('generations/'+$request)
        foreach ($path in @($source,(Join-Path $root 'backend'),(Join-Path $root 'generations'))) { $null=New-Item -ItemType Directory -Path $path -Force }
        foreach ($pair in @(@('admin/service.id','app'),@('admin/cluster.id','database'),@('admin/source-instance.id','source'),@('backend/instance.id','app'),@('backend/source-instance.id','source'))) {
            [IO.File]::WriteAllText((Join-Path $root $pair[0]),$ids[$pair[1]])
        }
        $selection=@{schema='companion-source-capture-1';instance_id=$ids.app;source_instance_id=$ids.source;capture_id=$capture;reader_configuration_sha256=('a'*64);receipt_sha256=('b'*64)}
        $selectionPath=Join-Path $root 'admin/source-capture.json'
        Write-PilotNewJson $selectionPath $selection
        $selectionHash=(Get-FileHash -LiteralPath $selectionPath).Hash.ToLowerInvariant()
        [IO.File]::WriteAllBytes((Join-Path $source 'snapshot.db'),[byte[]]@(1,2,3,4))
        $metadata=@{schema='pcmrp-prepared-source-1';backendPublished=$false;capturedAtUtc='2026-10-21T14:09:20.0974431Z';
            receipt=@{instanceId=$ids.source;captureId=$capture;receiptSha256=('b'*64)};rows=@{partmast=2;bom=1;sales=1;invoices=0};
            purchases=@{open=1;excluded=0};snapshotBytes=4;snapshotSha256=(Get-FileHash -LiteralPath (Join-Path $source 'snapshot.db')).Hash.ToLowerInvariant()}
        $prepared=@{schema='companion-source-prepared-1';instanceId=$ids.app;sourceInstanceId=$ids.source;requestId=$request;
            captureId=$capture;selectionSha256=$selectionHash;readerConfigurationSha256=('a'*64);generationId='';snapshotSha256=$metadata.snapshotSha256;
            receiptSha256=('b'*64);capturedAtUtc=$metadata.capturedAtUtc}
        [IO.File]::WriteAllText((Join-Path $operation 'setup.launch'),'companion-setup-1')
        function Save-SourceFixture {
            [IO.File]::WriteAllText((Join-Path $source 'generation.json'),($metadata | ConvertTo-Json -Depth 8 -Compress))
            $prepared.generationId=(Get-FileHash -LiteralPath (Join-Path $source 'generation.json')).Hash.ToLowerInvariant()
            [IO.File]::WriteAllText((Join-Path $operation 'operation.json'),($prepared | ConvertTo-Json -Compress))
            $completion=@{schema='companion-setup-result-1';requestId=$request;operation='PrepareSource';exitCode=0;jobEmpty=$true;
                forcedStop=$false;operationVerified=$true;operationSha256=(Get-FileHash -LiteralPath (Join-Path $operation 'operation.json')).Hash;observedAtUtc='2026-10-21T14:09:30.181Z'}
            [IO.File]::WriteAllText((Join-Path $operation 'setup.result.json'),($completion | ConvertTo-Json -Compress))
        }
        Save-SourceFixture
        $identities=@{app='S-1-5-80-1-2-3-4-5';database='S-1-5-80-1-2-3-4-6';pool='S-1-5-82-1-2-3-4-7'}
        $owner=@{root=$root;ids=$ids;plan=(Get-CompanionAccessPlan $identities)}
        Mock Assert-PilotDescriptor {}
        $script:sourceCopyFails=$false
        Mock Copy-CompanionPinnedInput {
            if ($script:sourceCopyFails) { throw 'Interrupted copy' }
            & $script:sourceCopyImplementation $Source $Target $Bytes $Sha256
        } -ParameterFilter { $Target.EndsWith('snapshot.db') }
        Mock New-PilotDirectory { if (Test-Path -LiteralPath $Path) { throw 'Existing destination' }; $null=New-Item -ItemType Directory -Path $Path }
        Mock Set-PilotTreeAccess {
            # Grant happens only after every required file is present.
            $selected=Join-Path $Root $Relative
            $manifest=Read-PilotJson (Join-Path $selected 'generation.json')
            $expected=if ($manifest.partMasterProjection -ceq 'partmast-native-revision-v3') {3} else {2}
            (Get-ChildItem -LiteralPath $selected).Count | Should Be $expected
            if ($expected -eq 3) { (Test-CompanionGenerationBomSource $selected $manifest) | Should Be $true }
            (Get-FileHash -LiteralPath (Join-Path $selected 'generation.json')).Hash | Should Be $prepared.generationId.ToUpperInvariant()
            (Get-FileHash -LiteralPath (Join-Path $selected 'snapshot.db')).Hash | Should Be $prepared.snapshotSha256.ToUpperInvariant()
        }
    }
    It 'publishes only the two captured native BOM members with the authenticated snapshot' {
        $metadata.partMasterProjection='partmast-native-revision-v3'
        $metadata.receipt.storedByteIdentityVerified=$true
        $private=Join-Path $source 'source'
        $null=New-Item -ItemType Directory -Path $private
        $metadata.receipt.files=@(foreach ($name in @('BOM.DBF','BOM.FPT','PARTMAST.DBF','RTMPLATE.DBF')) {
            $f=Join-Path $private $name
            [IO.File]::WriteAllText($f,('synthetic '+$name))
            @{name=$name;bytes=(Get-Item $f).Length;sha256=(Get-FileHash $f).Hash;lastWriteUtcTicks=(Get-Item $f).LastWriteTimeUtc.Ticks}
        })
        Save-SourceFixture
        $null=Stage-CompanionPreparedSource $owner $request $selectionHash
        ((Get-ChildItem -LiteralPath (Join-Path $destination 'source') -File -Name | Sort-Object) -join ',') | Should Be 'BOM.DBF,BOM.FPT'
        [IO.File]::AppendAllText((Join-Path $destination 'source/BOM.FPT'),'tamper')
        { Test-CompanionGenerationBomSource $destination $metadata } | Should Throw 'differs from its capture'
    }
    It 'refuses an incomplete native source before granting read access' {
        $metadata.partMasterProjection='partmast-native-revision-v3'
        $metadata.receipt.storedByteIdentityVerified=$true
        $metadata.receipt.files=@(@{name='BOM.DBF';bytes=10;sha256=('A'*64);lastWriteUtcTicks=638789100000000000L})
        Save-SourceFixture
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw 'native BOM table'
        Assert-MockCalled Set-PilotTreeAccess -Exactly 0 -Scope It
    }
    It 'stages the nested native generation once without changing its acquisition evidence' {
        # The actual installed failure was parsing this nested object as a flat runtime record.
        { Read-PilotRuntimeJson (Join-Path $source 'generation.json') } | Should Throw
        $value=Stage-CompanionPreparedSource $owner $request $selectionHash
        $value.storageKey | Should Be $request
        $value.generationId | Should Be $prepared.generationId
        $value.capturedAtUtc | Should Be $metadata.capturedAtUtc
        $value.published | Should Be $false
        $value.selectionSha256 | Should Be $selectionHash
        $value.setupOperationSha256 | Should Be (Get-FileHash -LiteralPath (Join-Path $operation 'operation.json')).Hash
        (Get-FileHash -LiteralPath (Join-Path $source 'snapshot.db')).Hash | Should Be $prepared.snapshotSha256.ToUpperInvariant()
        (Read-PilotRuntimeJson (Join-Path $operation 'staging.json')).storageKey | Should Be $request
        Assert-MockCalled Set-PilotTreeAccess -Exactly 1 -Scope It -ParameterFilter { $Relative -ceq ('generations/'+$request) }
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw
    }
    It 'stages a reviewed snapshot once under its original capture date and explicit review provenance' {
        $owner.state=@{packageIdentity=('A'*64)}
        $previous=[guid]::NewGuid().ToString('N')
        $metadata.receipt.schema='pcmrp-reviewed-source-handoff-1'
        $metadata.receipt.isolatedInstanceId=[guid]::NewGuid().ToString('D')
        $metadata.receipt.isolatedGenerationId='c'*64
        $metadata.receipt.releaseVerificationSha256='d'*64
        $metadata.receipt.coordinatedCutSha256='e'*64
        $metadata.receipt.expectedPredecessor='f'*64
        $metadata.receipt.backendManifest=$owner.state.packageIdentity
        $metadata.receipt.storedByteIdentityVerified=$true
        Save-SourceFixture
        $request=[guid]::NewGuid().ToString('N')
        { Stage-CompanionReviewedSource $owner $request $source $prepared.generationId ('0'*64) $previous } | Should Throw 'intended handoff'
        $value=Stage-CompanionReviewedSource $owner $request $source $prepared.generationId ('f'*64) $previous
        $value.previousNativeRequest | Should Be $previous
        $value.capturedAtUtc | Should Be '2026-10-21T14:09:20.0974431Z'
        (Read-CompanionStagedSource $owner $request).snapshotSha256 | Should Be $metadata.snapshotSha256
        (Get-FileHash -LiteralPath $selectionPath).Hash | Should Be $selectionHash.ToUpperInvariant()
        { Stage-CompanionReviewedSource $owner ([guid]::NewGuid().ToString('N')) $source $prepared.generationId ('f'*64) $previous } | Should Throw 'retained work'
        [IO.File]::AppendAllText((Join-Path $root ('generations/'+$request+'/snapshot.db')),'tampered')
        { Read-CompanionStagedSource $owner $request } | Should Throw 'snapshot changed'
    }
    It 'reads staged provenance after a later capture selection replaces the global input' {
        $value=Stage-CompanionPreparedSource $owner $request $selectionHash
        [IO.File]::WriteAllText($selectionPath,'{"later":"selection"}')
        (Read-CompanionStagedSource $owner $request).generationId | Should Be $value.generationId
        $record=Read-PilotRuntimeJson (Join-Path $operation 'staging.json')
        $record.captureId=[guid]::NewGuid().ToString('N')
        [IO.File]::WriteAllText((Join-Path $operation 'staging.json'),($record | ConvertTo-Json -Compress))
        { Read-CompanionStagedSource $owner $request } | Should Throw 'provenance changed'
    }
    It 'refuses a changed selection before creating or granting a generation' {
        { Stage-CompanionPreparedSource $owner $request ('c'*64) } | Should Throw
        Test-Path -LiteralPath $destination | Should Be $false
        Assert-MockCalled New-PilotDirectory -Exactly 0 -Scope It
        Assert-MockCalled Set-PilotTreeAccess -Exactly 0 -Scope It
    }
    It 'refuses prepared <field> mismatch before staging' -TestCases @(
        @{field='instanceId';value='10000000-0000-0000-0000-000000000001'},
        @{field='sourceInstanceId';value='10000000-0000-0000-0000-000000000001'},
        @{field='requestId';value='10000000000000000000000000000001'},
        @{field='captureId';value='10000000000000000000000000000001'},
        @{field='selectionSha256';value=('d'*64)},@{field='readerConfigurationSha256';value=('d'*64)},
        @{field='snapshotSha256';value=('d'*64)},@{field='receiptSha256';value=('d'*64)},
        @{field='capturedAtUtc';value='2026-10-21T14:10:00Z'}
    ) {
        param($field,$value)
        $prepared[$field]=$value; Save-SourceFixture
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw
        Test-Path -LiteralPath $destination | Should Be $false
    }
    It 'refuses malformed metadata <field>=<value> even with matching completion hashes' -TestCases @(
        @{field='backendPublished';value='false'},@{field='backendPublished';value=$true},
        @{field='snapshotBytes';value=0},@{field='snapshotBytes';value=1073741825L},@{field='snapshotBytes';value='4'},
        @{field='capturedAtUtc';value='invalid'}
    ) {
        param($field,$value)
        $metadata[$field]=$value
        if ($field -ceq 'capturedAtUtc') { $prepared.capturedAtUtc=$value }
        Save-SourceFixture
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw
        Test-Path -LiteralPath $destination | Should Be $false
    }
    It 'refuses a different <field> in the nested receipt' -TestCases @(@{field='instanceId'},@{field='captureId'},@{field='receiptSha256'}) {
        param($field)
        $metadata.receipt[$field]='changed'; Save-SourceFixture
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw
        Test-Path -LiteralPath $destination | Should Be $false
    }
    It 'refuses tampered <file> bytes against the native completion' -TestCases @(@{file='operation.json'},@{file='setup.result.json'},@{file='generation/generation.json'},@{file='generation/snapshot.db'}) {
        param($file)
        [IO.File]::AppendAllText((Join-Path $operation $file),'changed')
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw
        Test-Path -LiteralPath $destination | Should Be $false
    }
    It 'refuses hard-linked sealed snapshot bytes' {
        $null=New-Item -ItemType HardLink -Path (Join-Path $root 'snapshot-link.db') -Target (Join-Path $source 'snapshot.db')
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw
        Test-Path -LiteralPath $destination | Should Be $false
    }
    It 'refuses incomplete native cleanup <field> before copying' -TestCases @(
        @{field='exitCode';value=1},@{field='jobEmpty';value=$false},
        @{field='forcedStop';value=$true},@{field='operationVerified';value=$false}
    ) {
        param($field,$value)
        $path=Join-Path $operation 'setup.result.json'
        $completion=Read-PilotRuntimeJson $path; $completion.$field=$value
        [IO.File]::WriteAllText($path,($completion | ConvertTo-Json -Compress))
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw
        Assert-MockCalled New-PilotDirectory -Exactly 0 -Scope It
    }
    It 'rejects an occupied storage claim even without a staging receipt' {
        $null=New-Item -ItemType Directory -Path $destination
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw 'retained work'
        Assert-MockCalled Copy-CompanionPinnedInput -Exactly 0 -Scope It
    }
    It 'retains interrupted copies and refuses adoption on retry' {
        $script:sourceCopyFails=$true
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw 'Interrupted copy'
        Test-Path -LiteralPath (Join-Path $destination 'generation.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $operation 'staging.json') | Should Be $false
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw
        Assert-MockCalled Set-PilotTreeAccess -Exactly 0 -Scope It
    }
    It 'retains a permission failure without recording success or changing another generation' {
        $other=Join-Path $root 'generations/other'; $null=New-Item -ItemType Directory -Path $other
        [IO.File]::WriteAllText((Join-Path $other 'retained'),'unchanged')
        Mock Set-PilotTreeAccess { throw 'Permission transition failed' }
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw 'Permission transition failed'
        Test-Path -LiteralPath (Join-Path $destination 'snapshot.db') | Should Be $true
        Test-Path -LiteralPath (Join-Path $operation 'staging.json') | Should Be $false
        [IO.File]::ReadAllText((Join-Path $other 'retained')) | Should Be 'unchanged'
        { Stage-CompanionPreparedSource $owner $request $selectionHash } | Should Throw
    }
}
