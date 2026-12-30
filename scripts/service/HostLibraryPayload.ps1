# Add only the complete drawing acquisition pair. Existing payload bytes and
# runtime contracts are immutable. Caller holds the gateway lifecycle lock.
function Get-CompanionLibraryPayloadAdditions($Previous, $Next) {
    foreach ($field in @('schema','synthetic','stage','python','postgresql','runtimeLockSha256','buildLockSha256')) {
        if (($Previous.$field | ConvertTo-Json -Depth 8 -Compress) -cne ($Next.$field | ConvertTo-Json -Depth 8 -Compress)) {
            throw 'Library payload transition cannot change runtime dependencies or the manifest contract.'
        }
    }
    $old=@{};$seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $spec=Get-ServicePayloadProfile 'companion'
    foreach ($item in $Previous.files) {
        Assert-ServicePayloadName $item.path $spec
        if ($item.path -cmatch '\Alibrary-(?:host|worker)/' -or $old.ContainsKey($item.path)) {
            throw 'Library payload transition requires an absent pair and unique prior inventory.'
        }
        $old[$item.path]=$item
    }
    $additions=@(foreach ($item in $Next.files) {
        Assert-ServicePayloadName $item.path $spec
        if (-not $seen.Add($item.path)) { throw 'Duplicate next library payload member.' }
        if ($old.ContainsKey($item.path)) {
            $before=$old[$item.path]
            if ($before.path -cne $item.path -or $before.bytes -ne $item.bytes -or $before.sha256 -cne $item.sha256) {
                throw 'Library payload transition changes an installed member.'
            }
        } else {
            if ($item.path -cnotmatch '\Alibrary-(?:host|worker)/') { throw 'Unapproved library payload addition.' }
            $item
        }
    })
    if ($additions.Count -lt 2 -or $additions.Count -gt 4096 -or $Next.files.Count -ne $old.Count+$additions.Count) {
        throw 'Library payload transition removes files or exceeds the addition bound.'
    }
    $library=@($spec.optionalCapabilities | Where-Object { $_.name -ceq 'drawing acquisition' })
    if ($library.Count -ne 1) { throw 'Fixed library payload capability is unavailable.' }
    foreach ($name in $library[0].entries) {
        if (@($additions | Where-Object path -CEQ $name).Count -ne 1) { throw 'Library payload transition requires the complete pair.' }
    }
    return $additions
}

function Get-CompanionLibraryPayloadMetadataRows($Record) {
    return @(
        @{path='payload-manifest.json';name='manifest';before=$Record.previous;after=$Record.next},
        @{path='ownership.json';name='owner';before=$Record.ownerBefore;after=$Record.ownerAfter},
        @{path='admin/gateway/ownership.json';name='gateway';before=$Record.gatewayBefore;after=$Record.gatewayAfter}
    )
}

function Assert-CompanionLibraryPayloadPathBudget([string]$Root, [string]$Journal, $Additions) {
    $paths=@((Join-Path $Journal (('x'*32)+'.replace')))
    foreach ($item in $Additions) {
        $paths+=@(Join-Path $Root $item.path)
        $paths+=@(Join-Path $Journal ('additions/'+$item.path))
    }
    foreach ($path in $paths) {
        if ($path.Length -ge 260) { throw 'Library payload path budget exceeded before installation intent.' }
        $directory=[IO.Path]::GetDirectoryName($path)
        while($directory -and $directory.Length -gt 3){
            if($directory.Length -gt 248){throw 'Library payload directory path budget exceeded before installation intent.'}
            $directory=[IO.Path]::GetDirectoryName($directory)
        }
    }
}

