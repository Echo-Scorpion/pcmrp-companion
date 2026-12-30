# Fixed-path working-copy retention. Caller admits the complete service/reader
# installations, verifies the reader disabled with no instances, and holds both
# gateway operation.lock and the reader.lock for the whole operation. No imports
# execute tasks, access the source share, or remove published generations.
function Read-CompanionWorkingCapture([string]$Directory, [string]$SourceInstance, [string]$Capture, [string]$ReceiptSha256) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $SourceInstance 'D'; Assert-PilotUuid $Capture 'N'
    if ($ReceiptSha256 -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Invalid capture receipt identity.' }
    Assert-PilotPath $Directory
    $receipt=Join-Path $Directory 'complete.json'
    Assert-PilotSingleFile $receipt
    $null=Read-PilotText $receipt 16384
    if ((Get-FileHash -LiteralPath $receipt).Hash -cne $ReceiptSha256.ToUpperInvariant()) { throw 'Selected capture receipt changed.' }
    $value=Read-PilotJson $receipt
    if ($value.schema -cnotin @('pcmrp-source-capture-1','pcmrp-source-capture-2') -or
        $value.instanceId -cne $SourceInstance -or $value.captureId -cne $Capture -or
        @($value.files).Count -lt 3 -or @($value.files).Count -gt 16) { throw 'Capture differs from selected source history.' }
    $files=[Collections.Generic.List[object]]::new()
    $names=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $total=0L
    foreach ($file in $value.files) {
        Assert-CompanionFields $file @('name','bytes','sha256','lastWriteUtcTicks')
        if ($file.name -isnot [string] -or $file.name -cnotmatch '\A(?:(?:PARTMAST|BOM|SALES|INVOICE|PURCHASE)\.(?:DBF|FPT|DBT)|(?:RTMPLATE|PARTVEND|ADDRBOOK)\.DBF)\z' -or
            ($file.name -cin @('RTMPLATE.DBF','PARTVEND.DBF','ADDRBOOK.DBF') -and $value.schema -cne 'pcmrp-source-capture-2') -or
            -not $names.Add($file.name) -or ($file.bytes -isnot [int] -and $file.bytes -isnot [long]) -or
            $file.bytes -lt 1 -or $file.bytes -gt 268435456 -or $file.sha256 -isnot [string] -or $file.sha256 -cnotmatch '\A[A-F0-9]{64}\z') {
            throw 'Invalid capture file inventory.'
        }
        $total+=$file.bytes
        if ($total -gt 1073741824) { throw 'Capture exceeds its byte bound.' }
        $files.Add(@{name=$file.name;bytes=$file.bytes;sha256=$file.sha256})
    }
    if ($names.Contains('PARTVEND.DBF') -ne $names.Contains('ADDRBOOK.DBF')) { throw 'Unpaired supplier catalog.' }
    $required=@('PARTMAST.DBF','BOM.DBF','SALES.DBF')
    if ($value.schema -ceq 'pcmrp-source-capture-2') { $required+='PURCHASE.DBF' }
    foreach ($name in $required) { if (-not $names.Contains($name)) { throw 'Capture lacks a required table.' } }
    foreach ($name in $names) { if (-not $names.Contains(($name.Split('.')[0]+'.DBF'))) { throw 'Capture memo lacks its table.' } }
    $files.Add(@{name='complete.json';bytes=(Get-Item -LiteralPath $receipt).Length;sha256=$ReceiptSha256.ToUpperInvariant()})
    Assert-CompanionWorkingFiles $Directory $files.ToArray()
    return @{sourceInstanceId=$SourceInstance;captureId=$Capture;receiptSha256=$ReceiptSha256;files=$files.ToArray();bytes=($total+(Get-Item -LiteralPath $receipt).Length)}
}

