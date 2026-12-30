# Fixed synthetic-pilot binary update. No operation on import.
# The generated launcher supplies both reviewed manifest identities and holds
# the existing machine-wide pilot operation lock before calling these functions.
function Get-PilotUpdateFiles($Previous, $Next) {
    return Get-ServiceUpdateFiles $Previous $Next 'pilot'
}

function Get-ServiceUpdateFiles($Previous, $Next, [string]$Profile) {
    $spec=Get-ServicePayloadProfile $Profile
    $allowed=if ($Profile -ceq 'pilot') {
        @('database-service/Pcmrp.PilotDatabase.exe','service/Pcmrp.PilotService.exe','setup-host/Pcmrp.PilotSetup.exe',
            'enrollment/PilotBackendEnrollment.exe','enrollment/_internal/base_library.zip')
    } else {
        # Get-CompanionWorkerReplacements validates the matched gateway crypto libraries
        # and the document host's matched workers before any installed files change.
        @('worker/InventoryServiceWorker.exe','enrollment/CompanionEnrollment.exe',
            'setup-host/Pcmrp.CompanionSetup.exe','view-worker/InventoryViewWorker.exe',
            'document-worker/DocumentWorker.exe','document-host/Pcmrp.DocumentWorkerHost.exe','site/bin/Pcmrp.BridgeProof.dll',
            'site/bin/Microsoft.Bcl.Cryptography.dll','site/bin/System.Formats.Asn1.dll')
    }
    foreach ($field in @('schema','synthetic','stage','python','postgresql','runtimeLockSha256','buildLockSha256')) {
        if (($Previous.$field | ConvertTo-Json -Depth 8 -Compress) -cne ($Next.$field | ConvertTo-Json -Depth 8 -Compress)) {
            throw 'Payload update cannot change runtime dependencies or the manifest contract.'
        }
    }
    if ($Previous.files.Count -ne $Next.files.Count) { throw 'Payload update cannot add or remove files.' }
    $old=@{}; $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($item in $Previous.files) {
        Assert-ServicePayloadName $item.path $spec
        if ($old.ContainsKey($item.path)) { throw 'Duplicate prior payload member.' }
        $old[$item.path]=$item
    }
    $changes=@(foreach ($item in $Next.files) {
        if (-not $seen.Add($item.path) -or -not $old.ContainsKey($item.path) -or $old[$item.path].path -cne $item.path) {
            throw 'Payload update inventory changed.'
        }
        $before=$old[$item.path]
        if ($before.sha256 -cne $item.sha256 -or $before.bytes -ne $item.bytes) {
            if ($item.path -cnotin $allowed) { throw 'Payload update changes an unapproved member.' }
            @{path=$item.path;before=$before;after=$item}
        }
    })
    if ($changes.Count -lt 1 -or $changes.Count -gt $allowed.Count) { throw 'Payload update has no approved change.' }
    return $changes
}

