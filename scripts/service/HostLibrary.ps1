# Initial retained drawing publication. Caller holds the gateway lifecycle lock
# and supplies reviewed package/attempt pins. No acquisition, key grant or start.
function Get-CompanionAdministratorLibraryRoot {
    return Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'PCMRPEngineeringReader'
}

function Read-CompanionLibraryImport([hashtable]$Owner, [string]$Attempt, [string]$RequestSha256, [string]$GenerationId) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Attempt 'N'
    foreach ($digest in @($RequestSha256,$GenerationId)) {
        if ($digest -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Invalid exact library import pin.' }
    }
    $reader=Get-CompanionAdministratorLibraryRoot
    Assert-PilotPath $reader
    Assert-PilotDescriptor (Get-Acl -LiteralPath $reader) $true
    $attempts=Join-Path $reader 'attempts'
    Assert-PilotPath $attempts
    Assert-PilotDescriptor (Get-Acl -LiteralPath $attempts) $true @{} $true $true
    $relative='attempts/'+$Attempt
    $source=Join-Path $reader $relative
    # Acquisition directories inherit the exact administrator-only root grants.
    # Validate that anchor and each selected descendant without changing ACLs.
    Assert-PilotTreeAccess $reader $relative ([ordered]@{''=@{grants=@{};inherit=$true}})
    foreach ($name in @('failed.json','process.pending')) {
        if (Test-Path -LiteralPath (Join-Path $source $name)) { throw 'Library attempt retains failed work.' }
    }
    $requestPath=Join-Path $source 'request.json'
    Assert-PilotUpdateFile $requestPath $RequestSha256.ToUpperInvariant()
    $request=Read-PilotJson $requestPath
    Assert-CompanionFields $request @('schema','attempt_id','instance_id','resource_id','drive_id','folder_id','download_host','tenant_id','application_id','certificate_thumbprint','certificate_sha256','deadline_seconds')
    if ($request.schema -cne 'companion-library-request-1' -or $request.attempt_id -cne $Attempt -or $request.instance_id -cne $Owner.ids.app) {
        throw 'Library attempt differs from the installed application.'
    }
    Assert-PilotUuid $request.resource_id 'D'
    $process=Read-PilotJson (Join-Path $source 'process.json')
    Assert-CompanionFields $process @('schema','attempt_id','configuration_sha256','deadline_seconds','maximum_memory_bytes','worker_started','job_empty','forced_stop','exit_code','deadline_expired','cancelled')
    if ($process.schema -cne 'companion-library-process-1' -or $process.attempt_id -cne $Attempt -or
        $process.configuration_sha256 -cne $RequestSha256 -or $process.job_empty -isnot [bool] -or -not $process.job_empty -or
        $process.worker_started -isnot [bool] -or -not $process.worker_started -or $process.exit_code -isnot [int] -or $process.exit_code -ne 0 -or
        $process.forced_stop -isnot [bool] -or $process.forced_stop -or $process.deadline_expired -isnot [bool] -or $process.deadline_expired -or
        $process.cancelled -isnot [bool] -or $process.cancelled) { throw 'Library producer is not verified normally stopped.' }
    $completed=Read-PilotJson (Join-Path $source 'completed.json')
    if ($completed.schema -cne 'companion-library-completed-1' -or $completed.attempt_id -cne $Attempt -or
        $completed.configuration_sha256 -cne $RequestSha256 -or $completed.instance_id -cne $Owner.ids.app -or
        $completed.resource_id -cne $request.resource_id -or $completed.generation_id -cne $GenerationId -or
        $completed.published -isnot [bool] -or $completed.published) { throw 'Completed library identity differs from the selected attempt.' }
    $generation=Join-Path $source 'generation'
    Assert-PilotUpdateFile (Join-Path $generation 'generation.json') $GenerationId.ToUpperInvariant()
    $children=@(Get-ChildItem -LiteralPath $generation -Force)
    if ($children.Count -ne 2 -or @($children | Where-Object Name -CNotIn @('files','generation.json')).Count) {
        throw 'Unexpected library generation member.'
    }
    $pdfs=@(Get-ChildItem -LiteralPath (Join-Path $generation 'files') -Force)
    if ($pdfs.Count -gt 20000) { throw 'Library file count exceeds its bound.' }
    [long]$pdfBytes=0
    $files=@(foreach ($name in @('request.json','started.json','launch.json','process.json','completed.json','generation/generation.json')) {
        $path=Join-Path $source $name
        Assert-PilotSingleFile $path
        $length=(Get-Item -LiteralPath $path).Length
        $limit=if ($name -ceq 'generation/generation.json') { 67108864 } else { 8192 }
        if ($length -lt 1 -or $length -gt $limit) { throw 'Library metadata exceeds its bound.' }
        @{path=$name;bytes=$length;sha256=(Get-FileHash -LiteralPath $path).Hash}
    })
    $files+=@(foreach ($pdf in $pdfs) {
        if ($pdf.PSIsContainer -or $pdf.Name -cnotmatch '\A[a-f0-9]{32}\.pdf\z' -or $pdf.Length -lt 1 -or $pdf.Length -gt 67108864) {
            throw 'Invalid retained original file.'
        }
        Assert-PilotSingleFile $pdf.FullName
        $pdfBytes+=$pdf.Length
        if ($pdfBytes -gt 1073741824) { throw 'Library original bytes exceed their bound.' }
        @{path=('generation/files/'+$pdf.Name);bytes=$pdf.Length;sha256=(Get-FileHash -LiteralPath $pdf.FullName).Hash}
    })
    if ($completed.pdf_count -isnot [int] -or $completed.pdf_count -ne $pdfs.Count -or
        ($completed.pdf_bytes -isnot [int] -and $completed.pdf_bytes -isnot [long]) -or $completed.pdf_bytes -ne $pdfBytes) {
        throw 'Library completion totals differ.'
    }
    return @{source=$source;request=$request;files=$files}
}

