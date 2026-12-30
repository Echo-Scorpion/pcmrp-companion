# Fixed frozen application/calculation/setup repair, imported after Companion gateway lifecycle and
# the shared payload replacement helpers. No starts, data/schema migration,
# certificate change or operation on import. Caller holds gateway operation.lock.
function Read-CompanionWorkerUpdateHost([string]$Address, [string]$ManifestSha256) {
    $owner=Read-CompanionInstalledOwner $Address $ManifestSha256
    $gateway=Read-CompanionGatewayEnrollment $owner
    Assert-CompanionWorkerUpdateStopped $owner $gateway
    return @{owner=$owner;gateway=$gateway}
}

function Assert-CompanionWorkerUpdateStopped($Owner, $Gateway) {
    if ($Gateway.phase -cne 'disabled') { throw 'Worker update requires explicit Disable.' }
    $status=Read-CompanionGatewayStatus $Owner $Gateway
    if (-not $status.disabledVerified) { throw 'Worker update requires verified stopped services and withdrawn IIS.' }
}

function Get-CompanionWorkerReplacements($Changes) {
    $allowed=@(
        @{path='worker/InventoryServiceWorker.exe';name='worker'},
        @{path='enrollment/CompanionEnrollment.exe';name='enrollment'},
        @{path='setup-host/Pcmrp.CompanionSetup.exe';name='setup'},
        @{path='view-worker/InventoryViewWorker.exe';name='view'},
        @{path='document-worker/DocumentWorker.exe';name='document'},
        @{path='document-host/Pcmrp.DocumentWorkerHost.exe';name='document-host'},
        @{path='site/bin/Pcmrp.BridgeProof.dll';name='bridge'},
        @{path='site/bin/Microsoft.Bcl.Cryptography.dll';name='bridge-crypto'},
        @{path='site/bin/System.Formats.Asn1.dll';name='bridge-asn'}
    )
    if ($Changes.Count -lt 1 -or $Changes.Count -gt $allowed.Count -or
        @($Changes | Where-Object { $_.path -ceq $allowed[0].path }).Count -ne 1) {
        throw 'Expected the Companion app replacement with optional calculation, document, setup or gateway components.'
    }
    $rows=@(foreach ($entry in $allowed) {
        $found=@($Changes | Where-Object { $_.path -ceq $entry.path })
        if ($found.Count -gt 1) { throw 'Duplicate Companion replacement.' }
        if ($found.Count -eq 1) {
            @{path=$entry.path;name=$entry.name;before=$found[0].before.sha256;after=$found[0].after.sha256}
        }
    })
    if ($rows.Count -ne $Changes.Count) { throw 'Unapproved Companion replacement.' }
    if (('bridge-crypto' -cin $rows.name -or 'bridge-asn' -cin $rows.name) -and
        @('bridge','bridge-crypto','bridge-asn' | Where-Object { $_ -cnotin $rows.name }).Count) {
        throw 'The gateway cryptography update requires its matching gateway and ASN.1 library.'
    }
    if ('document-host' -cin $rows.name) {
        $required=@('worker','enrollment','view','document','document-host')
        # Keep a matched gateway and the complete Document group in the same
        # stopped update journal. Configuration, setup and libraries stay fixed.
        if ('bridge' -cin $rows.name) { $required+='bridge' }
        if ($rows.Count -ne $required.Count -or @($rows | Where-Object { $_.name -cnotin $required }).Count) {
            throw 'Document host replacement requires its four matched application workers and permits only the optional gateway.'
        }
    }
    return $rows
}

function Get-CompanionWorkerUpdateRows($Changes, $Record) {
    return @(Get-CompanionWorkerReplacements $Changes)+@(
        @{path='payload-manifest.json';name='manifest';before=$Record.previous;after=$Record.next},
        @{path='ownership.json';name='owner';before=$Record.ownerBefore;after=$Record.ownerAfter},
        @{path='admin/gateway/ownership.json';name='gateway';before=$Record.gatewayBefore;after=$Record.gatewayAfter}
    )
}

