# Real selection files, atomic replacement and interruption evidence. Reader and
# native preparation owners are substituted; their admission suites run separately.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','Set-UpPilotHost')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostRuntime','HostSetup','HostInstallation','HostSource','HostSourceRetention','HostAcquisition','HostSourcePreparation')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }

Describe 'Companion acquired source preparation' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $request=[guid]::NewGuid().ToString('N'); $previousRequest=[guid]::NewGuid().ToString('N')
        $journal=Join-Path $root ('admin/source-acquisitions/'+$request)
        $null=New-Item -ItemType Directory -Path $journal -Force
        $owner=@{root=$root;ids=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')};manifest=@{}}
        $selection=Join-Path $root 'admin/source-capture.json'
        $oldCapture=[guid]::NewGuid().ToString('N')
        $before=@{schema='companion-source-capture-1';instance_id=$owner.ids.app;source_instance_id=$owner.ids.source;
            capture_id=$oldCapture;reader_configuration_sha256=('a'*64);receipt_sha256=('b'*64)}
        Write-PilotNewJson $selection $before
        $beforeHash=(Get-FileHash -LiteralPath $selection).Hash
        $lockPath=Join-Path $root 'reader.lock'; [IO.File]::WriteAllText($lockPath,'')
        $script:preparationLockPath=$lockPath
        $script:preparationFault=''; $script:preparationInvocations=0
        $script:preparationAcquired=@{captureId=[guid]::NewGuid().ToString('N');readerConfigurationSha256=('a'*64);receiptSha256=('c'*64)}
        $script:preparationPriorCapture=$oldCapture
        $script:preparationReader=@{status=@{enabled=$false;running=0}}
        Mock Read-CompanionSourceReader { $script:preparationReader }
        Mock Read-CompanionSourceAcquisition { $script:preparationAcquired }
        Mock Open-CompanionReaderLock {
            [IO.FileStream]::new($script:preparationLockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        }
        Mock Read-CompanionPreparedSource {
            if ($script:preparationFault -eq 'previous') { throw 'Previous preparation is unverified' }
            $SelectionSha256 | Should Be $beforeHash.ToLowerInvariant()
            @{prepared=@{captureId=$script:preparationPriorCapture}}
        }
        Mock Get-PilotEntryHash { 'A'*64 }
        Mock Read-CompanionStagedSource { @{setupOperationSha256=('F'*64);generationId=('a'*64)} }
        Mock Assert-PilotDescriptor {}
        Mock Invoke-CompanionSetup {
            $script:preparationInvocations++
            $SourceRequest | Should Be $request
            $Operation | Should Be 'PrepareSource'
            (Read-PilotJson (Join-Path $Root 'admin/source-capture.json')).capture_id | Should Be $script:preparationAcquired.captureId
            # Host retains its exclusive reader lock throughout native decoding.
            { $unexpected=[IO.FileStream]::new($script:preparationLockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None); $unexpected.Dispose() } | Should Throw
            if ($script:preparationFault -eq 'native') { throw 'Native preparation failed' }
            @{requestId=$SourceRequest;operationSha256=('D'*64)}
        }
        Mock Stage-CompanionPreparedSource {
            if ($script:preparationFault -eq 'staging') { throw 'Staging interrupted' }
            $Request | Should Be $request
            $SelectionSha256 | Should Be (Get-FileHash -LiteralPath $selection).Hash.ToLowerInvariant()
            @{setupRequest=$Request;generationId=('e'*64)}
        }
    }
    It 'archives the previous selection and binds the new selection to one native request before staging' {
        $result=Prepare-CompanionAcquiredSource $owner $request $previousRequest
        $result.setupRequest | Should Be $request
        (Get-FileHash -LiteralPath (Join-Path $journal 'previous-selection.json')).Hash | Should Be $beforeHash
        (Read-PilotJson $selection).capture_id | Should Be $script:preparationAcquired.captureId
        (Get-FileHash -LiteralPath $selection).Hash | Should Be (Get-FileHash -LiteralPath (Join-Path $journal 'selection.json')).Hash
        (Read-PilotJson (Join-Path $journal 'prepared.json')).requestId | Should Be $request
        Test-Path -LiteralPath ($selection+'.pending') | Should Be $false
        $script:preparationInvocations | Should Be 1
        { Prepare-CompanionAcquiredSource $owner $request $previousRequest } | Should Throw 'retained work'
        $held=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None); $held.Dispose()
    }
    It 'cannot rotate a previous unresolved selection or reuse the same capture' {
        $script:preparationFault='previous'
        { Prepare-CompanionAcquiredSource $owner $request $previousRequest } | Should Throw 'unverified'
        $script:preparationFault=''; $script:preparationAcquired.captureId=$oldCapture
        { Prepare-CompanionAcquiredSource $owner $request $previousRequest } | Should Throw 'already the selected'
        (Get-FileHash -LiteralPath $selection).Hash | Should Be $beforeHash
        Test-Path -LiteralPath (Join-Path $journal 'preparation-intent.json') | Should Be $false
        $script:preparationInvocations | Should Be 0
    }
    It 'retains old and pending new selection when atomic replacement is blocked' {
        $held=[IO.FileStream]::new($selection,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        try { { Prepare-CompanionAcquiredSource $owner $request $previousRequest } | Should Throw } finally { $held.Dispose() }
        (Get-FileHash -LiteralPath $selection).Hash | Should Be $beforeHash
        Test-Path -LiteralPath ($selection+'.pending') | Should Be $true
        Test-Path -LiteralPath (Join-Path $journal 'previous-selection.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $journal 'prepared.json') | Should Be $false
        { Prepare-CompanionAcquiredSource $owner $request $previousRequest } | Should Throw 'retained work'
        $script:preparationInvocations | Should Be 0
    }
    It 'requires completed maintained preparation before advancing to another acquisition: <fault>' -TestCases @(
        @{fault='missing'},@{fault='generation'},@{fault='selection'},@{fault='none'}
    ) {
        param($fault)
        $priorJournal=Join-Path $root ('admin/source-acquisitions/'+$previousRequest)
        $null=New-Item -ItemType Directory -Path $priorJournal
        if ($fault -ne 'missing') {
            $prior=@{schema='companion-acquisition-prepared-1';instanceId=$owner.ids.app;sourceInstanceId=$owner.ids.source;
                requestId=$previousRequest;selectionSha256=$beforeHash.ToLowerInvariant();setupOperationSha256=('F'*64);generationId=('a'*64);readerDisabled=$true}
            if ($fault -eq 'generation') { $prior.generationId='b'*64 }
            if ($fault -eq 'selection') { $prior.selectionSha256='c'*64 }
            Write-PilotNewJson (Join-Path $priorJournal 'prepared.json') $prior
        }
        if ($fault -eq 'none') {
            (Prepare-CompanionAcquiredSource $owner $request $previousRequest).setupRequest | Should Be $request
        } else {
            { Prepare-CompanionAcquiredSource $owner $request $previousRequest } | Should Throw
            (Get-FileHash -LiteralPath $selection).Hash | Should Be $beforeHash
            Test-Path -LiteralPath (Join-Path $journal 'preparation-intent.json') | Should Be $false
            $script:preparationInvocations | Should Be 0
        }
    }
    It 'retains a failed <fault> phase without retrying or publishing' -TestCases @(@{fault='native'},@{fault='staging'}) {
        param($fault)
        $script:preparationFault=$fault
        { Prepare-CompanionAcquiredSource $owner $request $previousRequest } | Should Throw
        (Read-PilotJson $selection).capture_id | Should Be $script:preparationAcquired.captureId
        Test-Path -LiteralPath (Join-Path $journal 'prepared.json') | Should Be $false
        { Prepare-CompanionAcquiredSource $owner $request $previousRequest } | Should Throw 'retained work'
        $script:preparationInvocations | Should Be 1
    }
    It 'does not start native preparation if the reader is enabled or its lock is occupied' {
        $script:preparationReader.status.enabled=$true
        { Prepare-CompanionAcquiredSource $owner $request $previousRequest } | Should Throw 'disabled'
        $script:preparationReader.status.enabled=$false
        $held=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try { { Prepare-CompanionAcquiredSource $owner $request $previousRequest } | Should Throw } finally { $held.Dispose() }
        $script:preparationInvocations | Should Be 0
        (Get-FileHash -LiteralPath $selection).Hash | Should Be $beforeHash
    }
}
