# Successor publication under the existing exclusive gateway operation lock.
# No acquisition, credentials, source writes, service control or automatic retry.
function Assert-CompanionLibraryDigest($Value) {
    if ($Value -isnot [string] -or $Value -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Invalid exact library digest.' }
}

function Read-CompanionLibraryCandidate($Owner, $Worker, [string]$Attempt, [string]$RequestSha256, [string]$GenerationId) {
    Assert-PilotUuid $Attempt 'N'
    Assert-CompanionLibraryDigest $RequestSha256
    Assert-CompanionLibraryDigest $GenerationId
    $record=Read-CompanionLibraryCommandRecord $Owner $Worker $Attempt
    $terminal=Read-CompanionLibraryCommandResult $Owner $Worker $record
    if ($null -eq $terminal -or -not $terminal.cleanupVerified -or -not $terminal.normalExit) {
        throw 'Publication requires a normally completed service acquisition.'
    }
    $directory=Join-Path $Owner.root ('runtime/library/attempts/'+$Attempt)
    foreach ($name in @('failed.json','process.pending')) {
        if (Test-Path -LiteralPath (Join-Path $directory $name)) { throw 'Library candidate retains unresolved work.' }
    }
    Assert-PilotUpdateFile (Join-Path $directory 'request.json') $RequestSha256.ToUpperInvariant()
    $completed=Read-PilotRuntimeJson (Join-Path $directory 'completed.json')
    if ($completed.pdf_count -isnot [int] -or $completed.pdf_count -lt 1 -or $completed.pdf_count -gt 20000 -or
        ($completed.pdf_bytes -isnot [int] -and $completed.pdf_bytes -isnot [long]) -or
        $completed.pdf_bytes -lt 1 -or $completed.pdf_bytes -gt 1073741824) { throw 'Invalid library candidate totals.' }
    $observed=[DateTimeOffset]::MinValue
    if ($completed.completed_at -isnot [string] -or $completed.completed_at -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?(?:Z|[+-]\d{2}:\d{2})\z' -or
        -not [DateTimeOffset]::TryParse($completed.completed_at,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::None,[ref]$observed)) {
        throw 'Invalid library candidate completion time.'
    }
    Assert-CompanionLibraryRecord $completed @{
        schema='companion-library-completed-1';attempt_id=$Attempt;instance_id=$Owner.ids.app;
        configuration_sha256=$RequestSha256;resource_id=$Worker.template.resource_id;generation_id=$GenerationId;
        pdf_count=$completed.pdf_count;pdf_bytes=$completed.pdf_bytes;completed_at=$completed.completed_at;published=$false
    }
    $generation=Join-Path $directory 'generation'
    Assert-PilotUpdateFile (Join-Path $generation 'generation.json') $GenerationId.ToUpperInvariant()
    if ((Get-Item -LiteralPath (Join-Path $generation 'generation.json')).Length -gt 67108864) { throw 'Library manifest exceeds its bound.' }
    $children=@(Get-ChildItem -LiteralPath $generation -Force)
    if ($children.Count -ne 2 -or @($children | Where-Object Name -CNotIn @('files','generation.json')).Count) {
        throw 'Unexpected library generation member.'
    }
    $pdfs=@(Get-ChildItem -LiteralPath (Join-Path $generation 'files') -Force)
    if ($pdfs.Count -ne $completed.pdf_count) { throw 'Library candidate file count differs.' }
    [long]$bytes=0
    $files=@(@{path='generation.json';sha256=$GenerationId.ToUpperInvariant()})
    $files+=@(foreach ($pdf in $pdfs) {
        if ($pdf.PSIsContainer -or $pdf.Name -cnotmatch '\A[a-f0-9]{32}\.pdf\z' -or $pdf.Length -lt 1 -or $pdf.Length -gt 67108864) {
            throw 'Invalid retained library original.'
        }
        Assert-PilotSingleFile $pdf.FullName
        $bytes+=$pdf.Length
        if ($bytes -gt 1073741824) { throw 'Library original bytes exceed their bound.' }
        @{path=('files/'+$pdf.Name);sha256=(Get-FileHash -LiteralPath $pdf.FullName).Hash}
    })
    if ($bytes -ne $completed.pdf_bytes) { throw 'Library candidate byte total differs.' }
    # The packaged publisher independently verifies receipt ordering, catalog and
    # every manifest content hash before it creates any publication state.
    return @{directory=$directory;generation=$generation;record=$record;files=$files;
        pdfCount=$pdfs.Count;pdfBytes=$bytes;completedSha256=(Get-FileHash -LiteralPath (Join-Path $directory 'completed.json')).Hash}
}

function Read-CompanionLibraryNativePublication($Owner, $Worker, $Active, [string]$SelectionPath) {
    Assert-PilotUuid $Active.publication_id 'D'
    Assert-CompanionLibraryDigest $Active.generation_id
    $selectionValues=[ordered]@{schema='companion-library-publication-1';instance_id=$Owner.ids.app;
        resource_id=$Worker.template.resource_id;generation_id=$Active.generation_id;publication_id=$Active.publication_id}
    Assert-CompanionLibraryRecord $Active $selectionValues
    $selection=Read-PilotRuntimeJson $SelectionPath
    Assert-PilotUuid $selection.attempt_id 'N'
    Assert-CompanionLibraryDigest $selection.request_sha256
    if ($null -ne $selection.expected_generation) { Assert-CompanionLibraryDigest $selection.expected_generation }
    if ($selection.attempt_origin -isnot [string] -or $selection.attempt_origin -cnotin @('imported','service')) {
        throw 'Invalid library publication origin.'
    }
    Assert-CompanionLibraryRecord $selection @{
        schema='companion-library-publish-1';instance_id=$Owner.ids.app;resource_id=$Worker.template.resource_id;
        attempt_id=$selection.attempt_id;attempt_origin=$selection.attempt_origin;request_sha256=$selection.request_sha256;
        generation_id=$Active.generation_id;expected_generation=$selection.expected_generation
    }
    $request=([guid]$Active.publication_id).ToString('N')
    $native=Read-CompanionSetupCompletion $Owner.root 'PublishLibrary' $request
    $operation=Read-PilotRuntimeJson (Join-Path $Owner.root ('admin/operations/'+$request+'/operation.json'))
    if ($operation.pdfCount -isnot [int] -or $operation.pdfCount -lt 1 -or $operation.pdfCount -gt 20000 -or
        ($operation.pdfBytes -isnot [int] -and $operation.pdfBytes -isnot [long]) -or
        $operation.pdfBytes -lt 1 -or $operation.pdfBytes -gt 1073741824) { throw 'Invalid published library totals.' }
    $digest=(Get-FileHash -LiteralPath $SelectionPath).Hash
    Assert-CompanionLibraryRecord $operation @{
        schema='companion-library-published-1';instanceId=$Owner.ids.app;resourceId=$Worker.template.resource_id;
        requestId=$request;selectionSha256=$digest.ToLowerInvariant();generationId=$Active.generation_id;
        pdfCount=$operation.pdfCount;pdfBytes=$operation.pdfBytes
    }
    if ($selection.attempt_origin -ceq 'imported') {
        $installed=$Worker.origin.installed
        if ($selection.attempt_id -cne $installed.attemptId -or $selection.request_sha256 -cne $installed.requestSha256 -or
            $Active.generation_id -cne $installed.generationId -or $request -cne $installed.setupRequest -or
            $native.operationSha256 -cne $installed.setupOperationSha256 -or $null -ne $selection.expected_generation) {
            throw 'Imported publication differs from immutable installation evidence.'
        }
    }
    if ((Read-PilotText (Join-Path $Owner.root ('admin/operations/'+$request+'/selection.sha256')) 64) -cne $digest.ToLowerInvariant()) {
        throw 'Native publication selection differs.'
    }
    $journal=[ordered]@{}
    foreach ($name in $selectionValues.Keys) { $journal[$name]=$selectionValues[$name] }
    $journal.attempt_id=$selection.attempt_id;$journal.request_sha256=$selection.request_sha256
    $journal.expected_generation=$selection.expected_generation
    foreach ($name in @('started','complete')) {
        Assert-CompanionLibraryRecord (Read-PilotRuntimeJson (Join-Path $Owner.root ('library/publications/'+$request+'/'+$name+'.json'))) $journal
    }
    Assert-CompanionLibraryRecord (Read-PilotRuntimeJson (Join-Path $Owner.root ('library/generations/'+$Active.generation_id+'/published.json'))) $selectionValues
    Assert-PilotUpdateFile (Join-Path $Owner.root ('library/generations/'+$Active.generation_id+'/generation/generation.json')) $Active.generation_id.ToUpperInvariant()
    return @{operation=$operation;native=$native;selection=$selection;selectionSha256=$digest}
}

function Read-CompanionLibraryPublicationHistory($Owner, $Worker, $Current) {
    $directory=Join-Path $Owner.root 'admin/library-publications'
    $rows=@()
    if (Test-Path -LiteralPath $directory) {
        Assert-PilotTreeAccess $directory '' ([ordered]@{''=@{grants=@{};inherit=$true}})
        $children=@(Get-ChildItem -LiteralPath $directory -Force)
        if ($children.Count -gt 8) { throw 'Library publication history exceeds its finite bound.' }
        $rows=@(foreach ($child in $children) {
            if (-not $child.PSIsContainer) { throw 'Unexpected library publication history.' }
            Assert-PilotUuid $child.Name 'N'
            $intent=Read-PilotRuntimeJson (Join-Path $child.FullName 'intent.json')
            $done=Read-PilotRuntimeJson (Join-Path $child.FullName 'complete.json')
            Assert-CompanionLibraryPublicationIntent $Owner $Worker $intent $child.Name
            $expected=[ordered]@{schema='companion-library-publication-complete-1';published=$true}
            foreach ($field in $intent.PSObject.Properties) { if ($field.Name -cne 'schema') { $expected[$field.Name]=$field.Value } }
            foreach ($name in @('setupRequest','operationSha256','activeSha256')) {
                if ($done.$name -isnot [string]) { throw 'Invalid library publication completion field.' }
                $expected[$name]=$done.$name
            }
            Assert-PilotUuid $done.setupRequest 'N'
            foreach ($name in @('operationSha256','activeSha256')) {
                if ($done.$name -cnotmatch '\A[A-F0-9]{64}\z') { throw 'Invalid library publication completion digest.' }
            }
            Assert-CompanionLibraryRecord $done $expected
            foreach ($row in @(@('previous-active.json','previousActiveSha256'),@('previous-selection.json','previousSelectionSha256'),
                @('source.saved.json','sourceSha256'),@('completed.saved.json','completedSha256'),@('retirement.saved.json','retirementSha256'),
                @('selection.json','selectionSha256'),@('active.json','activeSha256'))) {
                Assert-PilotUpdateFile (Join-Path $child.FullName $row[0]) $done.($row[1])
            }
            $retired=Read-CompanionLibraryCommandRetirement $Owner $Worker $child.Name
            if (-not $retired.normalExit) { throw 'Published library lacks normal retirement.' }
            if ($retired.childRequestSha256 -isnot [string] -or $retired.childRequestSha256.ToLowerInvariant() -cne $intent.requestSha256) {
                throw 'Published library differs from its retired child request.'
            }
            Assert-PilotUpdateFile (Join-Path $Owner.root ('admin/library-commands/'+$child.Name+'/retired.json')) $intent.retirementSha256
            $previous=Read-PilotRuntimeJson (Join-Path $child.FullName 'previous-active.json')
            $null=Read-CompanionLibraryNativePublication $Owner $Worker $previous (Join-Path $child.FullName 'previous-selection.json')
            if ($previous.generation_id -cne $intent.expectedGeneration) { throw 'Previous publication differs from the expected generation.' }
            $active=Read-PilotRuntimeJson (Join-Path $child.FullName 'active.json')
            $proof=Read-CompanionLibraryNativePublication $Owner $Worker $active (Join-Path $child.FullName 'selection.json')
            if ($proof.native.requestId -cne $done.setupRequest -or $proof.native.operationSha256 -cne $done.operationSha256 -or
                $proof.operation.generationId -cne $intent.generationId -or $proof.operation.pdfCount -ne $intent.pdfCount -or
                $proof.operation.pdfBytes -ne $intent.pdfBytes -or $proof.selection.attempt_id -cne $child.Name -or
                $proof.selection.attempt_origin -cne 'service' -or $proof.selection.request_sha256 -cne $intent.requestSha256 -or
                $proof.selection.expected_generation -cne $intent.expectedGeneration) { throw 'Library publication history differs from native evidence.' }
            $done
        })
    }
    $initial=Join-Path $Owner.root ('library/generations/'+$Worker.origin.installed.generationId+'/published.json')
    $initialValue=Read-PilotRuntimeJson $initial
    if (([guid]$initialValue.publication_id).ToString('N') -cne $Worker.origin.installed.setupRequest) { throw 'Initial library publication changed.' }
    $cursor=(Get-FileHash -LiteralPath $initial).Hash
    $visited=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    for ($index=0;$index -lt $rows.Count;$index++) {
        $next=@($rows | Where-Object previousActiveSha256 -CEQ $cursor)
        if ($next.Count -ne 1 -or -not $visited.Add($next[0].attemptId) -or $next[0].activeSha256 -ceq $cursor) { throw 'Library publication history is not one completed chain.' }
        $cursor=$next[0].activeSha256
    }
    if ((Get-FileHash -LiteralPath (Join-Path $Owner.root 'library/active.json')).Hash -cne $cursor) {
        throw 'Current library has no completed administrator publication chain.'
    }
}

function Assert-CompanionLibraryPublicationIntent($Owner, $Worker, $Value, [string]$Attempt) {
    $expected=[ordered]@{schema='companion-library-publication-intent-1';instanceId=$Owner.ids.app;
        resourceId=$Worker.template.resource_id;attemptId=$Attempt;configurationSha256=$Worker.configurationSha256}
    foreach ($name in @('requestSha256','generationId','expectedGeneration')) {
        Assert-CompanionLibraryDigest $Value.$name;$expected[$name]=$Value.$name
    }
    foreach ($name in @('manifestSha256','previousActiveSha256','previousSelectionSha256','sourceSha256',
        'completedSha256','retirementSha256','selectionSha256')) {
        if ($Value.$name -isnot [string] -or $Value.$name -cnotmatch '\A[A-F0-9]{64}\z') { throw 'Invalid library publication intent digest.' }
        $expected[$name]=$Value.$name
    }
    if ($Value.manifestSha256 -cnotin $Worker.packages -or $Value.pdfCount -isnot [int] -or $Value.pdfCount -lt 1 -or $Value.pdfCount -gt 20000 -or
        ($Value.pdfBytes -isnot [int] -and $Value.pdfBytes -isnot [long]) -or $Value.pdfBytes -lt 1 -or $Value.pdfBytes -gt 1073741824) {
        throw 'Invalid library publication intent bounds.'
    }
    $expected.pdfCount=$Value.pdfCount;$expected.pdfBytes=$Value.pdfBytes
    Assert-CompanionLibraryRecord $Value $expected
}

function Read-CompanionLibraryPublicationPlan($Owner, $Worker, [string]$Attempt, [string]$RequestSha256,
    [string]$GenerationId, [string]$ExpectedGeneration) {
    Assert-CompanionLibraryDigest $ExpectedGeneration
    $candidate=Read-CompanionLibraryCandidate $Owner $Worker $Attempt $RequestSha256 $GenerationId
    $root=$Owner.root
    foreach ($name in @('library/pending.json','runtime/library/pending.json','runtime/library/halted.json',
        'backend/library-acquisition.json','backend/library-acquisition.json.pending','admin/library-publication.next')) {
        if (Test-Path -LiteralPath (Join-Path $root $name)) { throw 'Library publication retains unresolved or unretired work.' }
    }
    $retired=Read-CompanionLibraryCommandRetirement $Owner $Worker $Attempt
    if (-not $retired.normalExit) { throw 'Publication requires normal retired acquisition.' }
    $activePath=Join-Path $root 'library/active.json';$selectionPath=Join-Path $root 'admin/library-publication.json'
    $active=Read-PilotRuntimeJson $activePath
    if ($active.generation_id -cne $ExpectedGeneration -or $GenerationId -ceq $ExpectedGeneration) { throw 'Expected library generation differs.' }
    $proof=Read-CompanionLibraryNativePublication $Owner $Worker $active $selectionPath
    Read-CompanionLibraryPublicationHistory $Owner $Worker $active
    $history=Join-Path $root 'admin/library-publications'
    if ((Test-Path -LiteralPath $history) -and @(Get-ChildItem -LiteralPath $history -Force).Count -ge 8) {
        throw 'Library publication history reached its finite bound.'
    }
    foreach ($path in @((Join-Path $root ('library/generations/'+$GenerationId)),
        (Join-Path $root ('admin/library-publications/'+$Attempt)))) {
        if (Test-Path -LiteralPath $path) { throw 'Library publication retains work; inspect instead of repeating.' }
    }
    $selection=[ordered]@{schema='companion-library-publish-1';instance_id=$Owner.ids.app;resource_id=$Worker.template.resource_id;
        attempt_id=$Attempt;attempt_origin='service';request_sha256=$RequestSha256;generation_id=$GenerationId;expected_generation=$ExpectedGeneration}
    return @{candidate=$candidate;active=$active;selection=$selection;proof=$proof;
        previousActiveSha256=(Get-FileHash -LiteralPath $activePath).Hash;
        previousSelectionSha256=(Get-FileHash -LiteralPath $selectionPath).Hash;
        sourceSha256=(Get-FileHash -LiteralPath (Join-Path $root 'admin/source-cycle-state.json')).Hash;
        retirementSha256=(Get-FileHash -LiteralPath (Join-Path $candidate.record.directory 'retired.json')).Hash}
}

function Publish-CompanionLibraryGeneration($Owner, $Worker, [string]$Attempt, [string]$RequestSha256,
    [string]$GenerationId, [string]$ExpectedGeneration) {
    $ErrorActionPreference='Stop'
    $gateway=Read-CompanionGatewayEnrollment $Owner
    Assert-CompanionWorkerUpdateStopped $Owner $gateway
    $plan=Read-CompanionLibraryPublicationPlan $Owner $Worker $Attempt $RequestSha256 $GenerationId $ExpectedGeneration
    $root=$Owner.root;$history=Join-Path $root 'admin/library-publications';$journal=Join-Path $history $Attempt
    $active=Join-Path $root 'library/active.json';$selection=Join-Path $root 'admin/library-publication.json'
    $source=Join-Path $root 'admin/source-cycle-state.json'
    $previousRoot=Join-Path $root ('library/generations/'+$ExpectedGeneration)
    $previousFiles=@(Get-ChildItem -LiteralPath $previousRoot -File -Recurse -Force)
    if ($previousFiles.Count -gt 20002) { throw 'Previous library exceeds its finite bound.' }
    $preserved=@(foreach ($file in $previousFiles) {
        Assert-PilotSingleFile $file.FullName
        @{path=$file.FullName;sha256=(Get-FileHash -LiteralPath $file.FullName).Hash}
    })
    if (-not (Test-Path -LiteralPath $history)) { New-PilotDirectory $history (New-PilotDescriptor $true) }
    New-PilotDirectory $journal (New-PilotDescriptor $true)
    $intent=[ordered]@{schema='companion-library-publication-intent-1';instanceId=$Owner.ids.app;
        resourceId=$Worker.template.resource_id;manifestSha256=$Owner.state.packageIdentity;
        configurationSha256=$Worker.configurationSha256;attemptId=$Attempt;requestSha256=$RequestSha256;
        generationId=$GenerationId;expectedGeneration=$ExpectedGeneration;previousActiveSha256=$plan.previousActiveSha256;
        previousSelectionSha256=$plan.previousSelectionSha256;sourceSha256=$plan.sourceSha256;
        completedSha256=$plan.candidate.completedSha256;retirementSha256=$plan.retirementSha256;
        selectionSha256=(Get-CompanionLibraryTextDigest ($plan.selection|ConvertTo-Json -Depth 8 -Compress)).ToUpperInvariant();
        pdfCount=$plan.candidate.pdfCount;pdfBytes=$plan.candidate.pdfBytes}
    Write-PilotNewJson (Join-Path $journal 'intent.json') $intent
    foreach ($row in @(@($active,'previous-active.json',$intent.previousActiveSha256),
        @($selection,'previous-selection.json',$intent.previousSelectionSha256),@($source,'source.saved.json',$intent.sourceSha256),
        @((Join-Path $plan.candidate.directory 'completed.json'),'completed.saved.json',$intent.completedSha256),
        @((Join-Path $plan.candidate.record.directory 'retired.json'),'retirement.saved.json',$intent.retirementSha256))) {
        Copy-PilotUpdateFile $row[0] (Join-Path $journal $row[1]) $row[2]
    }
    $selected=Join-Path $journal 'selection.json'
    Write-PilotNewJson $selected $plan.selection
    Assert-PilotUpdateFile $selected $intent.selectionSha256
    $next=Join-Path $root 'admin/library-publication.next'
    Copy-PilotUpdateFile $selected $next $intent.selectionSha256
    Assert-PilotUpdateFile $active $intent.previousActiveSha256
    Assert-PilotUpdateFile $selection $intent.previousSelectionSha256
    Assert-PilotUpdateFile $source $intent.sourceSha256
    # A failed/lost native acknowledgement leaves this immutable intent and its
    # exact selection. Neither this owner nor a subsequent call resumes it.
    Replace-PilotUpdateFile $next $selection $intent.previousSelectionSha256 $intent.selectionSha256
    $setup=Get-PilotEntryHash $Owner.manifest 'setup-host/Pcmrp.CompanionSetup.exe'
    $result=Invoke-CompanionSetup $root 'PublishLibrary' $Owner.ids $setup
    $published=Read-PilotRuntimeJson $active
    $proof=Read-CompanionLibraryNativePublication $Owner $Worker $published $selection
    if ($proof.native.requestId -cne $result.requestId -or $proof.native.operationSha256 -cne $result.operationSha256 -or
        $proof.operation.generationId -cne $GenerationId -or $proof.operation.pdfCount -ne $intent.pdfCount -or
        $proof.operation.pdfBytes -ne $intent.pdfBytes -or $proof.selectionSha256 -cne $intent.selectionSha256) {
        throw 'Published library differs from the selected service candidate.'
    }
    foreach ($file in $preserved) { Assert-PilotUpdateFile $file.path $file.sha256 }
    if (@(Get-ChildItem -LiteralPath $previousRoot -File -Recurse -Force).Count -ne $preserved.Count) {
        throw 'Previous retained library file set changed.'
    }
    $newRoot=Join-Path $root ('library/generations/'+$GenerationId+'/generation')
    foreach ($file in $plan.candidate.files) {
        Assert-PilotUpdateFile (Join-Path $plan.candidate.generation $file.path) $file.sha256
        Assert-PilotUpdateFile (Join-Path $newRoot $file.path) $file.sha256
    }
    Assert-PilotUpdateFile $source $intent.sourceSha256
    if (Test-Path -LiteralPath (Join-Path $root 'library/pending.json')) { throw 'Native publication remains unresolved.' }
    foreach ($relative in @('library/active.json',('library/generations/'+$GenerationId),('library/publications/'+$result.requestId))) {
        Set-PilotTreeAccess $root $relative $Owner.plan
    }
    Assert-PilotTreeAccess $root 'library' $Owner.plan
    $activeSha256=(Get-FileHash -LiteralPath $active).Hash
    Copy-PilotUpdateFile $active (Join-Path $journal 'active.json') $activeSha256
    $done=[ordered]@{schema='companion-library-publication-complete-1';published=$true}
    foreach ($name in $intent.Keys) { if ($name -cne 'schema') { $done[$name]=$intent[$name] } }
    $done.setupRequest=$result.requestId;$done.operationSha256=$result.operationSha256;$done.activeSha256=$activeSha256
    Write-PilotNewJson (Join-Path $journal 'complete.json') $done
    return $done
}
