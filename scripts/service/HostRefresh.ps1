# Maintained host handoff to the running publisher. Caller owns the installed
# package/ACL admission and gateway operation lock for every call. Import after
# shared helpers and Companion runtime/source/gateway helpers. No service control,
# acquisition, waiting or automatic retry is performed here. Stopped retirement
# moves the exact acknowledged request into its retained journal.
function Read-CompanionPublishedSource([hashtable]$Owner, [string]$Request) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Request 'N'
    $staged=Read-CompanionStagedSource $Owner $Request
    $journal=Join-Path $Owner.root ('admin/source-refresh/'+$Request)
    Assert-PilotTreeAccess $journal '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    $requestPath=Join-Path $journal 'request.json'
    Assert-PilotSingleFile $requestPath
    $null=Read-PilotText $requestPath 8192
    $intent=Read-PilotJson $requestPath
    $digest=(Get-FileHash -LiteralPath $requestPath).Hash.ToLowerInvariant()
    Assert-CompanionFields $intent @('schema','instance_id','source_instance_id','boot_id','request_id','expected_generation','generation')
    Assert-CompanionFields $intent.generation @('storage_key','generation_id','snapshot_sha256','receipt_sha256','captured_at')
    Assert-PilotUuid $intent.boot_id 'D'
    if ($intent.schema -cne 'companion-source-refresh-1' -or $intent.instance_id -cne $Owner.ids.app -or
        $intent.source_instance_id -cne $Owner.ids.source -or $intent.request_id -cne ([guid]$Request).ToString('D') -or
        $intent.expected_generation -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Retained publication request differs.' }
    if ($staged.schema -ceq 'companion-reviewed-source-staged-1' -and $intent.expected_generation -cne $staged.expectedGeneration) {
        throw 'Retained publication does not use the reviewed predecessor.'
    }
    foreach ($pair in @(@('storage_key','storageKey'),@('generation_id','generationId'),@('snapshot_sha256','snapshotSha256'),
        @('receipt_sha256','receiptSha256'),@('captured_at','capturedAtUtc'))) {
        if ($intent.generation.($pair[0]) -cne $staged.($pair[1])) { throw 'Retained publication differs from staged source.' }
    }
    $submission=Read-PilotRuntimeJson (Join-Path $journal 'submission.json')
    Assert-CompanionFields $submission @('schema','requestSha256','previousRequestSha256')
    if ($submission.schema -cne 'companion-source-submission-1' -or $submission.requestSha256 -cne $digest -or
        ($null -ne $submission.previousRequestSha256 -and ($submission.previousRequestSha256 -isnot [string] -or $submission.previousRequestSha256 -cnotmatch '\A[a-f0-9]{64}\z'))) {
        throw 'Retained publication submission differs.'
    }
    $resultPath=Join-Path $journal 'result.json'
    $result=Read-PilotRuntimeJson $resultPath
    Assert-CompanionFields $result @('schema','instance_id','source_instance_id','boot_id','request_sha256','request_id','generation_id','cursor','outcome','observed_at_utc')
    $observed=[DateTimeOffset]::MinValue
    if ($result.schema -cne 'companion-source-refresh-result-1' -or $result.instance_id -cne $Owner.ids.app -or
        $result.source_instance_id -cne $Owner.ids.source -or $result.boot_id -cne $intent.boot_id -or
        $result.request_sha256 -cne $digest -or $result.request_id -cne $intent.request_id -or
        $result.generation_id -cne $staged.generationId -or $result.outcome -cne 'published' -or
        $result.observed_at_utc -isnot [string] -or $result.observed_at_utc -cnotmatch '(?:Z|[+-]\d{2}:\d{2})\z' -or
        -not [DateTimeOffset]::TryParse($result.observed_at_utc,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::None,[ref]$observed)) {
        throw 'Retained source publication is not confirmed.'
    }
    Assert-CompanionSequence $result.cursor $false
    return @{staged=$staged;cursor=[long]$result.cursor;requestSha256=$digest;resultSha256=(Get-FileHash -LiteralPath $resultPath).Hash.ToLowerInvariant()}
}

function Assert-CompanionRefreshAvailable([string]$Root) {
    foreach ($name in @('backend/source-refresh.json.pending','runtime/source-refresh-halted.json')) {
        if (Test-Path -LiteralPath (Join-Path $Root $name)) { throw 'Refresh has incomplete or halted work; inspect retained evidence.' }
    }
}

