# Explicitly preserve a failed raw acquisition outside the working budget.
# The command owner holds gateway operation.lock and admits the installation.
# No source connection, retry, preparation, publication or deletion occurs here.
function Read-CompanionFailedWorkingFiles([string]$Directory) {
    Assert-PilotPath $Directory
    $files=@(Get-ChildItem -LiteralPath $Directory -Force)
    if ($files.Count -gt 16) { throw 'Failed capture exceeds its member bound.' }
    $total=0L
    return @(foreach ($file in $files) {
        if ($file.Name -cnotmatch '\A(?:(?:PARTMAST|BOM|SALES|INVOICE|PURCHASE)\.(?:DBF|FPT|DBT)|(?:RTMPLATE|PARTVEND|ADDRBOOK)\.DBF)\z') {
            throw 'Failed capture contains unexpected or completed evidence.'
        }
        Assert-PilotSingleFile $file.FullName
        $total+=$file.Length
        if ($file.Length -gt 268435456 -or $total -gt 1073741824) { throw 'Failed capture exceeds its byte bound.' }
        @{name=$file.Name;bytes=$file.Length;sha256=(Get-FileHash -LiteralPath $file.FullName).Hash}
    })
}

function Assert-CompanionFailedWorkingFiles([string]$Directory, [object[]]$Files) {
    $actual=@(Read-CompanionFailedWorkingFiles $Directory)
    if ($actual.Count -ne $Files.Count) { throw 'Failed capture membership changed.' }
    foreach ($file in $Files) {
        $match=@($actual | Where-Object {$_.name -ceq $file.name -and $_.bytes -eq $file.bytes -and $_.sha256 -ceq $file.sha256})
        if ($match.Count -ne 1) { throw 'Failed capture bytes changed.' }
    }
}

function Read-CompanionFailedAcquisition([hashtable]$Owner, [string]$Request, $Reader) {
    Assert-PilotUuid $Request 'N'
    Assert-CompanionReaderDisabled $Reader
    $cycle=Join-Path $Owner.root ('admin/source-cycles/'+$Request)
    $acquisition=Join-Path $Owner.root ('admin/source-acquisitions/'+$Request)
    foreach ($pair in @(@($cycle,@('intent.json')),@($acquisition,@('intent.json','failed.json','reader-stopped.json')))) {
        Assert-PilotTreeAccess $pair[0] '' ([ordered]@{''=@{grants=@{};inherit=$true}})
        $members=@(Get-ChildItem -LiteralPath $pair[0] -Force)
        if ($members.Count -ne $pair[1].Count -or @($members | Where-Object {$_.PSIsContainer -or $_.Name -cnotin $pair[1]}).Count) {
            throw 'Failed acquisition has unexpected or later-phase evidence.'
        }
    }
    foreach ($relative in @(('admin/operations/'+$Request),('admin/source-refresh/'+$Request),'admin/source-capture.json.pending')) {
        if (Test-Path -LiteralPath (Join-Path $Owner.root $relative)) { throw 'Failed acquisition advanced beyond raw capture.' }
    }
    $pending=Join-Path $Owner.root 'admin/source-cycle.pending.json'
    Assert-PilotSingleFile $pending
    $digest=(Get-FileHash -LiteralPath $pending).Hash
    $intentPath=Join-Path $cycle 'intent.json'
    if ((Get-FileHash -LiteralPath $intentPath).Hash -cne $digest) { throw 'Failed cycle claim differs.' }
    $intent=Read-PilotRuntimeJson $intentPath
    Assert-CompanionFields $intent @('schema','instanceId','sourceInstanceId','requestId','previousRequest','previousStateSha256','bootId')
    $state=Read-CompanionSourceCycleState $Owner $digest
    Assert-PilotUuid $intent.bootId 'D'
    if ($intent.schema -cne 'companion-source-cycle-intent-1' -or $intent.instanceId -cne $Owner.ids.app -or
        $intent.sourceInstanceId -cne $Owner.ids.source -or $intent.requestId -cne $Request -or
        $intent.previousRequest -cne $state.state.lastRequest -or $intent.previousStateSha256 -cne $state.sha256) {
        throw 'Failed cycle no longer follows the unchanged successful checkpoint.'
    }
    $before=(Read-CompanionAcquisitionAttempt $Owner $Request $Reader).intent
    $failure=Read-PilotRuntimeJson (Join-Path $acquisition 'failed.json')
    Assert-CompanionFields $failure @('schema','requestId','captureError','cleanupError')
    if ($failure.schema -cne 'companion-source-acquisition-failed-1' -or $failure.requestId -cne $Request -or
        $failure.captureError -isnot [string] -or -not $failure.captureError -or $null -ne $failure.cleanupError) {
        throw 'Raw acquisition failure or cleanup is unverified.'
    }
    $after=@(Read-CompanionWorkingMembership $Reader.captures)
    if (@($before.before | Where-Object {$_ -cnotin $after}).Count) { throw 'Preexisting source evidence is missing.' }
    $new=@($after | Where-Object {$_ -cnotin $before.before})
    $captures=@($new | Where-Object {$_ -cmatch '\A[a-f0-9]{32}\z'})
    $failures=@($new | Where-Object {$_ -cmatch '\Afailure-[a-f0-9]{32}\.json\z'})
    if ($captures.Count -gt 1 -or $failures.Count -gt 1 -or $captures.Count+$failures.Count -ne $new.Count) {
        throw 'Failed acquisition membership is ambiguous.'
    }
    $entries=@(foreach ($name in $new) {
        $path=Join-Path $Reader.captures $name
        if ($name -cin $captures) {
            @{name=$name;directory=$true;files=@(Read-CompanionFailedWorkingFiles $path)}
        } else {
            Assert-PilotSingleFile $path
            $file=Get-Item -LiteralPath $path
            if ($file.Length -gt 8192) { throw 'Failure diagnostic exceeds its bound.' }
            @{name=$name;directory=$false;files=@(@{name=$name;bytes=$file.Length;sha256=(Get-FileHash -LiteralPath $path).Hash})}
        }
    })
    return @{schema='companion-failed-acquisition-archive-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
        requestId=$Request;claimSha256=$digest;previousStateSha256=$state.sha256;entries=$entries}
}

