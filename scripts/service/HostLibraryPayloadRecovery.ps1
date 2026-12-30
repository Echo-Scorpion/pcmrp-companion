# Preserve only an interrupted, still-admin-only pair before any metadata switch.
# Caller holds operation.lock. No deletion, retry, credential grant or start.
function Read-CompanionPartialLibraryFiles($Owner, $Additions) {
    $files=@{};$directories=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach($item in $Additions){
        $files[$item.path]=$item;$name=$item.path
        while($name.Contains('/')){$name=$name.Substring(0,$name.LastIndexOf('/'));$null=$directories.Add($name)}
    }
    $rows=@(foreach($group in @('library-host','library-worker')){
        $directory=Join-Path $Owner.root $group
        if(-not(Test-Path -LiteralPath $directory)){continue}
        Assert-PilotTreeAccess $Owner.root $group ([ordered]@{''=@{grants=@{};inherit=$true}})
        $pending=[Collections.Generic.Stack[string]]::new();$pending.Push($directory)
        while($pending.Count){
            $current=$pending.Pop();Assert-PilotPath $current
            foreach($child in Get-ChildItem -LiteralPath $current -Force){
                Assert-PilotPath $child.FullName
                $relative=$child.FullName.Substring($Owner.root.Length+1).Replace('\','/')
                if($child.PSIsContainer){
                    if(-not $directories.Contains($relative)){throw 'Unlisted partial library directory.'}
                    $pending.Push($child.FullName)
                }else{
                    if(-not $files.ContainsKey($relative) -or $files[$relative].path -cne $relative -or
                        $child.Length -ne $files[$relative].bytes){throw 'Unlisted or changed partial library file.'}
                    Assert-PilotUpdateFile $child.FullName $files[$relative].sha256
                    @{path=$relative;sha256=$files[$relative].sha256}
                }
            }
        }
    })
    return $rows
}

function Preserve-CompanionLibraryPayload([string]$Journal, [string]$Recovery, [string]$Address,
    [string]$PreviousSha256, [string]$NextSha256) {
    $ErrorActionPreference='Stop'
    $owner=Read-CompanionInstalledIdentity $Address $PreviousSha256
    # Identity-only admission deliberately avoids the incomplete payload tree,
    # but gateway verification still needs the private enrollment's TLS pin.
    $owner.backendCertificate=Read-PilotBackendEnrollment $owner.root $owner.ids.app 'companion'
    $gateway=Read-CompanionGatewayEnrollment $owner
    Assert-CompanionWorkerUpdateStopped $owner $gateway
    Assert-PilotStagePermissions $Journal
    if(Test-Path -LiteralPath (Join-Path $Journal 'complete.json')){throw 'Completed library payload cannot use partial preservation.'}
    $record=Read-PilotJson (Join-Path $Journal 'prepared.json')
    Assert-CompanionFields $record @('schema','root','address','instanceId','previous','next','ownerBefore','ownerAfter','gatewayBefore','gatewayAfter','preservedSha256')
    if($record.schema -cne 'companion-library-payload-update-1' -or $record.root -cne $owner.root -or
        $record.address -cne $Address -or $record.instanceId -cne $owner.ids.app -or
        $record.previous -cne $PreviousSha256 -or $record.next -cne $NextSha256){throw 'Partial library transition differs.'}
    $old=Read-PilotUpdateManifest (Join-Path $Journal 'manifest.old') $PreviousSha256
    $next=Read-PilotUpdateManifest (Join-Path $Journal 'manifest.new') $NextSha256
    $additions=@(Get-CompanionLibraryPayloadAdditions $old $next)
    foreach($row in @(Get-CompanionLibraryPayloadMetadataRows $record)){
        foreach($side in @(@('old','before'),@('new','after'))){Assert-PilotUpdateFile (Join-Path $Journal ($row.name+'.'+$side[0])) $row[$side[1]]}
        Assert-PilotUpdateFile (Join-Path $owner.root $row.path) $row.before
    }
    Assert-PilotUpdateFile (Join-Path $Journal 'preserved.json') $record.preservedSha256
    $preserved=Read-PilotJson (Join-Path $Journal 'preserved.json')
    Assert-CompanionFields $preserved @('admin/library/complete.json','backend/library.json','library/active.json','admin/source-cycle-state.json')
    foreach($property in $preserved.PSObject.Properties){Assert-PilotUpdateFile (Join-Path $owner.root $property.Name) $property.Value}
    foreach($name in @('backend/library-worker.json','backend/library-acquisition.json','admin/library-acquisition','runtime/library')){
        if(Test-Path -LiteralPath (Join-Path $owner.root $name)){throw 'Acquisition configuration or work prevents partial preservation.'}
    }
    $partial=@(Read-CompanionPartialLibraryFiles $owner $additions)
    Assert-PilotLocalPath $Recovery
    $parent=[IO.Path]::GetDirectoryName($Recovery)
    if($parent -cne [IO.Path]::GetDirectoryName($Journal) -or $Recovery -ieq $Journal -or
        $Recovery.StartsWith($Journal+'\',[StringComparison]::OrdinalIgnoreCase)){throw 'Recovery must be separate retained package history.'}
    Assert-PilotPath $parent;Assert-PilotDescriptor (Get-Acl -LiteralPath $parent) $true
    if(Test-Path -LiteralPath $Recovery){throw 'Recovery retains work; inspect instead of repeating.'}
    Assert-CompanionLibraryPayloadPathBudget $owner.root $Recovery $additions
    New-PilotDirectory $Recovery (New-PilotDescriptor $true)
    Write-PilotNewJson (Join-Path $Recovery 'intent.json') @{schema='companion-library-payload-preservation-1';instanceId=$owner.ids.app;
        previous=$PreviousSha256;next=$NextSha256;failedJournal=$Journal;preparedSha256=(Get-FileHash -LiteralPath (Join-Path $Journal 'prepared.json')).Hash;
        files=$partial;preservedSha256=$record.preservedSha256}
    foreach($name in @('library-host','library-worker')){
        $source=Join-Path $owner.root $name;$target=Join-Path $Recovery $name
        # Exact fixed subtrees; no cross-shell/computed recursive move.
        if([IO.Path]::GetFullPath($source) -cne $source -or [IO.Path]::GetDirectoryName($source) -cne $owner.root -or
            [IO.Path]::GetFullPath($target) -cne $target -or [IO.Path]::GetDirectoryName($target) -cne $Recovery){throw 'Recovery move escaped its fixed roots.'}
        if(Test-Path -LiteralPath $source){[IO.Directory]::Move($source,$target)}
    }
    foreach($item in $partial){Assert-PilotUpdateFile (Join-Path $Recovery $item.path) $item.sha256}
    $null=Read-CompanionWorkerUpdateHost $Address $PreviousSha256
    foreach($property in $preserved.PSObject.Properties){Assert-PilotUpdateFile (Join-Path $owner.root $property.Name) $property.Value}
    Assert-PilotStagePermissions $Recovery
    $receipt=@{schema='companion-library-payload-preserved-1';instanceId=$owner.ids.app;manifestSha256=$PreviousSha256;
        failedJournal=$Journal;intentSha256=(Get-FileHash -LiteralPath (Join-Path $Recovery 'intent.json')).Hash;
        preservedFiles=$partial.Count;disabledVerified=$true;observedAtUtc=[DateTime]::UtcNow.ToString('o')}
    Write-PilotNewJson (Join-Path $Recovery 'complete.json') $receipt
    return $receipt
}
