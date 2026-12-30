# Real publication files and immutable journals; OS ownership and the separately
# tested packaged publisher are substituted. No operational data is accessed.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
. (Join-Path $PSScriptRoot '../probes/policy-service/update/PayloadUpdate.ps1')
foreach ($name in @('HostSecurity','HostRuntime','HostSetup','HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostLibraryCredential','HostLibraryCommand')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
$publicationModule=Join-Path $PSScriptRoot 'HostLibraryPublication.ps1'
if (Test-Path -LiteralPath $publicationModule) { . $publicationModule }

function Complete-TestLibraryPublication($Owner, $Selection, [string]$RequestId) {
    $root=$Owner.root;$generation=$Selection.generation_id
    $active=[ordered]@{schema='companion-library-publication-1';instance_id=$Owner.ids.app;resource_id=$Selection.resource_id;
        generation_id=$generation;publication_id=([guid]$RequestId).ToString('D')}
    $journal=[ordered]@{}
    foreach ($key in $active.Keys) { $journal[$key]=$active[$key] }
    $journal.attempt_id=$Selection.attempt_id;$journal.request_sha256=$Selection.request_sha256;$journal.expected_generation=$Selection.expected_generation
    $operation=Join-Path $root ('admin/operations/'+$RequestId)
    $publication=Join-Path $root ('library/publications/'+$RequestId)
    foreach ($path in @($operation,$publication)) { New-Item -ItemType Directory -Path $path | Out-Null }
    foreach ($name in @('started','complete')) { Write-PilotNewJson (Join-Path $publication ($name+'.json')) $journal }
    Write-PilotNewJson (Join-Path $root ('library/generations/'+$generation+'/published.json')) $active
    [IO.File]::WriteAllText((Join-Path $root 'library/active.json'),($active|ConvertTo-Json -Compress))
    $digest=(Get-FileHash -LiteralPath (Join-Path $root 'admin/library-publication.json')).Hash.ToLowerInvariant()
    [IO.File]::WriteAllText((Join-Path $operation 'selection.sha256'),$digest)
    [IO.File]::WriteAllText((Join-Path $operation 'setup.launch'),'companion-setup-1')
    $pdfs=@(Get-ChildItem -LiteralPath (Join-Path $root ('library/generations/'+$generation+'/generation/files')) -File)
    Write-PilotNewJson (Join-Path $operation 'operation.json') @{
        schema='companion-library-published-1';instanceId=$Owner.ids.app;resourceId=$Selection.resource_id;requestId=$RequestId;
        selectionSha256=$digest;generationId=$generation;pdfCount=$pdfs.Count;pdfBytes=($pdfs|Measure-Object Length -Sum).Sum
    }
    $result=@{schema='companion-setup-result-1';requestId=$RequestId;operation='PublishLibrary';exitCode=0;
        jobEmpty=$true;forcedStop=$false;operationVerified=$true;
        operationSha256=(Get-FileHash -LiteralPath (Join-Path $operation 'operation.json')).Hash;observedAtUtc='2026-11-02T17:00:00Z'}
    Write-PilotNewJson (Join-Path $operation 'setup.result.json') $result
    return $result
}

Describe 'Stopped service library successor publication' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $attempt=[guid]::NewGuid().ToString('N');$instance=[guid]::NewGuid().ToString('D');$resource=[guid]::NewGuid().ToString('D')
        $candidateRoot=Join-Path $root ('runtime/library/attempts/'+$attempt)
        foreach ($directory in @('admin/operations','admin/library-commands','backend','library/generations','library/publications',
            ('runtime/library/attempts/'+$attempt+'/generation/files'))) {
            New-Item -ItemType Directory -Path (Join-Path $root $directory) -Force | Out-Null
        }
        $owner=@{root=$root;ids=@{app=$instance};state=@{packageIdentity=('A'*64)};plan=@{};
            manifest=@{files=@(@{path='setup-host/Pcmrp.CompanionSetup.exe';sha256=('A'*64)})}}
        $worker=@{configurationSha256=('b'*64);packages=@('A'*64);template=@{resource_id=$resource};
            origin=@{installed=@{generationId=('c'*64);setupRequest=[guid]::NewGuid().ToString('N')}}}
        $request=Join-Path $candidateRoot 'request.json';Write-PilotNewJson $request @{fixture='child request'}
        $requestSha=(Get-FileHash -LiteralPath $request).Hash.ToLowerInvariant()
        [IO.File]::WriteAllText((Join-Path $candidateRoot 'generation/generation.json'),'candidate metadata')
        $generation=(Get-FileHash -LiteralPath (Join-Path $candidateRoot 'generation/generation.json')).Hash.ToLowerInvariant()
        $pdf=Join-Path $candidateRoot ('generation/files/'+('d'*32)+'.pdf');[IO.File]::WriteAllText($pdf,'retained original')
        Write-PilotNewJson (Join-Path $candidateRoot 'completed.json') @{
            schema='companion-library-completed-1';attempt_id=$attempt;instance_id=$instance;configuration_sha256=$requestSha;
            resource_id=$resource;generation_id=$generation;pdf_count=1;pdf_bytes=(Get-Item $pdf).Length;
            completed_at='2026-10-30T22:40:00Z';published=$false
        }
        $script:publicationRecord=@{directory=(Join-Path $root ('admin/library-commands/'+$attempt));sha256=('e'*64)}
        $script:publicationResult=@{normalExit=$true;cleanupVerified=$true}
        $script:publicationRetirement=@{normalExit=$true;childRequestSha256=$requestSha.ToUpperInvariant()};$script:publicationStopped=$true
        Mock Read-CompanionLibraryCommandRecord { $script:publicationRecord }
        Mock Read-CompanionLibraryCommandResult { $script:publicationResult }
        Mock Read-CompanionLibraryCommandRetirement { $script:publicationRetirement }
        Mock Read-CompanionGatewayEnrollment { @{phase='disabled'} }
        Mock Assert-CompanionWorkerUpdateStopped { if (-not $script:publicationStopped) { throw 'Not stopped' } }
        Mock Assert-PilotTreeAccess {}
        Mock Set-PilotTreeAccess {}
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path | Out-Null }
        $oldGenerationRoot=Join-Path $root 'old-generation'
        New-Item -ItemType Directory -Path (Join-Path $oldGenerationRoot 'files') | Out-Null
        [IO.File]::WriteAllText((Join-Path $oldGenerationRoot 'generation.json'),'previous metadata')
        [IO.File]::WriteAllText((Join-Path $oldGenerationRoot 'files/previous.pdf'),'previous original')
        $previous=(Get-FileHash -LiteralPath (Join-Path $oldGenerationRoot 'generation.json')).Hash.ToLowerInvariant()
        $worker.origin.installed.generationId=$previous
        $oldParent=Join-Path $root ('library/generations/'+$previous)
        New-Item -ItemType Directory -Path $oldParent | Out-Null
        Move-Item -LiteralPath $oldGenerationRoot -Destination (Join-Path $oldParent 'generation')
        $oldSelection=@{schema='companion-library-publish-1';instance_id=$instance;resource_id=$resource;
            attempt_id=[guid]::NewGuid().ToString('N');attempt_origin='imported';request_sha256=('f'*64);
            generation_id=$previous;expected_generation=$null}
        Write-PilotNewJson (Join-Path $root 'admin/library-publication.json') $oldSelection
        $initialResult=Complete-TestLibraryPublication $owner $oldSelection $worker.origin.installed.setupRequest
        $worker.origin.installed.attemptId=$oldSelection.attempt_id
        $worker.origin.installed.requestSha256=$oldSelection.request_sha256
        $worker.origin.installed.setupOperationSha256=$initialResult.operationSha256
        Write-PilotNewJson (Join-Path $root 'admin/source-cycle-state.json') @{cursor=13}
        New-Item -ItemType Directory -Path $script:publicationRecord.directory | Out-Null
        Write-PilotNewJson (Join-Path $script:publicationRecord.directory 'retired.json') @{normalExit=$true}
        $script:publicationContext=@{owner=$owner;candidate=$candidateRoot}
        $script:publicationNativeFailure=$false
        Mock Invoke-CompanionSetup {
            if ($script:publicationNativeFailure) { throw 'Native publisher failed; inspect retained operation' }
            $context=$script:publicationContext;$selection=Read-PilotRuntimeJson (Join-Path $context.owner.root 'admin/library-publication.json')
            $destination=Join-Path $context.owner.root ('library/generations/'+$selection.generation_id)
            New-Item -ItemType Directory -Path $destination | Out-Null
            Copy-Item -LiteralPath (Join-Path $context.candidate 'generation') -Destination $destination -Recurse
            Complete-TestLibraryPublication $context.owner $selection ([guid]::NewGuid().ToString('N'))
        }
    }
    It 'reads a normally completed fixed candidate without changing files or publishing' {
        $before=@(Get-ChildItem $root -Recurse -File).Count
        $selected=Read-CompanionLibraryCandidate $owner $worker $attempt $requestSha $generation
        $selected.pdfCount | Should Be 1
        $selected.pdfBytes | Should Be (Get-Item $pdf).Length
        $selected.files.Count | Should Be 2
        @(Get-ChildItem $root -Recurse -File).Count | Should Be $before
    }
    It 'accepts the actual Python completion timestamp with an explicit UTC offset' {
        $path=Join-Path $candidateRoot 'completed.json';$value=Read-PilotRuntimeJson $path
        $value.completed_at='2026-10-30T22:41:22.727405+00:00'
        [IO.File]::WriteAllText($path,($value|ConvertTo-Json -Compress))
        (Read-CompanionLibraryCandidate $owner $worker $attempt $requestSha $generation).pdfCount | Should Be 1
    }
    It 'rejects candidate failure, changed pins and invalid scalar types: <fault>' -TestCases @(
        @{fault='abnormal'},@{fault='request'},@{fault='generation'},@{fault='schema'},@{fault='published'},
        @{fault='count'},@{fault='bytes'},@{fault='resource'},@{fault='timestamp'},@{fault='failed'},@{fault='pending'},@{fault='extra-file'}
    ) {
        param($fault)
        $completed=Join-Path $candidateRoot 'completed.json';$value=Read-PilotRuntimeJson $completed
        switch ($fault) {
            'abnormal' { $script:publicationResult.normalExit=$false }
            'request' { [IO.File]::AppendAllText($request,'changed') }
            'generation' { [IO.File]::AppendAllText((Join-Path $candidateRoot 'generation/generation.json'),'changed') }
            'schema' { $value.schema=$true }
            'published' { $value.published=0 }
            'count' { $value.pdf_count=$true }
            'bytes' { $value.pdf_bytes=999 }
            'resource' { $value.resource_id=[guid]::NewGuid().ToString('D') }
            'timestamp' { $value.completed_at='yesterday' }
            'failed' { [IO.File]::WriteAllText((Join-Path $candidateRoot 'failed.json'),'retained') }
            'pending' { [IO.File]::WriteAllText((Join-Path $candidateRoot 'process.pending'),'retained') }
            'extra-file' { [IO.File]::WriteAllText((Join-Path $candidateRoot 'generation/files/extra.txt'),'retained') }
        }
        [IO.File]::WriteAllText($completed,($value|ConvertTo-Json -Compress))
        { Read-CompanionLibraryCandidate $owner $worker $attempt $requestSha $generation } | Should Throw
    }
    It 'publishes once under stopped ownership and preserves previous content and source bytes' {
        $oldPdf=Join-Path $oldParent 'generation/files/previous.pdf';$oldHash=(Get-FileHash $oldPdf).Hash
        $sourceHash=(Get-FileHash (Join-Path $root 'admin/source-cycle-state.json')).Hash
        $result=Publish-CompanionLibraryGeneration $owner $worker $attempt $requestSha $generation $previous
        $result.published | Should Be $true
        $result.generationId | Should Be $generation
        (Read-PilotRuntimeJson (Join-Path $root 'library/active.json')).generation_id | Should Be $generation
        (Get-FileHash $oldPdf).Hash | Should Be $oldHash
        (Get-FileHash (Join-Path $root 'admin/source-cycle-state.json')).Hash | Should Be $sourceHash
        { Publish-CompanionLibraryGeneration $owner $worker $attempt $requestSha $generation $previous } | Should Throw
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 1
        Read-CompanionLibraryPublicationHistory $owner $worker (Read-PilotRuntimeJson (Join-Path $root 'library/active.json'))
    }
    It 'refuses running services before creating publication state' {
        $script:publicationStopped=$false
        { Publish-CompanionLibraryGeneration $owner $worker $attempt $requestSha $generation $previous } | Should Throw 'Not stopped'
        (Test-Path (Join-Path $root 'admin/library-publications')) | Should Be $false
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 0
    }
    It 'preserves failed native publication intent and blocks retry' {
        $script:publicationNativeFailure=$true
        { Publish-CompanionLibraryGeneration $owner $worker $attempt $requestSha $generation $previous } | Should Throw 'Native publisher failed'
        (Test-Path (Join-Path $root ('admin/library-publications/'+$attempt+'/intent.json'))) | Should Be $true
        (Test-Path (Join-Path $root ('admin/library-publications/'+$attempt+'/complete.json'))) | Should Be $false
        { Publish-CompanionLibraryGeneration $owner $worker $attempt $requestSha $generation $previous } | Should Throw
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 1
    }
    It 'detects damage to completed publication evidence: <fault>' -TestCases @(
        @{fault='complete-type'},@{fault='selection'},@{fault='old-selection'},@{fault='retirement'},@{fault='native-result'},@{fault='old-active'}
    ) {
        param($fault)
        $null=Publish-CompanionLibraryGeneration $owner $worker $attempt $requestSha $generation $previous
        $journal=Join-Path $root ('admin/library-publications/'+$attempt)
        switch ($fault) {
            'complete-type' {
                $path=Join-Path $journal 'complete.json';$value=Read-PilotRuntimeJson $path;$value.published=1
                [IO.File]::WriteAllText($path,($value|ConvertTo-Json -Compress))
            }
            'selection' { [IO.File]::AppendAllText((Join-Path $journal 'selection.json'),'changed') }
            'old-selection' { [IO.File]::AppendAllText((Join-Path $journal 'previous-selection.json'),'changed') }
            'retirement' { [IO.File]::AppendAllText((Join-Path $script:publicationRecord.directory 'retired.json'),'changed') }
            'native-result' {
                $done=Read-PilotRuntimeJson (Join-Path $journal 'complete.json')
                [IO.File]::AppendAllText((Join-Path $root ('admin/operations/'+$done.setupRequest+'/operation.json')),'changed')
            }
            'old-active' { [IO.File]::AppendAllText((Join-Path $journal 'previous-active.json'),'changed') }
        }
        { Read-CompanionLibraryPublicationHistory $owner $worker (Read-PilotRuntimeJson (Join-Path $root 'library/active.json')) } | Should Throw
    }
    It 'refuses drift and incomplete ownership before publication: <fault>' -TestCases @(
        @{fault='not-retired'},@{fault='wrong-current'},@{fault='native-operation'},@{fault='pending'},@{fault='halted'},@{fault='live-command'},@{fault='history'}
    ) {
        param($fault)
        switch ($fault) {
            'not-retired' { $script:publicationRetirement.normalExit=$false }
            'wrong-current' { $previous='a'*64 }
            'native-operation' { [IO.File]::AppendAllText((Join-Path $root ('admin/operations/'+$worker.origin.installed.setupRequest+'/operation.json')),'changed') }
            'pending' { [IO.File]::WriteAllText((Join-Path $root 'library/pending.json'),'retained') }
            'halted' { [IO.File]::WriteAllText((Join-Path $root 'runtime/library/halted.json'),'retained') }
            'live-command' { [IO.File]::WriteAllText((Join-Path $root 'backend/library-acquisition.json'),'retained') }
            'history' { New-Item -ItemType Directory -Path (Join-Path $root ('admin/library-publications/'+[guid]::NewGuid().ToString('N'))) -Force | Out-Null }
        }
        { Publish-CompanionLibraryGeneration $owner $worker $attempt $requestSha $generation $previous } | Should Throw
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 0
    }
}