function Assert-CompanionScheduledCaptureFailure($Owner, $Reader, $Evidence, [string]$Parent) {
    $files=@($Evidence.entries | Where-Object { -not $_.directory })
    if ($files.Count -ne 1) { throw 'No single native capture diagnostic permits a future attempt.' }
    $path=Join-Path $Reader.captures $files[0].name
    Assert-PilotSingleFile $path
    $null=Read-PilotText $path 8192
    if ((Get-FileHash -LiteralPath $path).Hash -cne $files[0].files[0].sha256) { throw 'Native capture diagnostic changed.' }
    $failure=Read-PilotJson $path
    Assert-CompanionFields $failure @('schema','stage','errorType','errorCode','context','observedAtUtc')
    Assert-CompanionFields $failure.context @('sid','logonType','sessionId','elevated')
    if ($failure.schema -cne 'pcmrp-source-failure-1' -or $failure.stage -ne 40 -or $failure.errorType -cne 'IOException' -or
        $failure.errorCode -notin @(-2146232800,-2147024864,-2147024863) -or
        $failure.context.sid -cne $Reader.configuration.sid -or $failure.context.logonType -ne 4 -or $failure.context.sessionId -ne 0 -or
        $failure.context.elevated -isnot [bool] -or $failure.context.elevated) { throw 'Unverified or non-capture failure requires inspection.' }
    # A verified read can keep the same generation and state hash. It ends a
    # failure streak even when there was no new data to publish.
    $lastSuccess=Read-CompanionSourceObservation $Owner
    $since=[DateTimeOffset]::MinValue
    if ($null -ne $lastSuccess) {
        $since=ConvertFrom-CompanionCheckTime $lastSuccess.checkedAtUtc
        if ($since -gt (ConvertFrom-CompanionCheckTime $failure.observedAtUtc)) { throw 'Capture failure precedes the last successful check.' }
    }
    $attempts=0
    if (Test-Path -LiteralPath $Parent) {
        foreach ($item in (Get-ChildItem -LiteralPath $Parent -Directory -Force)) {
            Assert-PilotUuid $item.Name 'N'
            $complete=Join-Path $item.FullName 'complete.json'
            Assert-PilotSingleFile $complete
            $record=Read-PilotRuntimeJson $complete
            if ($record.schema -cne 'companion-failed-acquisition-archived-1' -or $record.requestId -cne $item.Name) { throw 'Invalid retained failure history.' }
            if ($record.previousStateSha256 -ceq $Evidence.previousStateSha256 -and
                (ConvertFrom-CompanionCheckTime $record.observedAtUtc) -ge $since) { $attempts++ }
        }
    }
    if ($attempts -ge 2) { throw 'Consecutive capture failures require inspection.' }
}