function Read-CompanionRefreshRequest([hashtable]$Owner, $Ready) {
    $root=$Owner.root; $path=Join-Path $root 'backend/source-refresh.json'
    Assert-PilotSingleFile $path
    $null=Read-PilotText $path 8192
    $value=Read-PilotJson $path
    Assert-CompanionFields $value @('schema','instance_id','source_instance_id','boot_id','request_id','expected_generation','generation')
    Assert-CompanionFields $value.generation @('storage_key','generation_id','snapshot_sha256','receipt_sha256','captured_at')
    Assert-PilotUuid $value.request_id 'D'
    Assert-PilotUuid $value.generation.storage_key 'N'
    if ($value.schema -cne 'companion-source-refresh-1' -or $value.instance_id -cne $Owner.ids.app -or
        $value.source_instance_id -cne $Owner.ids.source -or $value.boot_id -cne $Ready.boot_id -or
        $value.expected_generation -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Refresh request differs from this application boot.' }
    foreach ($name in @('generation_id','snapshot_sha256','receipt_sha256')) {
        if ($value.generation.$name -isnot [string] -or $value.generation.$name -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Invalid refresh generation identity.' }
    }
    $journal=Join-Path $root ('admin/source-refresh/'+([guid]$value.request_id).ToString('N'))
    Assert-PilotTreeAccess $journal '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    $saved=Join-Path $journal 'request.json'
    Assert-PilotSingleFile $saved
    $digest=(Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()
    if ((Get-FileHash -LiteralPath $saved).Hash -cne $digest.ToUpperInvariant()) { throw 'Live refresh request differs from its retained intent.' }
    $claim=Read-PilotRuntimeJson (Join-Path $journal 'submission.json')
    Assert-CompanionFields $claim @('schema','requestSha256','previousRequestSha256')
    if ($claim.schema -cne 'companion-source-submission-1' -or $claim.requestSha256 -cne $digest -or
        ($null -ne $claim.previousRequestSha256 -and ($claim.previousRequestSha256 -isnot [string] -or $claim.previousRequestSha256 -cnotmatch '\A[a-f0-9]{64}\z'))) {
        throw 'Refresh submission differs from its retained intent.'
    }
    return @{value=$value;sha256=$digest;journal=$journal;previous=$claim.previousRequestSha256}
}

function Read-CompanionAcknowledgedPriorBoot([hashtable]$Owner, $Ready, [string]$NextRequest) {
    $live=Join-Path $Owner.root 'backend/source-refresh.json'
    $null=Read-PilotText $live 8192
    $old=Read-PilotJson $live
    if ($old.boot_id -ceq $Ready.boot_id) { return $null }
    Assert-PilotUuid $old.boot_id 'D'
    $selected=Read-CompanionRefreshRequest $Owner @{boot_id=$old.boot_id}
    $id=([guid]$selected.value.request_id).ToString('N')
    $claim=Join-Path $Owner.root 'admin/source-cycle.pending.json'
    $digest=''
    if (Test-Path -LiteralPath $claim) {
        Assert-PilotUuid $NextRequest 'N'
        Assert-PilotSingleFile $claim
        $intent=Join-Path $Owner.root ('admin/source-cycles/'+$NextRequest+'/intent.json')
        Assert-PilotSingleFile $intent
        $digest=(Get-FileHash -LiteralPath $claim).Hash
        $v=Read-PilotRuntimeJson $claim
        if ((Get-FileHash -LiteralPath $intent).Hash -cne $digest -or $v.requestId -cne $NextRequest -or
            $v.previousRequest -cne $id -or $v.bootId -cne $Ready.boot_id) { throw 'Source claim does not follow the archived boot.' }
    }
    $checkpoint=(Read-CompanionSourceCycleState $Owner $digest).state
    $published=Read-CompanionPublishedSource $Owner $id
    if ($checkpoint.lastRequest -cne $id -or [long]$checkpoint.cursor -ne $published.cursor -or
        $Ready.generation_id -cne $published.staged.generationId -or $selected.sha256 -cne $published.requestSha256) {
        throw 'Live predecessor differs from its last acknowledged generation.'
    }
    $archive=Join-Path $Owner.root ('admin/boots/app/'+([guid]$old.boot_id).ToString('N'))
    $completion=Join-Path $archive 'complete.json'
    $preparation=Join-Path $archive 'preparation.json'
    $archivedResult=Join-Path $archive 'source-refresh.json'
    foreach ($path in @($completion,$preparation,$archivedResult)) { Assert-PilotSingleFile $path }
    if ((Get-FileHash -LiteralPath $completion).Hash -cne (Get-FileHash -LiteralPath $preparation).Hash -or
        (Get-FileHash -LiteralPath $archivedResult).Hash -cne $published.resultSha256.ToUpperInvariant()) { throw 'Stopped boot archive differs from published evidence.' }
    $archived=Read-PilotJson $completion
    $pinned=@($archived.files | Where-Object {$_.path -ceq 'source-refresh.json' -and $_.sha256 -ceq $published.resultSha256.ToUpperInvariant()})
    if ($archived.profile -cne 'app' -or $archived.instanceId -cne $Owner.ids.app -or $archived.sourceInstanceId -cne $Owner.ids.source -or
        $archived.previousBoot -cne ([guid]$old.boot_id).ToString('N') -or $pinned.Count -ne 1) { throw 'Source is unrelated to the completed app boot archive.' }
    $runtime=Join-Path $Owner.root 'runtime/source-refresh.json'
    Assert-PilotSingleFile $runtime
    $rejection=Read-PilotRuntimeJson $runtime
    Assert-CompanionFields $rejection @('schema','instance_id','source_instance_id','boot_id','request_sha256','request_id','generation_id','cursor','outcome','observed_at_utc')
    if ($rejection.schema -cne 'companion-source-refresh-result-1' -or $rejection.instance_id -cne $Owner.ids.app -or
        $rejection.source_instance_id -cne $Owner.ids.source -or $rejection.boot_id -cne $Ready.boot_id -or
        $rejection.outcome -cne 'rejected' -or $rejection.request_sha256 -cne $selected.sha256 -or
        $null -ne $rejection.request_id -or $null -ne $rejection.generation_id -or $null -ne $rejection.cursor) {
        throw 'Current boot has not safely rejected exactly its acknowledged predecessor.'
    }
    return Read-PilotRuntimeJson $archivedResult
}

function Read-CompanionRefreshCompletion([hashtable]$Owner, [string]$PriorBootForRequest='') {
    $ErrorActionPreference='Stop'
    Assert-CompanionRefreshAvailable $Owner.root
    $ready=Read-CompanionReady $Owner.root 'app' $Owner.ids $Owner.backendCertificate
    if ($PriorBootForRequest) {
        Assert-PilotUuid $PriorBootForRequest 'N'
        $prior=Read-CompanionAcknowledgedPriorBoot $Owner $ready $PriorBootForRequest
        if ($null -ne $prior) { return $prior }
    }
    $request=Read-CompanionRefreshRequest $Owner $ready
    $path=Join-Path $Owner.root 'runtime/source-refresh.json'
    if (Test-Path -LiteralPath ($path+'.next')) { return $null }
    if (-not (Test-Path -LiteralPath $path)) { return $null }
    Assert-PilotSingleFile $path
    # Read one bounded version with delete sharing. Hash and archive those exact
    # bytes instead of reopening a result the publisher can atomically replace.
    $text=Read-PilotText $path 8192
    $value=ConvertFrom-PilotRuntimeJson $text
    Assert-CompanionFields $value @('schema','instance_id','source_instance_id','boot_id','request_sha256','request_id','generation_id','cursor','outcome','observed_at_utc')
    if ($value.schema -cne 'companion-source-refresh-result-1' -or $value.instance_id -cne $Owner.ids.app -or
        $value.source_instance_id -cne $Owner.ids.source -or $value.boot_id -cne $ready.boot_id) { throw 'Refresh result differs from this application boot.' }
    # The previous completed result can remain until the new publication replaces
    # it. It was verified and archived before this request was made visible.
    if ($null -ne $request.previous -and $value.request_sha256 -ceq $request.previous) { return $null }
    $observed=[DateTimeOffset]::MinValue
    if ($value.request_sha256 -cne $request.sha256 -or $value.outcome -cnotin @('published','rejected','not_confirmed') -or
        $value.observed_at_utc -isnot [string] -or $value.observed_at_utc -cnotmatch '(?:Z|[+-]\d{2}:\d{2})\z' -or
        -not [DateTimeOffset]::TryParse($value.observed_at_utc,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::None,[ref]$observed)) {
        throw 'Refresh result does not confirm the exact submitted request.'
    }
    if ($value.outcome -ceq 'rejected') {
        if ($null -ne $value.request_id -or $null -ne $value.generation_id -or $null -ne $value.cursor) { throw 'Rejected refresh result has unexpected identities.' }
    } else {
        if ($value.request_id -cne $request.value.request_id -or $value.generation_id -cne $request.value.generation.generation_id) {
            throw 'Refresh result generation or request differs.'
        }
        if ($value.outcome -ceq 'published') { Assert-CompanionSequence $value.cursor $false }
        elseif ($null -ne $value.cursor) { throw 'Unconfirmed refresh cannot have a confirmed cursor.' }
    }
    $saved=Join-Path $request.journal 'result.json'
    $bytes=[Text.Encoding]::UTF8.GetBytes($text)
    $hash=[Security.Cryptography.SHA256]::Create()
    try { $digest=[BitConverter]::ToString($hash.ComputeHash($bytes)).Replace('-','') } finally { $hash.Dispose() }
    if (Test-Path -LiteralPath $saved) {
        Assert-PilotSingleFile $saved
        if ((Get-FileHash -LiteralPath $saved).Hash -cne $digest) { throw 'Retained refresh completion changed.' }
    } else {
        $inputStream=[IO.MemoryStream]::new($bytes,$false)
        try { Copy-PilotStream $inputStream $saved $bytes.Length } finally { $inputStream.Dispose() }
        Assert-PilotDescriptor (Get-Acl -LiteralPath $saved) $false @{} $true $true
    }
    if ($value.outcome -cne 'published') { throw 'Refresh publication is not confirmed; retained outcome requires inspection, not automatic retry.' }
    $current=Read-CompanionReady $Owner.root 'app' $Owner.ids $Owner.backendCertificate
    if ($current.boot_id -cne $ready.boot_id) { throw 'Application boot changed during publication readback.' }
    return $value
}

function Replace-CompanionRefreshRequest([string]$Root, [string]$PreviousSha256, [string]$NextSha256) {
    $ErrorActionPreference='Stop'
    $path=Join-Path $Root 'backend/source-refresh.json'; $pending=$path+'.pending'
    $watch=[Diagnostics.Stopwatch]::StartNew()
    while ($true) {
        foreach ($pair in @(@($path,$PreviousSha256),@($pending,$NextSha256))) {
            Assert-PilotSingleFile $pair[0]
            if ((Get-FileHash -LiteralPath $pair[0]).Hash -cne $pair[1].ToUpperInvariant()) { throw 'Refresh bytes changed before atomic replacement.' }
        }
        try { [IO.File]::Replace($pending,$path,[Management.Automation.Language.NullString]::Value); return }
        catch {
            $cause=$_.Exception
            while ($null -ne $cause.InnerException) { $cause=$cause.InnerException }
            # Windows sharing violation leaves both files intact. Wait only for
            # that definite pre-admission conflict, rechecking both byte sets.
            # Any other failure or expired bound retains the pending claim.
            if ($cause -isnot [IO.IOException] -or ($cause.HResult -band 65535) -ne 32 -or $watch.Elapsed.TotalSeconds -ge 2) { throw }
            Start-Sleep -Milliseconds 50
        }
    }
}

function Submit-CompanionSourceRefresh([hashtable]$Owner, [string]$SetupRequest) {
    $ErrorActionPreference='Stop'
    Assert-CompanionRefreshAvailable $Owner.root
    if (Test-Path -LiteralPath (Join-Path $Owner.root 'runtime/source-refresh.json.next')) { throw 'Previous refresh is still writing its result.' }
    $staged=Read-CompanionStagedSource $Owner $SetupRequest
    $ready=Read-CompanionReady $Owner.root 'app' $Owner.ids $Owner.backendCertificate
    $path=Join-Path $Owner.root 'backend/source-refresh.json'; $pending=$path+'.pending'
    $previous=$null; $expected=$ready.generation_id
    if (Test-Path -LiteralPath $path) {
        $completed=Read-CompanionRefreshCompletion $Owner $SetupRequest
        if ($null -eq $completed) { throw 'Previous refresh is still pending; do not submit another request.' }
        if ((Read-CompanionReady $Owner.root 'app' $Owner.ids $Owner.backendCertificate).boot_id -cne $ready.boot_id) { throw 'Application boot changed before submission.' }
        $previous=$completed.request_sha256
        # ready.json describes startup. Subsequent refreshes compare against the
        # last acknowledged source in this boot, not that stale initial pointer.
        $expected=$completed.generation_id
    } elseif (Test-Path -LiteralPath (Join-Path $Owner.root 'runtime/source-refresh.json')) {
        throw 'Refresh result exists without its live request; inspect retained evidence.'
    }
    if ($staged.schema -ceq 'companion-reviewed-source-staged-1' -and $expected -cne $staged.expectedGeneration) {
        throw 'The active source differs from the reviewed predecessor.'
    }
    if ($staged.generationId -ceq $expected) { throw 'Source is already selected; do not submit it again.' }
    $parent=Join-Path $Owner.root 'admin/source-refresh'
    if (-not (Test-Path -LiteralPath $parent)) { New-PilotDirectory $parent (New-PilotDescriptor $true) }
    Assert-PilotDescriptor (Get-Acl -LiteralPath $parent) $true
    # One submission claim per prepared generation, retained even before the
    # request becomes visible. Repeated calls cannot silently rebase/retry it.
    $journal=Join-Path $parent $SetupRequest
    New-PilotDirectory $journal (New-PilotDescriptor $true)
    $value=@{schema='companion-source-refresh-1';instance_id=$Owner.ids.app;source_instance_id=$Owner.ids.source;boot_id=$ready.boot_id;
        request_id=([guid]$SetupRequest).ToString('D');expected_generation=$expected;
        generation=@{storage_key=$staged.storageKey;generation_id=$staged.generationId;snapshot_sha256=$staged.snapshotSha256;
            receipt_sha256=$staged.receiptSha256;captured_at=$staged.capturedAtUtc}}
    $saved=Join-Path $journal 'request.json'
    Write-PilotNewJson $saved $value
    $digest=(Get-FileHash -LiteralPath $saved).Hash.ToLowerInvariant()
    Write-PilotNewJson (Join-Path $journal 'submission.json') @{schema='companion-source-submission-1';requestSha256=$digest;previousRequestSha256=$previous}
    # Create the complete request before admission. Atomic replacement leaves no
    # missing-file interval for the publisher's existence/read sequence.
    $bytes=[IO.File]::ReadAllBytes($saved)
    $inputStream=[IO.MemoryStream]::new($bytes,$false)
    try { Copy-PilotStream $inputStream $pending $bytes.Length } finally { $inputStream.Dispose() }
    Assert-PilotSingleFile $pending
    Assert-PilotTreeAccess $Owner.root 'backend/source-refresh.json.pending' $Owner.plan
    if ((Get-FileHash -LiteralPath $pending).Hash -cne $digest.ToUpperInvariant()) { throw 'Pending refresh request changed.' }
    $current=Read-CompanionReady $Owner.root 'app' $Owner.ids $Owner.backendCertificate
    if ($current.boot_id -cne $ready.boot_id) { throw 'Application boot changed before admission.' }
    if ($null -ne $previous) {
        Replace-CompanionRefreshRequest $Owner.root $previous $digest
    } else { [IO.File]::Move($pending,$path) }
    Assert-PilotTreeAccess $Owner.root 'backend/source-refresh.json' $Owner.plan
    return @{requestId=$value.request_id;requestSha256=$digest;generationId=$staged.generationId;bootId=$ready.boot_id;published=$false}
}

# Caller holds the gateway operation lock. Move only the acknowledged request
# from a verified stopped boot into its own journal before preparing a new boot.
# Runtime results remain for the native boot-history owner to archive.
function Retire-CompanionStoppedRefresh([hashtable]$Owner, $Gateway) {
    $ErrorActionPreference='Stop'
    $status=Read-CompanionGatewayStatus $Owner $Gateway
    if (-not $status.disabledVerified) { throw 'Refresh retirement requires verified gateway shutdown.' }
    Assert-CompanionRefreshAvailable $Owner.root
    $live=Join-Path $Owner.root 'backend/source-refresh.json'
    $runtime=Join-Path $Owner.root 'runtime/source-refresh.json'
    if (Test-Path -LiteralPath ($runtime+'.next')) { throw 'Refresh completion is still uncertain.' }
    if (-not (Test-Path -LiteralPath $live) -and -not (Test-Path -LiteralPath $runtime)) { return @{retired=$false} }
    if ($status.stopped.app.kind -cne 'terminal') { throw 'Refresh retirement requires terminal application cleanup.' }
    $boot=([guid]$status.stopped.app.terminal.bootToken).ToString('D')
    $result=Read-PilotRuntimeJson $runtime
    Assert-PilotUuid $result.request_id 'D'
    $request=([guid]$result.request_id).ToString('N')
    $published=Read-CompanionPublishedSource $Owner $request
    if ($result.boot_id -cne $boot -or (Get-FileHash -LiteralPath $runtime).Hash -cne $published.resultSha256.ToUpperInvariant()) {
        throw 'Stopped refresh result differs from its acknowledged publication.'
    }
    $journal=Join-Path $Owner.root ('admin/source-refresh/'+$request)
    $archive=Join-Path $journal 'retired-request.json'
    $completion=Join-Path $journal 'retired.json'
    $intent=Join-Path $journal 'retirement-intent.json'
    if (Test-Path -LiteralPath $live) {
        foreach ($path in @($archive,$completion,$intent)) {
            if (Test-Path -LiteralPath $path) { throw 'Refresh retirement has retained work; inspect it.' }
        }
        $selected=Read-CompanionRefreshRequest $Owner @{boot_id=$boot}
        if ($selected.sha256 -cne $published.requestSha256) { throw 'Stopped refresh request differs from its publication.' }
        Write-PilotNewJson $intent @{schema='companion-refresh-retirement-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
            requestId=$request;bootId=$boot;requestSha256=$published.requestSha256;resultSha256=$published.resultSha256}
        # Move preserves the original bytes. Any failure retains an explicit
        # intent; a missing final completion cannot admit the next boot.
        if ((Get-FileHash -LiteralPath $live).Hash -cne $published.requestSha256.ToUpperInvariant()) { throw 'Refresh request changed before retirement.' }
        [IO.File]::Move($live,$archive)
        Assert-PilotSingleFile $archive
        if ((Get-FileHash -LiteralPath $archive).Hash -cne $published.requestSha256.ToUpperInvariant()) { throw 'Retired refresh request changed.' }
        # Same-volume moves retain the backend's app-read ACL. This exact owned
        # file must adopt the administrator-only archive permissions before the
        # journal can pass historical publication admission on later refreshes.
        Set-Acl -LiteralPath $archive -AclObject (New-PilotDescriptor $false)
        Assert-PilotDescriptor (Get-Acl -LiteralPath $archive) $false
        Write-PilotNewJson $completion @{schema='companion-refresh-retired-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
            requestId=$request;bootId=$boot;requestSha256=$published.requestSha256;resultSha256=$published.resultSha256;retired=$true}
    }
    return Read-CompanionRefreshRetirement $Owner $request
}

# Historical completion remains verifiable after native boot archival moves the
# runtime result. This reader never finishes an interrupted retirement.
function Read-CompanionRefreshRetirement([hashtable]$Owner, [string]$Request) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Request 'N'
    $published=Read-CompanionPublishedSource $Owner $Request
    $journal=Join-Path $Owner.root ('admin/source-refresh/'+$Request)
    $archive=Join-Path $journal 'retired-request.json'
    $completion=Join-Path $journal 'retired.json'
    $intent=Join-Path $journal 'retirement-intent.json'
    $result=Read-PilotRuntimeJson (Join-Path $journal 'result.json')
    $boot=$result.boot_id
    Assert-PilotUuid $boot 'D'
    $claim=Read-PilotRuntimeJson $intent
    $done=Read-PilotRuntimeJson $completion
    Assert-CompanionFields $claim @('schema','instanceId','sourceInstanceId','requestId','bootId','requestSha256','resultSha256')
    Assert-CompanionFields $done @('schema','instanceId','sourceInstanceId','requestId','bootId','requestSha256','resultSha256','retired')
    if ($claim.schema -cne 'companion-refresh-retirement-1' -or $done.schema -cne 'companion-refresh-retired-1' -or
        $done.retired -isnot [bool] -or -not $done.retired) { throw 'Refresh retirement is incomplete.' }
    $expected=@{instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;requestId=$request;bootId=$boot;
        requestSha256=$published.requestSha256;resultSha256=$published.resultSha256}
    foreach ($name in $expected.Keys) {
        if ($claim.$name -cne $expected[$name] -or $done.$name -cne $expected[$name]) { throw 'Refresh retirement provenance differs.' }
    }
    Assert-PilotSingleFile $archive
    if ((Get-FileHash -LiteralPath $archive).Hash -cne $published.requestSha256.ToUpperInvariant()) {
        throw 'Retired refresh request is not preserved.'
    }
    return $done
}