function Install-CompanionLibraryPayload([string]$Content, [string]$Journal, [string]$Address,
    [string]$PreviousSha256, [string]$NextSha256) {
    $ErrorActionPreference='Stop'
    if ($PreviousSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $NextSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or
        $PreviousSha256 -ceq $NextSha256) { throw 'Library payload transition requires distinct reviewed identities.' }
    $hostState=Read-CompanionWorkerUpdateHost $Address $PreviousSha256
    $owner=$hostState.owner;$root=$owner.root
    Assert-PilotStagePermissions $Content
    $next=Read-CompanionPayload (Join-Path $Content 'payload') (Join-Path $Content 'payload-manifest.json') $NextSha256
    $additions=@(Get-CompanionLibraryPayloadAdditions $owner.manifest $next)
    foreach ($name in @('library-host','library-worker','backend/library-worker.json','backend/library-acquisition.json','runtime/library')) {
        if (Test-Path -LiteralPath (Join-Path $root $name)) { throw 'Library payload destination retains work; inspect instead of repeating.' }
    }
    if (Test-Path -LiteralPath $Journal) { throw 'Retained library payload transition exists; inspect instead of repeating.' }
    Assert-PilotLocalPath $Journal
    Assert-CompanionLibraryPayloadPathBudget $root $Journal $additions
    foreach ($protected in @($root,$Content)) {
        if ($Journal -ieq $protected -or $Journal.StartsWith($protected+'\',[StringComparison]::OrdinalIgnoreCase) -or
            $protected.StartsWith($Journal+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Library payload history must be separate.' }
    }
    $parent=[IO.Path]::GetDirectoryName($Journal)
    Assert-PilotPath $parent
    Assert-PilotDescriptor (Get-Acl -LiteralPath $parent) $true
    # Retain intent before creating either installed subtree. Partial work has
    # no automatic retry/rollback and cannot supply completed lineage.
    New-PilotDirectory $Journal (New-PilotDescriptor $true)
    $record=@{schema='companion-library-payload-update-1';root=$root;address=$Address;instanceId=$owner.ids.app;
        previous=$PreviousSha256;next=$NextSha256}
    foreach ($entry in @(@('owner','ownership.json'),@('gateway','admin/gateway/ownership.json'))) {
        $name=$entry[0];$path=Join-Path $root $entry[1]
        $record[$name+'Before']=(Get-FileHash -LiteralPath $path).Hash
        Copy-PilotUpdateFile $path (Join-Path $Journal ($name+'.old')) $record[$name+'Before']
        $value=Read-PilotJson $path;$value.packageIdentity=$NextSha256
        Write-PilotNewJson (Join-Path $Journal ($name+'.new')) $value
        $record[$name+'After']=(Get-FileHash -LiteralPath (Join-Path $Journal ($name+'.new'))).Hash
    }
    Copy-PilotUpdateFile (Join-Path $root 'payload-manifest.json') (Join-Path $Journal 'manifest.old') $PreviousSha256
    Copy-PilotUpdateFile (Join-Path $Content 'payload-manifest.json') (Join-Path $Journal 'manifest.new') $NextSha256
    $preserved=@{}
    foreach ($name in @('admin/library/complete.json','backend/library.json','library/active.json','admin/source-cycle-state.json')) {
        $path=Join-Path $root $name
        Assert-PilotSingleFile $path
        $preserved[$name]=(Get-FileHash -LiteralPath $path).Hash
    }
    Write-PilotNewJson (Join-Path $Journal 'preserved.json') $preserved
    $record.preservedSha256=(Get-FileHash -LiteralPath (Join-Path $Journal 'preserved.json')).Hash
    Write-PilotNewJson (Join-Path $Journal 'prepared.json') $record
    New-PilotDirectory (Join-Path $Journal 'additions') (New-PilotDescriptor $true)
    foreach ($item in $additions) {
        foreach ($base in @((Join-Path $Journal 'additions'),$root)) {
            $target=Join-Path $base $item.path
            $directory=[IO.Path]::GetDirectoryName($target)
            $missing=[Collections.Generic.Stack[string]]::new()
            while (-not (Test-Path -LiteralPath $directory)) {
                $missing.Push($directory);$directory=[IO.Path]::GetDirectoryName($directory)
            }
            while ($missing.Count) { New-PilotDirectory $missing.Pop() (New-PilotDescriptor $true) }
            $source=if ($base -ceq $root) { Join-Path $Journal ('additions/'+$item.path) } else { Join-Path $Content ('payload/'+$item.path) }
            Copy-PilotUpdateFile $source $target $item.sha256
        }
    }
    foreach ($name in @('library-host','library-worker')) { Set-PilotTreeAccess $root $name $owner.plan }
    foreach ($row in @(Get-CompanionLibraryPayloadMetadataRows $record)) {
        $replacement=Join-Path $Journal ([guid]::NewGuid().ToString('N')+'.replace')
        Copy-PilotUpdateFile (Join-Path $Journal ($row.name+'.new')) $replacement $row.after
        Replace-PilotUpdateFile $replacement (Join-Path $root $row.path) $row.before $row.after
    }
    $null=Read-CompanionWorkerUpdateHost $Address $NextSha256
    foreach ($name in $preserved.Keys) { Assert-PilotUpdateFile (Join-Path $root $name) $preserved[$name] }
    Assert-PilotStagePermissions $Journal
    $receipt=@{schema='companion-library-payload-update-complete-1';instanceId=$owner.ids.app;manifestSha256=$NextSha256;
        observedAtUtc=[DateTime]::UtcNow.ToString('o')}
    Write-PilotNewJson (Join-Path $Journal 'complete.json') $receipt
    return @{operationSucceeded=$true;disabledVerified=$true;instanceId=$owner.ids.app;manifestSha256=$NextSha256;journal=$Journal}
}