function Install-CompanionLibraryRead([string]$Address, [string]$ManifestSha256, [string]$Attempt, [string]$RequestSha256, [string]$GenerationId) {
    $ErrorActionPreference='Stop'
    $hostState=Read-CompanionWorkerUpdateHost $Address $ManifestSha256
    $owner=$hostState.owner;$root=$owner.root
    $import=Read-CompanionLibraryImport $owner $Attempt $RequestSha256 $GenerationId
    $journal=Join-Path $root 'admin/library'
    $library=Join-Path $root 'library'
    $enrollment=Join-Path $root 'backend/library.json'
    $selection=Join-Path $root 'admin/library-publication.json'
    foreach ($path in @($journal,$library,$enrollment,$selection)) {
        if (Test-Path -LiteralPath $path) { throw 'Library initialization retains work; inspect it rather than retrying.' }
    }
    New-PilotDirectory $journal (New-PilotDescriptor $true)
    Write-PilotNewJson (Join-Path $journal 'started.json') @{
        schema='companion-library-install-1';instanceId=$owner.ids.app;manifestSha256=$ManifestSha256;
        attemptId=$Attempt;requestSha256=$RequestSha256;generationId=$GenerationId
    }
    $attempts=Join-Path $journal 'attempts'
    New-PilotDirectory $attempts (New-PilotDescriptor $true)
    $destination=Join-Path $attempts $Attempt
    foreach ($path in @($destination,(Join-Path $destination 'generation'),(Join-Path $destination 'generation/files'),
        $library,(Join-Path $library 'generations'),(Join-Path $library 'publications'))) {
        New-PilotDirectory $path (New-PilotDescriptor $true)
    }
    foreach ($file in $import.files) {
        Copy-CompanionPinnedInput (Join-Path $import.source $file.path) (Join-Path $destination $file.path) $file.bytes $file.sha256
    }
    Write-PilotNewJson $enrollment @{
        schema='companion-library-enrollment-1';instance_id=$owner.ids.app;resource_id=$import.request.resource_id;
        drive_id=$import.request.drive_id;folder_id=$import.request.folder_id
    }
    Write-PilotNewJson $selection @{
        schema='companion-library-publish-1';instance_id=$owner.ids.app;resource_id=$import.request.resource_id;
        attempt_id=$Attempt;attempt_origin='imported';request_sha256=$RequestSha256;generation_id=$GenerationId;expected_generation=$null
    }
    $setup=Get-PilotEntryHash $owner.manifest 'setup-host/Pcmrp.CompanionSetup.exe'
    $result=Invoke-CompanionSetup $root 'PublishLibrary' $owner.ids $setup
    $operation=Read-PilotJson (Join-Path $root ('admin/operations/'+$result.requestId+'/operation.json'))
    if ($operation.schema -cne 'companion-library-published-1' -or $operation.instanceId -cne $owner.ids.app -or
        $operation.resourceId -cne $import.request.resource_id -or $operation.generationId -cne $GenerationId) {
        throw 'Published library differs from the selected import.'
    }
    # Only the new subtree transitions, after the producer/setup Job has stopped.
    Set-PilotTreeAccess $root 'library' $owner.plan
    Assert-PilotTreeAccess $root '' $owner.plan
    $null=Read-CompanionWorkerUpdateHost $Address $ManifestSha256
    $receipt=@{schema='companion-library-installed-1';instanceId=$owner.ids.app;manifestSha256=$ManifestSha256;
        resourceId=$import.request.resource_id;generationId=$GenerationId;attemptId=$Attempt;requestSha256=$RequestSha256;
        setupRequest=$result.requestId;setupOperationSha256=$result.operationSha256;enrollmentSha256=(Get-FileHash -LiteralPath $enrollment).Hash}
    Write-PilotNewJson (Join-Path $journal 'complete.json') $receipt
    return $receipt
}