function Assert-PilotUpdateFile([string]$Path, [string]$Sha256) {
    Assert-PilotSingleFile $Path
    if ($Sha256 -cnotmatch '^[A-F0-9]{64}$' -or (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -cne $Sha256) {
        throw 'Payload update file differs from its retained identity.'
    }
}

function Copy-PilotUpdateFile([string]$Source, [string]$Target, [string]$Sha256) {
    Assert-PilotUpdateFile $Source $Sha256
    $stream=[IO.FileStream]::new($Source,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try { Copy-PilotStream $stream $Target $stream.Length } finally { $stream.Dispose() }
    Assert-PilotUpdateFile $Target $Sha256
}

function Get-PilotUpdateRuleSignature($Acl) {
    $signature=Get-PilotRuleSignature $Acl
    # Enrolled payloads use allow-only grants. Do not normalize deny ordering:
    # moving a deny between explicit and inherited ACEs can change access.
    if (@($Acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) |
        Where-Object AccessControlType -NE 'Allow').Count) { throw 'Payload access descriptor contains an unenrolled deny.' }
    return $signature
}

function Replace-PilotUpdateFile([string]$Source, [string]$Target, [string]$Before, [string]$After) {
    Assert-PilotUpdateFile $Source $After
    Assert-PilotUpdateFile $Target $Before
    $beforeAcl=Get-Acl -LiteralPath $Target
    $rules=Get-PilotUpdateRuleSignature $beforeAcl
    [IO.File]::Replace($Source,$Target,[Management.Automation.Language.NullString]::Value)
    Assert-PilotUpdateFile $Target $After
    $afterAcl=Get-Acl -LiteralPath $Target
    # ReplaceFile can duplicate identical explicit/inherited ACEs and change
    # auto-inheritance bookkeeping. Preserve ownership, protection and exact
    # grants. Do not ignore changed masks, principal, deny or scope flags.
    if ($beforeAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $afterAcl.GetOwner([Security.Principal.SecurityIdentifier]).Value -or
        $beforeAcl.GetGroup([Security.Principal.SecurityIdentifier]).Value -cne $afterAcl.GetGroup([Security.Principal.SecurityIdentifier]).Value -or
        $beforeAcl.AreAccessRulesProtected -ne $afterAcl.AreAccessRulesProtected -or
        (Get-PilotUpdateRuleSignature $afterAcl) -cne $rules) { throw 'Payload replacement changed its access descriptor.' }
}

function Read-PilotUpdateManifest([string]$Path, [string]$Sha256) {
    Assert-PilotUpdateFile $Path $Sha256
    if ((Get-Item -LiteralPath $Path).Length -gt 8388608) { throw 'Oversized retained payload manifest.' }
    # The exact hash was checked against the separately reviewed package pin;
    # the complete old tree was checked before making its protected snapshot.
    return Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
}

function Assert-PilotUpdateDisabled([string]$Root, $Enrollment) {
    if ($Enrollment.phase -cne 'disabled') { throw 'Payload update requires explicitly disabled ownership.' }
    Assert-PilotDisabledHost $Root $Enrollment
    $plan=Get-PilotAccessPlan @{app=$Enrollment.identities.app;database=$Enrollment.identities.database;pool=$Enrollment.identities.pool}
    Assert-PilotHostEnrollment $Root $Enrollment $plan
    $status=Read-PilotHostStatus $Root $Enrollment
    if (-not $status.disabledVerified -or -not $status.existingLayoutUnchanged) { throw 'Payload update requires verified stopped services and unchanged IIS layout.' }
}

function Restore-PilotUpdate([string]$Root, [string]$Journal, [string]$Address, [string]$PreviousSha256, [string]$NextSha256) {
    $ErrorActionPreference='Stop'
    Assert-PilotStagePermissions $Journal
    if (Test-Path -LiteralPath (Join-Path $Journal 'complete.json')) { throw 'Completed updates cannot be rolled back by the interrupted-update repair.' }
    $record=Read-PilotJson (Join-Path $Journal 'prepared.json')
    if ($record.schema -cne 'pilot-payload-update-1' -or $record.root -cne $Root -or $record.address -cne $Address -or
        $record.previous -cne $PreviousSha256 -or $record.next -cne $NextSha256) { throw 'Update journal differs from its pinned transition.' }
    Assert-PilotUpdateFile (Join-Path $Journal 'ownership.old') $record.previousOwnership
    Assert-PilotUpdateFile (Join-Path $Journal 'ownership.new') $record.nextOwnership
    $oldOwner=Read-PilotJson (Join-Path $Journal 'ownership.old')
    $newOwner=Read-PilotJson (Join-Path $Journal 'ownership.new')
    $currentHash=(Get-FileHash -LiteralPath (Join-Path $Root 'ownership.json') -Algorithm SHA256).Hash
    if ($currentHash -ceq $record.previousOwnership) { $current=Read-PilotHostState $Root $Address $PreviousSha256 }
    elseif ($currentHash -ceq $record.nextOwnership) { $current=Read-PilotHostState $Root $Address $NextSha256 }
    else { throw 'Current ownership changed outside this update; no restoration attempted.' }
    if ($current.instanceId -cne $record.instanceId -or $oldOwner.instanceId -cne $record.instanceId -or
        $newOwner.instanceId -cne $record.instanceId) { throw 'Update instance differs.' }
    Assert-PilotUpdateDisabled $Root $current
    $previous=Read-PilotUpdateManifest (Join-Path $Journal 'manifest.old') $PreviousSha256
    $next=Read-PilotUpdateManifest (Join-Path $Journal 'manifest.new') $NextSha256
    $changes=@(Get-PilotUpdateFiles $previous $next)
    $files=@(for ($index=0; $index -lt $changes.Count; $index++) {
        @{path=$changes[$index].path;backup=($index.ToString('D2')+'.old');before=$changes[$index].before.sha256;after=$changes[$index].after.sha256}
    })+@(
        @{path='payload-manifest.json';backup='manifest.old';before=$PreviousSha256;after=$NextSha256},
        @{path='ownership.json';backup='ownership.old';before=$record.previousOwnership;after=$record.nextOwnership}
    )
    # Verify the entire rollback set before replacing any file. Unknown bytes
    # block rollback instead of overwriting another administrator's changes.
    foreach ($file in $files) {
        Assert-PilotUpdateFile (Join-Path $Journal $file.backup) $file.before
        $target=Join-Path $Root $file.path
        Assert-PilotSingleFile $target
        if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -cnotin @($file.before,$file.after)) { throw 'Unexpected installed bytes; no rollback attempted.' }
    }
    foreach ($file in $files) {
        $target=Join-Path $Root $file.path
        if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -ceq $file.before) { continue }
        $restore=Join-Path $Journal ([guid]::NewGuid().ToString('N')+'.restore')
        Copy-PilotUpdateFile (Join-Path $Journal $file.backup) $restore $file.before
        Replace-PilotUpdateFile $restore $target $file.after $file.before
    }
    $null=Read-PilotPayload $Root (Join-Path $Root 'payload-manifest.json') $PreviousSha256
    $restored=Read-PilotHostState $Root $Address $PreviousSha256
    Assert-PilotUpdateDisabled $Root $restored
    Write-PilotNewJson (Join-Path $Journal ([guid]::NewGuid().ToString('N')+'.restored.json')) @{
        schema='pilot-payload-restored-1';instanceId=$restored.instanceId;observedAtUtc=[DateTime]::UtcNow.ToString('o')
    }
    return $true
}