function Assert-CompanionWorkingFiles([string]$Directory, [object[]]$Files) {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Directory
    if (-not (Get-Item -LiteralPath $Directory).PSIsContainer -or $Files.Count -lt 4 -or $Files.Count -gt 17) { throw 'Invalid working-copy directory.' }
    $actual=@(Get-ChildItem -LiteralPath $Directory -Force)
    if ($actual.Count -ne $Files.Count -or @($actual | Where-Object { $_.Name -cnotin $Files.name }).Count) { throw 'Working-copy membership changed.' }
    foreach ($file in $Files) {
        $path=Join-Path $Directory $file.name
        Assert-PilotSingleFile $path
        if ((Get-Item -LiteralPath $path).Length -ne $file.bytes -or (Get-FileHash -LiteralPath $path).Hash -cne $file.sha256) {
            throw 'Working-copy bytes changed.'
        }
    }
}

function Read-CompanionSourceRetentionPolicy([hashtable]$Owner) {
    $ErrorActionPreference='Stop'
    Assert-CompanionIdentities $Owner.root 'app' $Owner.ids
    # The enrolled policy pins the two original migration captures explicitly.
    # New working copies cannot be archived by invoking this operation with them.
    $policyPath=Join-Path $Owner.root 'admin/source-retention.json'
    Assert-PilotSingleFile $policyPath
    $policy=Read-PilotJson $policyPath
    Assert-CompanionFields $policy @('schema','instanceId','sourceInstanceId','keepSuccessfulWorkingCopies','migrationCaptures')
    if ($policy.schema -cne 'companion-source-retention-1' -or $policy.instanceId -cne $Owner.ids.app -or
        $policy.sourceInstanceId -cne $Owner.ids.source -or $policy.keepSuccessfulWorkingCopies -isnot [int] -or
        $policy.keepSuccessfulWorkingCopies -ne 2 -or @($policy.migrationCaptures).Count -ne 2) { throw 'Source retention policy differs.' }
    $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($entry in $policy.migrationCaptures) {
        Assert-CompanionFields $entry @('captureId','receiptSha256')
        Assert-PilotUuid $entry.captureId 'N'
        if (-not $seen.Add($entry.captureId) -or $entry.receiptSha256 -isnot [string] -or $entry.receiptSha256 -cnotmatch '\A[a-f0-9]{64}\z') {
            throw 'Invalid migration capture selection.'
        }
    }
    return $policy
}

function Archive-CompanionMigrationCapture([hashtable]$Owner, [string]$Capture, [string]$ReceiptSha256) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Capture 'N'
    $policy=Read-CompanionSourceRetentionPolicy $Owner
    $selected=@($policy.migrationCaptures | Where-Object { $_.captureId -ceq $Capture -and $_.receiptSha256 -ceq $ReceiptSha256 })
    if ($selected.Count -ne 1) { throw 'Capture is not selected migration history.' }
    $reader=Join-Path ([IO.Path]::GetDirectoryName($Owner.root)) 'PCMRPSourceReader'
    $working=Join-Path (Join-Path $reader 'captures') $Capture
    $inventory=Read-CompanionWorkingCapture $working $Owner.ids.source $Capture $ReceiptSha256
    $history=Join-Path $Owner.root 'admin/source-history'
    if (-not (Test-Path -LiteralPath $history)) { New-PilotDirectory $history (New-PilotDescriptor $true) }
    Assert-PilotDescriptor (Get-Acl -LiteralPath $history) $true
    $claim=Join-Path $history $Capture
    New-PilotDirectory $claim (New-PilotDescriptor $true)
    $archive=Join-Path $claim 'capture'
    New-PilotDirectory $archive (New-PilotDescriptor $true)
    Write-PilotNewJson (Join-Path $claim 'intent.json') $inventory
    foreach ($file in $inventory.files) {
        Copy-CompanionPinnedInput (Join-Path $working $file.name) (Join-Path $archive $file.name) $file.bytes $file.sha256
    }
    Assert-CompanionWorkingFiles $archive $inventory.files
    Assert-PilotTreeAccess $claim '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    Write-PilotNewJson (Join-Path $claim 'archived.json') @{schema='companion-source-history-1';instanceId=$Owner.ids.app;
        sourceInstanceId=$Owner.ids.source;captureId=$Capture;receiptSha256=$ReceiptSha256;bytes=$inventory.bytes;archiveVerified=$true}
    # Both fixed paths have been admitted, with identical complete inventories.
    # Recheck the whole working set before the first removal, then each leaf.
    # No recursive deletion: unexpected remaining membership prevents completion.
    Assert-CompanionWorkingFiles $working $inventory.files
    foreach ($file in $inventory.files) {
        $path=Join-Path $working $file.name
        Assert-PilotSingleFile $path
        if ((Get-FileHash -LiteralPath $path).Hash -cne $file.sha256) { throw 'Working-copy bytes changed before removal.' }
        Remove-Item -LiteralPath $path -ErrorAction Stop
    }
    Assert-PilotPath $working
    [IO.Directory]::Delete($working,$false)
    Assert-CompanionWorkingFiles $archive $inventory.files
    $result=@{schema='companion-source-history-complete-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
        captureId=$Capture;receiptSha256=$ReceiptSha256;archiveVerified=$true;workingCopyRemoved=$true;bytes=$inventory.bytes}
    Write-PilotNewJson (Join-Path $claim 'complete.json') $result
    return $result
}