function Restore-CompanionWorkerUpdate([string]$Journal, [string]$Address, [string]$PreviousSha256, [string]$NextSha256) {
    $ErrorActionPreference='Stop'
    Assert-PilotStagePermissions $Journal
    if (Test-Path -LiteralPath (Join-Path $Journal 'complete.json')) { throw 'Completed worker update cannot use interrupted repair.' }
    $record=Read-PilotJson (Join-Path $Journal 'prepared.json')
    $root=Get-CompanionInstallationRoot
    if ($record.schema -cne 'companion-worker-update-1' -or $record.root -cne $root -or $record.address -cne $Address -or
        $record.previous -cne $PreviousSha256 -or $record.next -cne $NextSha256) { throw 'Worker update journal differs.' }
    $previous=Read-PilotUpdateManifest (Join-Path $Journal 'manifest.old') $PreviousSha256
    $next=Read-PilotUpdateManifest (Join-Path $Journal 'manifest.new') $NextSha256
    $changes=@(Get-ServiceUpdateFiles $previous $next 'companion')
    $rows=@(Get-CompanionWorkerUpdateRows $changes $record)
    # Validate the complete restoration set before replacing anything. A file
    # changed by another administrator must never be overwritten by recovery.
    foreach ($row in $rows) {
        foreach ($side in @(@('old','before'),@('new','after'))) {
            Assert-PilotUpdateFile (Join-Path $Journal ($row.name+'.'+$side[0])) $row[$side[1]]
        }
        $target=Join-Path $root $row.path
        Assert-PilotSingleFile $target
        if ((Get-FileHash -LiteralPath $target).Hash -cnotin @($row.before,$row.after)) { throw 'Unexpected installed bytes; no restoration attempted.' }
    }
    $currentOwner=Read-PilotJson (Join-Path $root 'ownership.json')
    $owner=Read-CompanionInstalledIdentity $Address $currentOwner.packageIdentity
    Assert-PilotTreeAccess $owner.root '' $owner.plan
    $owner.backendCertificate=Read-PilotBackendEnrollment $root $owner.ids.app 'companion'
    if ($record.instanceId -cne $owner.ids.app) { throw 'Worker update instance differs.' }
    # A crash may leave the two package pins on opposite sides of the same
    # transition. Both exact snapshots were checked above. Use the retained
    # disabled gateway to inspect resources independently of those package pins.
    $retainedOwner=@{root=$root;ids=$owner.ids;state=(Read-PilotJson (Join-Path $Journal 'owner.old'))}
    $gateway=ConvertTo-CompanionGatewayEnrollment $retainedOwner (Read-PilotJson (Join-Path $Journal 'gateway.old'))
    Assert-CompanionWorkerUpdateStopped $owner $gateway
    foreach ($row in $rows) {
        $target=Join-Path $root $row.path
        if ((Get-FileHash -LiteralPath $target).Hash -ceq $row.before) { continue }
        $replacement=Join-Path $Journal ([guid]::NewGuid().ToString('N')+'.restore')
        Copy-PilotUpdateFile (Join-Path $Journal ($row.name+'.old')) $replacement $row.before
        Replace-PilotUpdateFile $replacement $target $row.after $row.before
    }
    $null=Read-CompanionWorkerUpdateHost $Address $PreviousSha256
    Write-PilotNewJson (Join-Path $Journal ([guid]::NewGuid().ToString('N')+'.restored.json')) @{
        schema='companion-worker-restored-1';instanceId=$owner.ids.app;observedAtUtc=[DateTime]::UtcNow.ToString('o')
    }
    return $true
}