function Update-PilotPayload([string]$Root, [string]$Content, [string]$Journal, [string]$Address, [string]$PreviousSha256, [string]$NextSha256) {
    $ErrorActionPreference='Stop'
    if ($PreviousSha256 -cnotmatch '^[A-F0-9]{64}$' -or $NextSha256 -cnotmatch '^[A-F0-9]{64}$' -or $PreviousSha256 -ceq $NextSha256) {
        throw 'Payload update requires two distinct reviewed identities.'
    }
    $enrollment=Read-PilotHostState $Root $Address $PreviousSha256
    Assert-PilotUpdateDisabled $Root $enrollment
    $previous=Read-PilotPayload $Root (Join-Path $Root 'payload-manifest.json') $PreviousSha256
    $next=Read-PilotPayload (Join-Path $Content 'payload') (Join-Path $Content 'payload-manifest.json') $NextSha256
    $changes=@(Get-PilotUpdateFiles $previous $next)
    if (Test-Path -LiteralPath $Journal) { throw 'Retained update attempt exists; inspect it or use interrupted-update rollback, never repeat Apply.' }
    Assert-PilotLocalPath $Journal
    foreach ($protected in @($Root,$Content)) {
        if ($Journal -ieq $protected -or $Journal.StartsWith($protected+'\',[StringComparison]::OrdinalIgnoreCase) -or
            $protected.StartsWith($Journal+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Update history must be separate from installed and staged payloads.' }
    }
    $parent=[IO.Path]::GetDirectoryName($Journal)
    Assert-PilotPath $parent
    Assert-PilotDescriptor (Get-Acl -LiteralPath $parent) $true
    New-PilotDirectory $Journal (New-PilotDescriptor $true)
    $ownerPath=Join-Path $Root 'ownership.json'
    $oldOwnership=(Get-FileHash -LiteralPath $ownerPath -Algorithm SHA256).Hash
    Copy-PilotUpdateFile $ownerPath (Join-Path $Journal 'ownership.old') $oldOwnership
    $enrollment.packageIdentity=$NextSha256
    $enrollment.observedAtUtc=[DateTime]::UtcNow.ToString('o')
    Write-PilotNewJson (Join-Path $Journal 'ownership.new') $enrollment
    $newOwnership=(Get-FileHash -LiteralPath (Join-Path $Journal 'ownership.new') -Algorithm SHA256).Hash
    Copy-PilotUpdateFile (Join-Path $Root 'payload-manifest.json') (Join-Path $Journal 'manifest.old') $PreviousSha256
    Copy-PilotUpdateFile (Join-Path $Content 'payload-manifest.json') (Join-Path $Journal 'manifest.new') $NextSha256
    $files=@(for ($index=0; $index -lt $changes.Count; $index++) {
        $change=$changes[$index]; $prefix=$index.ToString('D2')
        Copy-PilotUpdateFile (Join-Path $Root $change.path) (Join-Path $Journal ($prefix+'.old')) $change.before.sha256
        Copy-PilotUpdateFile (Join-Path $Content ('payload/'+$change.path)) (Join-Path $Journal ($prefix+'.new')) $change.after.sha256
        @{path=$change.path;source=($prefix+'.new');before=$change.before.sha256;after=$change.after.sha256}
    })+@(
        @{path='payload-manifest.json';source='manifest.new';before=$PreviousSha256;after=$NextSha256},
        @{path='ownership.json';source='ownership.new';before=$oldOwnership;after=$newOwnership}
    )
    Write-PilotNewJson (Join-Path $Journal 'prepared.json') @{
        schema='pilot-payload-update-1';root=$Root;address=$Address;instanceId=$enrollment.instanceId;
        previous=$PreviousSha256;next=$NextSha256;previousOwnership=$oldOwnership;nextOwnership=$newOwnership
    }
    Assert-PilotStagePermissions $Journal
    try {
        foreach ($file in $files) {
            # Preserve the protected new snapshot as well as the old snapshot.
            $replacement=Join-Path $Journal ([guid]::NewGuid().ToString('N')+'.replace')
            Copy-PilotUpdateFile (Join-Path $Journal $file.source) $replacement $file.after
            Replace-PilotUpdateFile $replacement (Join-Path $Root $file.path) $file.before $file.after
        }
        $null=Read-PilotPayload $Root (Join-Path $Root 'payload-manifest.json') $NextSha256
        $updated=Read-PilotHostState $Root $Address $NextSha256
        Assert-PilotUpdateDisabled $Root $updated
    } catch {
        $failure=$_.Exception.Message; $rollback=$false; $rollbackError=$null
        try { $rollback=Restore-PilotUpdate $Root $Journal $Address $PreviousSha256 $NextSha256 }
        catch { $rollbackError=$_.Exception.Message }
        return @{operationSucceeded=$false;error=$failure;rollbackVerified=$rollback;rollbackError=$rollbackError;journal=$Journal}
    }
    # A receipt-storage failure after this point leaves the verified new payload
    # stopped, with all original snapshots retained for explicit inspection.
    # Publish only after the complete receipt has been written and flushed.
    # A torn pending file must not be mistaken for completed maintenance.
    $completion=Join-Path $Journal ('completion-'+[guid]::NewGuid().ToString('N')+'.pending.json')
    Write-PilotNewJson $completion @{
        schema='pilot-payload-update-complete-1';instanceId=$updated.instanceId;manifestSha256=$NextSha256;observedAtUtc=[DateTime]::UtcNow.ToString('o')
    }
    [IO.File]::Move($completion,(Join-Path $Journal 'complete.json'))
    return @{operationSucceeded=$true;disabledVerified=$true;instanceId=$updated.instanceId;changedPayloadFiles=$changes.Count;
        manifestSha256=$NextSha256;journal=$Journal;scope='Owned stopped synthetic pilot payload only; database, Reports and configuration retained'}
}

function Invoke-PilotUpdateLauncher([string]$Mode, [string]$Address, [string]$ArchivePath, [hashtable]$Pins, [string]$PreviousSha256) {
    $ErrorActionPreference='Stop'
    if ($Mode -cnotin @('Apply','Rollback') -or $PreviousSha256 -cnotmatch '^[A-F0-9]{64}$') { throw 'Invalid pinned update operation.' }
    Assert-PilotAdministrator
    if ($Mode -ceq 'Apply') { Assert-PilotAssignedAddress $Address }
    Assert-PilotPackagePins $Pins
    $nextSha256=$Pins.controls['payload-manifest.json']
    if ($PreviousSha256 -ceq $nextSha256) { throw 'Update identities must differ.' }
    $locations=Get-PilotHostLocations
    $stage=Join-Path $locations.packages $Pins.archiveSha256
    if ($Mode -ceq 'Apply' -and -not (Test-Path -LiteralPath $stage)) {
        $null=New-PilotStage $ArchivePath $locations.packages $Pins
    }
    $content=Read-PilotStage $locations.packages $Pins ($Mode -ceq 'Apply')
    $lock=Open-PilotOperationLock $locations.packages
    try {
        foreach ($name in @('HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','Set-UpPilotHost.ps1')) { . (Join-Path $content $name) }
        $journal=Join-Path $locations.packages ('update-'+$PreviousSha256+'-'+$nextSha256)
        if ($Mode -ceq 'Apply') { return Update-PilotPayload $locations.root $content $journal $Address $PreviousSha256 $nextSha256 }
        $restored=Restore-PilotUpdate $locations.root $journal $Address $PreviousSha256 $nextSha256
        return @{operationSucceeded=$restored;rollbackVerified=$restored;disabledVerified=$restored;manifestSha256=$PreviousSha256;journal=$journal}
    } finally { $lock.Dispose() }
}