# A raw working copy can be removed only when two DISTINCT later publications
# have already been acknowledged. Callers hold the same reader/gateway locks and
# verify the reader stopped. Native completion proves the decoder Job is empty.
function Remove-CompanionOlderWorkingCopy([hashtable]$Owner, [string]$Request, [string[]]$NewerRequests) {
    $ErrorActionPreference='Stop'
    $policy=Read-CompanionSourceRetentionPolicy $Owner
    Assert-PilotUuid $Request 'N'
    if ($NewerRequests.Count -ne $policy.keepSuccessfulWorkingCopies -or @($NewerRequests | Select-Object -Unique).Count -ne 2) {
        throw 'Two distinct later publications are required for working-copy retention.'
    }
    $older=Read-CompanionPublishedSource $Owner $Request
    if ($older.staged.captureId -cin @($policy.migrationCaptures.captureId)) { throw 'Original migration history cannot be pruned.' }
    $successors=@(foreach ($next in $NewerRequests) { Read-CompanionPublishedSource $Owner $next })
    $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $null=$seen.Add($older.staged.captureId)
    foreach ($next in $successors) {
        if ($next.cursor -le $older.cursor -or -not $seen.Add($next.staged.captureId)) { throw 'Retention requires two distinct newer successful captures.' }
    }
    if ($successors[0].cursor -eq $successors[1].cursor) { throw 'Publication cursors must be distinct.' }
    $operation=Join-Path $Owner.root ('admin/operations/'+$Request)
    $claim=Join-Path $operation 'working-copy-removal'
    # Every retained claim, including completed cleanup, is explicit evidence.
    # The orchestrator skips verified completions; it must never replay a claim.
    if (Test-Path -LiteralPath $claim) { throw 'Working-copy removal already has retained evidence; do not repeat it.' }
    $reader=Join-Path ([IO.Path]::GetDirectoryName($Owner.root)) 'PCMRPSourceReader'
    # The two newer publications must still have complete working copies. An
    # already-pruned successor cannot count toward the two copies being kept.
    foreach ($next in $successors) {
        $nextWorking=Join-Path $reader ('captures/'+$next.staged.captureId)
        $kept=Read-CompanionWorkingCapture $nextWorking $Owner.ids.source $next.staged.captureId $next.staged.receiptSha256
        $nextDecoded=Join-Path $Owner.root ('admin/operations/'+$next.staged.setupRequest+'/generation/source')
        Assert-CompanionWorkingFiles $nextDecoded @($kept.files | Where-Object name -cne 'complete.json')
    }
    $working=Join-Path $reader ('captures/'+$older.staged.captureId)
    $inventory=Read-CompanionWorkingCapture $working $Owner.ids.source $older.staged.captureId $older.staged.receiptSha256
    $generation=Join-Path $operation 'generation'
    $receipt=Join-Path $generation 'capture.json'
    Assert-PilotSingleFile $receipt
    if ((Get-FileHash -LiteralPath $receipt).Hash -cne $older.staged.receiptSha256.ToUpperInvariant()) { throw 'Decoder receipt differs from the published capture.' }
    $decoded=Join-Path $generation 'source'
    $rawFiles=@($inventory.files | Where-Object name -cne 'complete.json')
    Assert-CompanionWorkingFiles $decoded $rawFiles
    # Check both complete removal inventories before the first deletion. The
    # decoder's receipt, manifest, sealed snapshot and native records stay.
    $null=Read-CompanionSourceGeneration $generation $older.staged $Owner.ids.source
    New-PilotDirectory $claim (New-PilotDescriptor $true)
    Write-PilotNewJson (Join-Path $claim 'intent.json') @{schema='companion-working-removal-1';instanceId=$Owner.ids.app;
        sourceInstanceId=$Owner.ids.source;setupRequest=$Request;capture=$inventory;
        publication=$older;successors=$successors}
    $intentSha256=(Get-FileHash -LiteralPath (Join-Path $claim 'intent.json')).Hash.ToLowerInvariant()
    foreach ($target in @(@{path=$working;files=$inventory.files},@{path=$decoded;files=$rawFiles})) {
        Assert-CompanionWorkingFiles $target.path $target.files
    }
    foreach ($target in @(@{path=$working;files=$inventory.files},@{path=$decoded;files=$rawFiles})) {
        foreach ($file in $target.files) {
            $path=Join-Path $target.path $file.name
            Assert-PilotSingleFile $path
            if ((Get-FileHash -LiteralPath $path).Hash -cne $file.sha256) { throw 'Working-copy bytes changed before removal.' }
            Remove-Item -LiteralPath $path -ErrorAction Stop
        }
        Assert-PilotPath $target.path
        [IO.Directory]::Delete($target.path,$false)
    }
    $null=Read-CompanionPublishedSource $Owner $Request
    $null=Read-CompanionSourceGeneration $generation $older.staged $Owner.ids.source
    if ((Get-FileHash -LiteralPath $receipt).Hash -cne $older.staged.receiptSha256.ToUpperInvariant()) { throw 'Preserved decoder receipt changed.' }
    if ((Get-FileHash -LiteralPath (Join-Path $claim 'intent.json')).Hash -cne $intentSha256.ToUpperInvariant()) { throw 'Working removal intent changed.' }
    $result=@{schema='companion-working-removal-complete-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
        setupRequest=$Request;captureId=$older.staged.captureId;receiptSha256=$older.staged.receiptSha256;
        sourceWorkingRemoved=$true;decoderWorkingRemoved=$true;publicationPreserved=$true;newerRequests=$NewerRequests;intentSha256=$intentSha256}
    Write-PilotNewJson (Join-Path $claim 'complete.json') $result
    return $result
}