function Archive-CompanionFailedAcquisition([hashtable]$Owner, [string]$Request, [switch]$Scheduled) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Request 'N'
    $reader=Read-CompanionSourceReader $Owner
    Assert-CompanionReaderDisabled $reader
    $lock=Open-CompanionReaderLock $reader
    try {
        $evidence=Read-CompanionFailedAcquisition $Owner $Request $reader
        $parent=Join-Path $Owner.root 'admin/source-failures'
        if ($Scheduled) { Assert-CompanionScheduledCaptureFailure $Owner $reader $evidence $parent }
        if (-not (Test-Path -LiteralPath $parent)) { New-PilotDirectory $parent (New-PilotDescriptor $true) }
        Assert-PilotPath $parent;Assert-PilotDescriptor (Get-Acl -LiteralPath $parent) $true
        $archive=Join-Path $parent $Request
        # Partial preservation is never silently retried or treated as success.
        New-PilotDirectory $archive (New-PilotDescriptor $true)
        $intent=Join-Path $archive 'intent.json';Write-PilotNewJson $intent $evidence
        $intentHash=(Get-FileHash -LiteralPath $intent).Hash
        foreach ($entry in $evidence.entries) {
            $source=[IO.Path]::GetFullPath((Join-Path $reader.captures $entry.name))
            $target=[IO.Path]::GetFullPath((Join-Path $archive $entry.name))
            if ([IO.Path]::GetDirectoryName($source) -ine [IO.Path]::GetFullPath($reader.captures).TrimEnd('\') -or
                [IO.Path]::GetDirectoryName($target) -ine [IO.Path]::GetFullPath($archive).TrimEnd('\')) { throw 'Failed evidence path escaped its owner.' }
            if ($entry.directory) {
                Assert-CompanionFailedWorkingFiles $source $entry.files
                [IO.Directory]::Move($source,$target)
                Set-Acl -LiteralPath $target -AclObject (New-PilotDescriptor $true)
                foreach ($file in $entry.files) { Set-Acl -LiteralPath (Join-Path $target $file.name) -AclObject (New-PilotDescriptor $false) }
                Assert-CompanionFailedWorkingFiles $target $entry.files
            } else {
                $file=$entry.files[0];Assert-PilotSingleFile $source
                if ((Get-FileHash -LiteralPath $source).Hash -cne $file.sha256) { throw 'Failure diagnostic changed.' }
                [IO.File]::Move($source,$target)
                Set-Acl -LiteralPath $target -AclObject (New-PilotDescriptor $false)
                Assert-PilotSingleFile $target
                if ((Get-FileHash -LiteralPath $target).Hash -cne $file.sha256) { throw 'Archived diagnostic differs.' }
            }
        }
        Assert-PilotTreeAccess $archive '' ([ordered]@{''=@{grants=@{};inherit=$true}})
        $pending=Join-Path $Owner.root 'admin/source-cycle.pending.json'
        $state=Read-CompanionSourceCycleState $Owner $evidence.claimSha256
        if ($state.sha256 -cne $evidence.previousStateSha256 -or
            (Get-FileHash -LiteralPath $intent).Hash -cne $intentHash) { throw 'Successful checkpoint changed during preservation.' }
        $done=@{schema='companion-failed-acquisition-archived-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
            requestId=$Request;intentSha256=$intentHash.ToLowerInvariant();claimSha256=$evidence.claimSha256;
            previousStateSha256=$state.sha256;archived=$true;published=$false;observedAtUtc=[DateTime]::UtcNow.ToString('o')}
        Write-PilotNewJson (Join-Path $archive 'complete.json') $done
        [IO.File]::Move($pending,(Join-Path $archive 'failed-claim.json'))
        $null=Read-CompanionSourceCycleState $Owner
        return $done
    } finally { $lock.Dispose() }
}
