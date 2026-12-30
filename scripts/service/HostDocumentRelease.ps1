# Same-schema Document runtime/gateway refresh, separate from first Report activation.
# Import after HostReportRelease and lifecycle/source admission. Caller owns operation.lock.
# No schema command, service start or operation on import.
function Get-CompanionBookWorkerDependencies {
    return @(
        'document-worker/_internal/lxml/_elementpath.cp313-win_amd64.pyd',
        'document-worker/_internal/lxml/builder.cp313-win_amd64.pyd',
        'document-worker/_internal/lxml/etree.cp313-win_amd64.pyd',
        'document-worker/_internal/lxml/objectify.cp313-win_amd64.pyd',
        'document-worker/_internal/lxml/sax.cp313-win_amd64.pyd',
        'document-worker/_internal/lxml/html/_difflib.cp313-win_amd64.pyd',
        'document-worker/_internal/lxml/html/diff.cp313-win_amd64.pyd'
    )
}

function Get-CompanionDocumentReleaseDelta($Previous, $Next) {
    $ErrorActionPreference='Stop'
    $fields=@('schema','stage','python','postgresql','runtimeLockSha256','buildLockSha256','files')
    foreach($manifest in @($Previous,$Next)){
        Assert-CompanionFields $manifest $fields
        if($manifest.schema -cne 'companion-payload-1' -or $manifest.files.Count -lt 1 -or $manifest.files.Count -gt 10000){
            throw 'Document refresh requires bounded existing Companion payloads.'
        }
        foreach($name in @('runtimeLockSha256','buildLockSha256')){
            if($manifest.$name -isnot [string] -or $manifest.$name -cnotmatch '\A[A-F0-9]{64}\z'){throw 'Invalid Document refresh dependency pin.'}
        }
    }
    foreach($name in $fields | Where-Object {$_ -cne 'files'}){
        if(($Previous.$name | ConvertTo-Json -Depth 8 -Compress) -cne ($Next.$name | ConvertTo-Json -Depth 8 -Compress)){
            throw 'Document refresh cannot change distribution, dependencies or manifest contracts.'
        }
    }
    $runtime=@('document-host/Pcmrp.DocumentWorkerHost.exe','document-worker/DocumentWorker.exe','document-worker/_internal/base_library.zip',
        'enrollment/CompanionEnrollment.exe','enrollment/_internal/base_library.zip','view-worker/InventoryViewWorker.exe',
        'view-worker/_internal/base_library.zip','worker/InventoryServiceWorker.exe','worker/_internal/base_library.zip')
    $gateway='site/bin/Pcmrp.BridgeProof.dll'
    $allowed=$runtime+@($gateway)
    $spec=Get-ServicePayloadProfile 'companion'
    $bookDependencies=@(Get-CompanionBookWorkerDependencies);$additions=@()
    $old=@{};$seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach($item in $Previous.files){
        Assert-ServicePayloadName $item.path $spec
        if($old.ContainsKey($item.path)){throw 'Duplicate prior Document refresh member.'}
        $old[$item.path]=$item
    }
    $changes=@()
    foreach($item in $Next.files){
        Assert-ServicePayloadName $item.path $spec
        if(-not $seen.Add($item.path)){throw 'Document refresh cannot duplicate files.'}
        if(-not $old.ContainsKey($item.path)){
            if($item.path -cnotin $bookDependencies){throw 'Document refresh cannot add an unrelated file.'}
            $additions+=,$item
            continue
        }
        $before=$old[$item.path]
        if($before.path -cne $item.path){throw 'Document refresh cannot change member spelling.'}
        if($before.sha256 -cne $item.sha256 -or $before.bytes -ne $item.bytes){
            if($item.path -cnotin $allowed){throw 'Document refresh changes an unapproved installed member.'}
            $changes+=@{path=$item.path;before=$before;after=$item}
        }
    }
    $runtimeChanges=@($changes | Where-Object {$_.path -cin $runtime})
    $gatewayChanges=@($changes | Where-Object path -CEQ $gateway)
    if($Next.files.Count -ne $old.Count+$additions.Count -or $changes.Count -eq 0 -or
        $runtimeChanges.Count -notin @(0,$runtime.Count) -or $gatewayChanges.Count -gt 1){
        throw 'Document refresh requires the complete runtime pair, the gateway, or both, without removals.'
    }
    foreach($name in $old.Keys){
        if(-not $seen.Contains($name)){throw 'Document refresh cannot remove an installed member.'}
    }
    foreach($name in $allowed+@('document-host/Pcmrp.DocumentWorkerHost.exe.config')){
        if(-not $old.ContainsKey($name) -or -not $seen.Contains($name)){throw 'Document refresh requires the enrolled existing Document pair.'}
    }
    if($additions.Count -notin @(0,$bookDependencies.Count) -or ($additions.Count -gt 0 -and $runtimeChanges.Count -ne $runtime.Count)){
        throw 'Book refresh requires the complete dependency set and Document runtime.'
    }
    return @{changes=$changes;additions=$additions}
}