# Completed removals can be inspected after their successors have themselves
# aged out. Verify preserved publication/native evidence, not missing raw bytes.
function Read-CompanionWorkingRemoval([hashtable]$Owner, [string]$Request) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Request 'N'
    $policy=Read-CompanionSourceRetentionPolicy $Owner
    $published=Read-CompanionPublishedSource $Owner $Request
    if ($published.staged.captureId -cin @($policy.migrationCaptures.captureId)) { throw 'Original migration history cannot be pruned.' }
    $claim=Join-Path $Owner.root ('admin/operations/'+$Request+'/working-copy-removal')
    Assert-PilotTreeAccess $claim '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    $intentPath=Join-Path $claim 'intent.json'
    $null=Read-PilotText $intentPath 65536
    $intent=Read-PilotJson $intentPath
    Assert-CompanionFields $intent @('schema','instanceId','sourceInstanceId','setupRequest','capture','publication','successors')
    $resultPath=Join-Path $claim 'complete.json'
    $null=Read-PilotText $resultPath 4096
    $result=Read-PilotJson $resultPath
    Assert-CompanionFields $result @('schema','instanceId','sourceInstanceId','setupRequest','captureId','receiptSha256',
        'sourceWorkingRemoved','decoderWorkingRemoved','publicationPreserved','newerRequests','intentSha256')
    if ($result.intentSha256 -isnot [string] -or $result.intentSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or
        (Get-FileHash -LiteralPath $intentPath).Hash -cne $result.intentSha256.ToUpperInvariant()) {
        throw 'Working removal inventory or intent changed.'
    }
    if ($intent.schema -cne 'companion-working-removal-1' -or $intent.instanceId -cne $Owner.ids.app -or
        $intent.sourceInstanceId -cne $Owner.ids.source -or $intent.setupRequest -cne $Request -or
        $result.schema -cne 'companion-working-removal-complete-1' -or $result.instanceId -cne $Owner.ids.app -or
        $result.sourceInstanceId -cne $Owner.ids.source -or $result.setupRequest -cne $Request -or
        $result.captureId -cne $published.staged.captureId -or $result.receiptSha256 -cne $published.staged.receiptSha256 -or
        $intent.capture.sourceInstanceId -cne $Owner.ids.source -or $intent.capture.captureId -cne $result.captureId -or
        $intent.capture.receiptSha256 -cne $result.receiptSha256 -or
        $result.newerRequests -isnot [array] -or $result.newerRequests.Count -ne 2 -or
        $intent.successors -isnot [array] -or $intent.successors.Count -ne 2) { throw 'Working removal completion differs from its intent.' }
    foreach ($name in @('sourceWorkingRemoved','decoderWorkingRemoved','publicationPreserved')) {
        if ($result.$name -isnot [bool] -or -not $result.$name) { throw 'Working removal is not complete.' }
    }
    $successors=@(foreach ($next in $result.newerRequests) { Assert-PilotUuid $next 'N'; Read-CompanionPublishedSource $Owner $next })
    $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $null=$seen.Add($published.staged.captureId)
    foreach ($next in $successors) {
        if ($next.cursor -le $published.cursor -or -not $seen.Add($next.staged.captureId)) { throw 'Removal successors are not distinct newer captures.' }
    }
    if ($successors[0].cursor -eq $successors[1].cursor) { throw 'Removal successor cursors are not distinct.' }
    $pairs=@(@{actual=$published;saved=$intent.publication},@{actual=$successors[0];saved=$intent.successors[0]},@{actual=$successors[1];saved=$intent.successors[1]})
    foreach ($pair in $pairs) {
        foreach ($name in @('cursor','requestSha256','resultSha256')) {
            if ($pair.actual.$name -cne $pair.saved.$name) { throw 'Removal publication evidence changed.' }
        }
        if ($pair.actual.staged.setupRequest -cne $pair.saved.staged.setupRequest -or
            $pair.actual.staged.captureId -cne $pair.saved.staged.captureId) { throw 'Removal publication selection changed.' }
    }
    $generation=Join-Path $Owner.root ('admin/operations/'+$Request+'/generation')
    $null=Read-CompanionSourceGeneration $generation $published.staged $Owner.ids.source
    $receipt=Join-Path $generation 'capture.json'
    Assert-PilotSingleFile $receipt
    if ((Get-FileHash -LiteralPath $receipt).Hash -cne $result.receiptSha256.ToUpperInvariant()) { throw 'Preserved decoder receipt changed.' }
    $reader=Join-Path ([IO.Path]::GetDirectoryName($Owner.root)) 'PCMRPSourceReader'
    foreach ($path in @((Join-Path $reader ('captures/'+$result.captureId)),(Join-Path $generation 'source'))) {
        if (Test-Path -LiteralPath $path) { throw 'Completed working removal has unexpected remaining files.' }
    }
    return $result
}