function Update-CompanionWorker([string]$Content, [string]$Journal, [string]$Address, [string]$PreviousSha256, [string]$NextSha256) {
    $ErrorActionPreference='Stop'
    if ($PreviousSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $NextSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or
        $PreviousSha256 -ceq $NextSha256) { throw 'Worker update requires two distinct reviewed package identities.' }
    $hostState=Read-CompanionWorkerUpdateHost $Address $PreviousSha256
    $owner=$hostState.owner;$root=$owner.root
    Assert-PilotStagePermissions $Content
    $next=Read-CompanionPayload (Join-Path $Content 'payload') (Join-Path $Content 'payload-manifest.json') $NextSha256
    $changes=@(Get-ServiceUpdateFiles $owner.manifest $next 'companion')
    $replacements=@(Get-CompanionWorkerReplacements $changes)
    if (Test-Path -LiteralPath $Journal) { throw 'Retained worker update exists; inspect or restore it, never repeat Apply.' }
    Assert-PilotLocalPath $Journal
    foreach ($protected in @($root,$Content)) {
        if ($Journal -ieq $protected -or $Journal.StartsWith($protected+'\',[StringComparison]::OrdinalIgnoreCase) -or
            $protected.StartsWith($Journal+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Worker update history must be separate.' }
    }
    Assert-PilotPath ([IO.Path]::GetDirectoryName($Journal))
    Assert-PilotDescriptor (Get-Acl -LiteralPath ([IO.Path]::GetDirectoryName($Journal))) $true
    New-PilotDirectory $Journal (New-PilotDescriptor $true)
    $record=@{schema='companion-worker-update-1';root=$root;address=$Address;instanceId=$owner.ids.app;
        previous=$PreviousSha256;next=$NextSha256}
    foreach ($entry in @(@('owner','ownership.json'),@('gateway','admin/gateway/ownership.json'))) {
        $name=$entry[0];$path=Join-Path $root $entry[1]
        $record[$name+'Before']=(Get-FileHash -LiteralPath $path).Hash
        Copy-PilotUpdateFile $path (Join-Path $Journal ($name+'.old')) $record[$name+'Before']
        $value=Read-PilotJson $path
        $value.packageIdentity=$NextSha256
        Write-PilotNewJson (Join-Path $Journal ($name+'.new')) $value
        $record[$name+'After']=(Get-FileHash -LiteralPath (Join-Path $Journal ($name+'.new'))).Hash
    }
    Copy-PilotUpdateFile (Join-Path $root 'payload-manifest.json') (Join-Path $Journal 'manifest.old') $PreviousSha256
    Copy-PilotUpdateFile (Join-Path $Content 'payload-manifest.json') (Join-Path $Journal 'manifest.new') $NextSha256
    foreach ($replacement in $replacements) {
        Copy-PilotUpdateFile (Join-Path $root $replacement.path) (Join-Path $Journal ($replacement.name+'.old')) $replacement.before
        Copy-PilotUpdateFile (Join-Path $Content ('payload/'+$replacement.path)) (Join-Path $Journal ($replacement.name+'.new')) $replacement.after
    }
    Write-PilotNewJson (Join-Path $Journal 'prepared.json') $record
    Assert-PilotStagePermissions $Journal
    $rows=@(Get-CompanionWorkerUpdateRows $changes $record)
    try {
        foreach ($row in $rows) {
            $replacement=Join-Path $Journal ([guid]::NewGuid().ToString('N')+'.replace')
            Copy-PilotUpdateFile (Join-Path $Journal ($row.name+'.new')) $replacement $row.after
            Replace-PilotUpdateFile $replacement (Join-Path $root $row.path) $row.before $row.after
        }
        $null=Read-CompanionWorkerUpdateHost $Address $NextSha256
    } catch {
        $failure=$_.Exception.Message;$restored=$false;$restoreError=$null
        try { $restored=Restore-CompanionWorkerUpdate $Journal $Address $PreviousSha256 $NextSha256 }
        catch { $restoreError=$_.Exception.Message }
        return @{operationSucceeded=$false;error=$failure;restoredVerified=$restored;restoreError=$restoreError;journal=$Journal}
    }
    $completion=Join-Path $Journal ([guid]::NewGuid().ToString('N')+'.pending.json')
    Write-PilotNewJson $completion @{
        schema='companion-worker-update-complete-1';instanceId=$owner.ids.app;manifestSha256=$NextSha256;
        observedAtUtc=[DateTime]::UtcNow.ToString('o')
    }
    [IO.File]::Move($completion,(Join-Path $Journal 'complete.json'))
    return @{operationSucceeded=$true;disabledVerified=$true;instanceId=$owner.ids.app;manifestSha256=$NextSha256;journal=$Journal}
}