function Get-CompanionDocumentReleasePreservedNames {
    return @(Get-CompanionReportReleasePreservedNames)+@('backend/document-worker.json','admin/report-upgrade.json','admin/report-upgrade.launch')
}

function Assert-CompanionBookDependencyTree([string]$Path,$Additions) {
    Assert-PilotPath $Path
    $relative='document-worker/_internal/lxml'
    $files=[Collections.Generic.Dictionary[string,object]]::new([StringComparer]::Ordinal)
    foreach($item in $Additions){$files.Add($item.path.Substring($relative.Length+1),$item)}
    $pending=[Collections.Generic.Stack[string]]::new();$pending.Push($Path)
    $html=$false
    while($pending.Count){
        foreach($child in @(Get-ChildItem -LiteralPath $pending.Pop() -Force)){
            Assert-PilotPath $child.FullName
            $name=$child.FullName.Substring($Path.Length+1).Replace('\','/')
            if($child.PSIsContainer){
                if($name -cne 'html' -or $html){throw 'Unexpected Book dependency directory.'}
                $html=$true;$pending.Push($child.FullName)
            }else{
                if(-not $files.ContainsKey($name) -or $child.Length -ne $files[$name].bytes){throw 'Unexpected Book dependency file.'}
                Assert-PilotUpdateFile $child.FullName $files[$name].sha256
                $null=$files.Remove($name)
            }
        }
    }
    if($files.Count -or -not $html){throw 'Incomplete Book dependency tree.'}
}

function Protect-CompanionRecoveredBookDependencies([string]$Journal,$Owner) {
    $adminPlan=[ordered]@{''=@{grants=@{};inherit=$true}}
    $entries=@(Get-PilotAccessEntries $Journal 'book-recovered' $adminPlan)
    $appAccess=$Owner.plan['document-worker']
    foreach($entry in $entries){
        $acl=Get-Acl -LiteralPath $entry.path
        try{Assert-PilotDescriptor $acl $entry.directory @{} $true $true $true}
        catch{
            if(-not $appAccess){throw}
            Assert-PilotDescriptor $acl $entry.directory $appAccess.grants $appAccess.inherit $true $true
        }
    }
    foreach($entry in $entries){
        Set-Acl -LiteralPath $entry.path -AclObject (New-PilotDescriptor $entry.directory)
    }
    Assert-PilotStagePermissions (Join-Path $Journal 'book-recovered')
}

function Install-CompanionDocumentRelease([string]$Content,[string]$Journal,[string]$Address,
    [string]$PreviousSha256,[string]$NextSha256) {
    $ErrorActionPreference='Stop'
    if($PreviousSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $NextSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $PreviousSha256 -ceq $NextSha256){
        throw 'Document refresh requires distinct reviewed package identities.'
    }
    $hostState=Read-CompanionWorkerUpdateHost $Address $PreviousSha256
    $owner=$hostState.owner;$root=$owner.root
    Assert-CompanionReportReleaseRefreshInert $owner
    if(-not(Read-CompanionDocumentBootBinding $root $owner.ids)){throw 'Document refresh requires existing completed Report activation.'}
    $next=Read-CompanionReportReleaseStage $Content $NextSha256
    $delta=Get-CompanionDocumentReleaseDelta $owner.manifest $next
    Assert-CompanionReportReleasePaths $root $Content $Journal $delta
    $relative='document-worker/_internal/lxml'
    $target=Join-Path $root $relative
    $candidate=Join-Path $Journal 'book-candidate'
    if($delta.additions.Count -and ([IO.Path]::GetPathRoot($Journal) -cne [IO.Path]::GetPathRoot($target) -or
        [IO.Path]::GetFullPath($target) -cne $target -or [IO.Path]::GetFullPath($candidate) -cne $candidate)){
        throw 'Book dependency placement requires canonical paths on the same volume.'
    }
    New-PilotDirectory $Journal (New-PilotDescriptor $true)
    $record=@{schema='companion-document-release-update-1';root=$root;address=$Address;instanceId=$owner.ids.app;
        previous=$PreviousSha256;next=$NextSha256}
    Write-PilotNewJson (Join-Path $Journal 'intent.json') $record
    foreach($entry in @(@('owner','ownership.json'),@('gateway','admin/gateway/ownership.json'))){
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
    foreach($name in @(Get-CompanionDocumentReleasePreservedNames)){
        $path=Join-Path $root $name;Assert-PilotSingleFile $path;$preserved[$name]=(Get-FileHash -LiteralPath $path).Hash
    }
    Write-PilotNewJson (Join-Path $Journal 'preserved.json') $preserved
    $record.preservedSha256=(Get-FileHash -LiteralPath (Join-Path $Journal 'preserved.json')).Hash
    foreach($item in $delta.changes){
        Copy-CompanionReportReleaseMember (Join-Path $root $item.path) (Join-Path $Journal ('before/'+$item.path)) $item.before.sha256
        Copy-CompanionReportReleaseMember (Join-Path $Content ('payload/'+$item.path)) (Join-Path $Journal ('after/'+$item.path)) $item.after.sha256
    }
    if($delta.additions.Count){
        if(Test-Path -LiteralPath $target){
            throw 'Book dependency directories already exist outside the prior manifest.'
        }
        foreach($item in $delta.additions){
            Copy-CompanionReportReleaseMember (Join-Path $Content ('payload/'+$item.path)) (Join-Path $Journal ('additions/'+$item.path)) $item.sha256
            Copy-CompanionReportReleaseMember (Join-Path $Journal ('additions/'+$item.path)) (Join-Path $candidate ($item.path.Substring($relative.Length+1))) $item.sha256
        }
        Assert-CompanionBookDependencyTree $candidate $delta.additions
    }
    # Retain the complete old/new byte set before any installed file changes.
    Assert-PilotStagePermissions $Journal
    Write-PilotNewJson (Join-Path $Journal 'prepared.json') $record
    foreach($row in @(Get-CompanionReportReleaseRows $delta $record)){Assert-PilotUpdateFile (Join-Path $root $row.path) $row.before}
    foreach($name in $preserved.Keys){Assert-PilotUpdateFile (Join-Path $root $name) $preserved[$name]}
    Assert-CompanionWorkerUpdateStopped $owner $hostState.gateway
    Assert-CompanionReportReleaseRefreshInert $owner
    if($delta.additions.Count){
        Assert-PilotPath ([IO.Path]::GetDirectoryName($target))
        [IO.Directory]::Move($candidate,$target)
        Set-PilotTreeAccess $root $relative $owner.plan
    }
    foreach($row in @(Get-CompanionReportReleaseRows $delta $record)){
        $replacement=Join-Path $Journal ([guid]::NewGuid().ToString('N')+'.replace')
        Copy-PilotUpdateFile (Join-Path $Journal $row.newRelative) $replacement $row.after
        Replace-PilotUpdateFile $replacement (Join-Path $root $row.path) $row.before $row.after
    }
    $null=Read-CompanionWorkerUpdateHost $Address $NextSha256
    foreach($name in $preserved.Keys){Assert-PilotUpdateFile (Join-Path $root $name) $preserved[$name]}
    Assert-CompanionReportReleaseRefreshInert $owner
    Assert-PilotStagePermissions $Journal
    Write-PilotNewJson (Join-Path $Journal 'complete.json') @{
        schema='companion-document-release-update-complete-1';instanceId=$owner.ids.app;manifestSha256=$NextSha256;observedAtUtc=[DateTime]::UtcNow.ToString('o')
    }
    return @{operationSucceeded=$true;disabledVerified=$true;instanceId=$owner.ids.app;manifestSha256=$NextSha256;journal=$Journal}
}

function Restore-CompanionDocumentRelease([string]$Journal,[string]$Address,[string]$PreviousSha256,[string]$NextSha256,
    [switch]$BeforeStart) {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Journal
    Assert-PilotDescriptor (Get-Acl -LiteralPath $Journal) $true
    $completion=Join-Path $Journal 'complete.json'
    if((Test-Path -LiteralPath $completion) -ne [bool]$BeforeStart){
        throw 'Select exact interrupted or completed-before-start Document recovery.'
    }
    $prepared=Join-Path $Journal 'prepared.json'
    Assert-PilotSingleFile $prepared
    $record=Read-PilotJson $prepared
    $root=Get-CompanionInstallationRoot
    Assert-CompanionFields $record @('schema','root','address','instanceId','previous','next','ownerBefore','ownerAfter','gatewayBefore','gatewayAfter','preservedSha256')
    if($record.schema -cne 'companion-document-release-update-1' -or $record.root -cne $root -or
        $record.address -cne $Address -or $record.previous -cne $PreviousSha256 -or $record.next -cne $NextSha256){
        throw 'Document recovery journal differs from the selected transition.'
    }
    if($BeforeStart){
        Assert-PilotSingleFile $completion
        $done=Read-PilotJson $completion
        Assert-CompanionFields $done @('schema','instanceId','manifestSha256','observedAtUtc')
        if($done.schema -cne 'companion-document-release-update-complete-1' -or
            $done.instanceId -cne $record.instanceId -or $done.manifestSha256 -cne $NextSha256){
            throw 'Document rollback requires exact completion evidence.'
        }
    }
    $old=Read-PilotUpdateManifest (Join-Path $Journal 'manifest.old') $PreviousSha256
    $new=Read-PilotUpdateManifest (Join-Path $Journal 'manifest.new') $NextSha256
    $delta=Get-CompanionDocumentReleaseDelta $old $new
    $rows=@(Get-CompanionReportReleaseRows $delta $record)
    foreach($row in $rows){
        Assert-PilotUpdateFile (Join-Path $Journal $row.oldRelative) $row.before
        Assert-PilotUpdateFile (Join-Path $Journal $row.newRelative) $row.after
        $path=Join-Path $root $row.path
        Assert-PilotSingleFile $path
        if((Get-FileHash -LiteralPath $path).Hash -cnotin @($row.before,$row.after)){
            throw 'Installed file differs from both retained Document versions.'
        }
    }
    $preservedPath=Join-Path $Journal 'preserved.json'
    Assert-PilotUpdateFile $preservedPath $record.preservedSha256
    $preserved=Read-PilotJson $preservedPath
    $names=@(Get-CompanionDocumentReleasePreservedNames)
    Assert-CompanionFields $preserved $names
    foreach($name in $names){Assert-PilotUpdateFile (Join-Path $root $name) $preserved.$name}
    $ownerState=Read-PilotJson (Join-Path $root 'ownership.json')
    $owner=Read-CompanionInstalledIdentity $Address $ownerState.packageIdentity
    if($owner.ids.app -cne $record.instanceId){throw 'Document recovery instance differs.'}
    $owner.backendCertificate=Read-PilotBackendEnrollment $root $owner.ids.app 'companion'
    $priorOwner=@{root=$root;ids=$owner.ids;state=(Read-PilotJson (Join-Path $Journal 'owner.old'));plan=$owner.plan}
    $gateway=ConvertTo-CompanionGatewayEnrollment $priorOwner (Read-PilotJson (Join-Path $Journal 'gateway.old'))
    Assert-CompanionWorkerUpdateStopped $owner $gateway
    Assert-CompanionReportReleaseRefreshInert $priorOwner
    if($delta.additions.Count){
        $target=Join-Path $root 'document-worker/_internal/lxml'
        $candidate=Join-Path $Journal 'book-candidate'
        $quarantine=Join-Path $Journal 'book-recovered'
        $present=@(@($target,$candidate,$quarantine) | Where-Object {Test-Path -LiteralPath $_})
        if($present.Count -ne 1 -or [IO.Path]::GetFullPath($quarantine) -cne $quarantine -or
            [IO.Path]::GetFullPath($target) -cne $target -or
            [IO.Path]::GetPathRoot($quarantine) -cne [IO.Path]::GetPathRoot($target)){
            throw 'Book dependency recovery paths differ.'
        }
        Assert-CompanionBookDependencyTree $present[0] $delta.additions
        if($present[0] -ceq $target){[IO.Directory]::Move($target,$quarantine)}
        if(Test-Path -LiteralPath $quarantine){
            Protect-CompanionRecoveredBookDependencies $Journal $owner
        }
    }
    foreach($row in $rows){
        $target=Join-Path $root $row.path
        if((Get-FileHash -LiteralPath $target).Hash -ceq $row.before){continue}
        $replacement=Join-Path $Journal ([guid]::NewGuid().ToString('N')+'.restore')
        Copy-PilotUpdateFile (Join-Path $Journal $row.oldRelative) $replacement $row.before
        Replace-PilotUpdateFile $replacement $target $row.after $row.before
    }
    $null=Read-CompanionWorkerUpdateHost $Address $PreviousSha256
    foreach($name in $names){Assert-PilotUpdateFile (Join-Path $root $name) $preserved.$name}
    Assert-CompanionReportReleaseRefreshInert $priorOwner
    Assert-PilotStagePermissions $Journal
    $receipt=@{schema='companion-document-release-restored-1';operationSucceeded=$true;disabledVerified=$true;
        instanceId=$owner.ids.app;manifestSha256=$PreviousSha256;observedAtUtc=[DateTime]::UtcNow.ToString('o')}
    $receiptPath=Join-Path $Journal 'restored.json'
    if(-not(Test-Path -LiteralPath $receiptPath)){Write-PilotNewJson $receiptPath $receipt}
    return $receipt
}
