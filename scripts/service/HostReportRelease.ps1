# Explicit first Report release; separate from the unchanged worker repair owner.
# Import after package, lifecycle, update and source-controller admission helpers.
# Caller holds gateway operation.lock. No schema migration or service start here.
function Get-CompanionReportReleaseDelta($Previous, $Next) {
    $ErrorActionPreference='Stop'
    if($Previous.schema -cne 'companion-payload-1' -or $Next.schema -cne 'companion-payload-1'){
        throw 'Report release requires Companion payloads.'
    }
    foreach($name in @('schema','stage','python','postgresql')){
        if(($Previous.$name | ConvertTo-Json -Depth 8 -Compress) -cne ($Next.$name | ConvertTo-Json -Depth 8 -Compress)){
            throw 'Report release cannot change the manifest or Python/PostgreSQL distribution contract.'
        }
    }
    foreach($manifest in @($Previous,$Next)){
        foreach($name in @('runtimeLockSha256','buildLockSha256')){
            if($manifest.$name -isnot [string] -or $manifest.$name -cnotmatch '\A[A-F0-9]{64}\z'){
                throw 'Report release dependency locks must be reviewed package digests.'
            }
        }
        if($manifest.files.Count -lt 1 -or $manifest.files.Count -gt 10000){throw 'Report release inventory exceeds its bound.'}
    }
    $allowed=@(
        'database-service/Pcmrp.CompanionDatabase.exe','enrollment/CompanionEnrollment.exe','enrollment/_internal/base_library.zip',
        'library-host/Pcmrp.LibraryWorkerHost.exe','service/Pcmrp.CompanionService.exe','setup-host/Pcmrp.CompanionSetup.exe',
        'site/bin/Pcmrp.BridgeProof.dll','view-host/Pcmrp.InventoryViewHost.exe','view-worker/InventoryViewWorker.exe',
        'view-worker/_internal/base_library.zip','worker/InventoryServiceWorker.exe','worker/_internal/base_library.zip'
    )
    $migrations=@('worker','view-worker','enrollment' | ForEach-Object { $_+'/_internal/book_builder/service/migrations/005_report_preparations.sql' })
    $spec=Get-ServicePayloadProfile 'companion'
    $old=@{};$seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach($item in $Previous.files){
        Assert-ServicePayloadName $item.path $spec
        if($old.ContainsKey($item.path) -or $item.path -cmatch '\Adocument-(?:host|worker)/' -or $item.path -cin $migrations){
            throw 'First Report release requires unique prior files without the Document pair or migration five.'
        }
        $old[$item.path]=$item
    }
    $additions=@();$changes=@()
    foreach($item in $Next.files){
        Assert-ServicePayloadName $item.path $spec
        if(-not $seen.Add($item.path)){throw 'Duplicate Report release member.'}
        if($old.ContainsKey($item.path)){
            $before=$old[$item.path]
            if($before.path -cne $item.path){throw 'Report release changes a member spelling.'}
            if($before.sha256 -cne $item.sha256 -or $before.bytes -ne $item.bytes){
                if($item.path -cnotin $allowed){throw 'Report release changes an unapproved installed member.'}
                $changes+=@{path=$item.path;before=$before;after=$item}
            }
        }else{
            if($item.path -cnotmatch '\Adocument-(?:host|worker)/' -and $item.path -cnotin $migrations){
                throw 'Report release adds an unapproved member.'
            }
            $additions+=$item
        }
    }
    if($Next.files.Count -ne $old.Count+$additions.Count -or $additions.Count -gt 4096){
        throw 'Report release removes files or exceeds the addition bound.'
    }
    foreach($name in @('worker/InventoryServiceWorker.exe','view-worker/InventoryViewWorker.exe','enrollment/CompanionEnrollment.exe',
        'setup-host/Pcmrp.CompanionSetup.exe','site/bin/Pcmrp.BridgeProof.dll')){
        if(@($changes | Where-Object path -CEQ $name).Count -ne 1){throw 'Report release requires the complete host/setup/gateway replacement.'}
    }
    $document=@($spec.optionalCapabilities | Where-Object name -CEQ 'document execution')
    if($document.Count -ne 1){throw 'Fixed Document capability is unavailable.'}
    foreach($name in @($document[0].entries)+$migrations){
        if(@($additions | Where-Object path -CEQ $name).Count -ne 1){throw 'Report release requires the complete Document pair and all three migration resources.'}
    }
    $sql=@($additions | Where-Object { $_.path -cin $migrations })
    if(@($sql | Where-Object { $_.sha256 -cne $sql[0].sha256 -or $_.bytes -ne $sql[0].bytes }).Count){
        throw 'Report migration resource copies differ.'
    }
    return @{changes=$changes;additions=$additions}
}

function Get-CompanionReportReleasePreservedNames {
    return @('admin/bootstrap.json','backend/backend.json','backend/instance.id','backend/source-instance.id',
        'backend/tls.pem','backend/tls-key.pem','backend/signer-public.pem','backend/library-worker.json','backend/library.json',
        'library/active.json','admin/library/complete.json','admin/source-cycle-state.json',
        'admin/source-schedule/enrollment.json','admin/source-schedule/task.xml','server.cer')
}

function Read-CompanionReportReleaseStage([string]$Content,[string]$ManifestSha256) {
    Assert-PilotStagePermissions $Content
    $manifest=Read-CompanionPayload (Join-Path $Content 'payload') (Join-Path $Content 'payload-manifest.json') $ManifestSha256
    $launch=(Read-PilotText (Join-Path $Content 'stage.launch.json') 4096) | ConvertFrom-Json
    $done=(Read-PilotText (Join-Path $Content 'complete.json') 4096) | ConvertFrom-Json
    Assert-CompanionFields $launch @('schema','manifestSha256','path')
    Assert-CompanionFields $done @('schema','manifestSha256','path','files')
    foreach($record in @($launch,$done)){
        if($record.schema -cne 'companion-payload-stage-1' -or $record.manifestSha256 -cne $ManifestSha256 -or $record.path -cne $Content){
            throw 'Report release stage differs from its create-only claim.'
        }
    }
    if($done.files -isnot [int] -or $done.files -ne $manifest.files.Count){throw 'Report release stage completion is incomplete.'}
    Assert-CompanionBundleClosure $Content $manifest -Staged
    return $manifest
}

function Assert-CompanionReportReleaseRefreshInert($Owner) {
    $schedule=Read-CompanionSourceSchedule $Owner
    if($schedule.task.Enabled -or (Get-CompanionSourceScheduleRunningCount $schedule.task) -ne 0){
        throw 'Report release requires the existing refresh controller disabled and idle.'
    }
    $null=Read-CompanionSourceCycleState $Owner
    Assert-CompanionReaderDisabled (Read-CompanionSourceReader $Owner)
}

function Get-CompanionReportReleaseRows($Delta, $Record) {
    $rows=@(foreach($change in $Delta.changes){
        @{path=$change.path;before=$change.before.sha256;after=$change.after.sha256;
            oldRelative=('before/'+$change.path);newRelative=('after/'+$change.path)}
    })
    foreach($entry in @(@('manifest','payload-manifest.json','previous','next'),
        @('owner','ownership.json','ownerBefore','ownerAfter'),@('gateway','admin/gateway/ownership.json','gatewayBefore','gatewayAfter'))){
        $rows+=@{path=$entry[1];before=$Record.($entry[2]);after=$Record.($entry[3]);
            oldRelative=($entry[0]+'.old');newRelative=($entry[0]+'.new')}
    }
    return $rows
}

function Copy-CompanionReportReleaseMember([string]$Source,[string]$Target,[string]$Sha256) {
    $directory=[IO.Path]::GetDirectoryName($Target)
    $missing=[Collections.Generic.Stack[string]]::new()
    while(-not(Test-Path -LiteralPath $directory)){
        $missing.Push($directory);$directory=[IO.Path]::GetDirectoryName($directory)
    }
    Assert-PilotPath $directory
    while($missing.Count){New-PilotDirectory $missing.Pop() (New-PilotDescriptor $true)}
    Copy-PilotUpdateFile $Source $Target $Sha256
}

function Assert-CompanionReportReleasePaths([string]$Root,[string]$Content,[string]$Journal,$Delta) {
    Assert-PilotLocalPath $Journal
    foreach($protected in @($Root,$Content)){
        if($Journal -ieq $protected -or $Journal.StartsWith($protected+'\',[StringComparison]::OrdinalIgnoreCase) -or
            $protected.StartsWith($Journal+'\',[StringComparison]::OrdinalIgnoreCase)){
            throw 'Report release history must be separate from installed and staged content.'
        }
    }
    $paths=@((Join-Path $Journal (('x'*32)+'.replace')))
    foreach($item in $Delta.additions){$paths+=@(Join-Path $Root $item.path);$paths+=@(Join-Path $Journal ('additions/'+$item.path))}
    foreach($item in $Delta.changes){
        foreach($prefix in @('before','after')){$paths+=@(Join-Path $Journal ($prefix+'/'+$item.path))}
    }
    foreach($path in $paths){
        if($path.Length -ge 260){throw 'Report release path budget exceeded before installation intent.'}
        $directory=[IO.Path]::GetDirectoryName($path)
        while($directory -and $directory.Length -gt 3){
            if($directory.Length -gt 248){throw 'Report release directory path budget exceeded before installation intent.'}
            $directory=[IO.Path]::GetDirectoryName($directory)
        }
    }
    $parent=[IO.Path]::GetDirectoryName($Journal)
    Assert-PilotPath $parent;Assert-PilotDescriptor (Get-Acl -LiteralPath $parent) $true
    if(Test-Path -LiteralPath $Journal){throw 'Report release retains a transition; inspect instead of repeating.'}
}

function Install-CompanionReportRelease([string]$Content,[string]$Journal,[string]$Address,
    [string]$PreviousSha256,[string]$NextSha256) {
    $ErrorActionPreference='Stop'
    if($PreviousSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $NextSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $PreviousSha256 -ceq $NextSha256){
        throw 'Report release requires distinct reviewed package identities.'
    }
    $hostState=Read-CompanionWorkerUpdateHost $Address $PreviousSha256
    $owner=$hostState.owner;$root=$owner.root
    Assert-CompanionReportReleaseRefreshInert $owner
    $next=Read-CompanionReportReleaseStage $Content $NextSha256
    $delta=Get-CompanionReportReleaseDelta $owner.manifest $next
    foreach($name in @('document-host','document-worker','runtime/documents','backend/document-worker.json','admin/report-upgrade.json','admin/report-upgrade.launch')){
        if(Test-Path -LiteralPath (Join-Path $root $name)){throw 'Report release destination retains work; inspect instead of repeating.'}
    }
    foreach($item in $delta.additions){
        if(Test-Path -LiteralPath (Join-Path $root $item.path)){throw 'Report release addition already exists.'}
    }
    Assert-CompanionReportReleasePaths $root $Content $Journal $delta
    New-PilotDirectory $Journal (New-PilotDescriptor $true)
    $record=@{schema='companion-report-release-update-1';root=$root;address=$Address;instanceId=$owner.ids.app;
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
    foreach($name in @(Get-CompanionReportReleasePreservedNames)){
        $path=Join-Path $root $name;Assert-PilotSingleFile $path;$preserved[$name]=(Get-FileHash -LiteralPath $path).Hash
    }
    Write-PilotNewJson (Join-Path $Journal 'preserved.json') $preserved
    $record.preservedSha256=(Get-FileHash -LiteralPath (Join-Path $Journal 'preserved.json')).Hash
    foreach($item in $delta.additions){
        Copy-CompanionReportReleaseMember (Join-Path $Content ('payload/'+$item.path)) (Join-Path $Journal ('additions/'+$item.path)) $item.sha256
    }
    foreach($item in $delta.changes){
        Copy-CompanionReportReleaseMember (Join-Path $root $item.path) (Join-Path $Journal ('before/'+$item.path)) $item.before.sha256
        Copy-CompanionReportReleaseMember (Join-Path $Content ('payload/'+$item.path)) (Join-Path $Journal ('after/'+$item.path)) $item.after.sha256
    }
    # Every prior/replacement/addition byte is retained before any installed
    # mutation. Failure thereafter leaves a disabled host and explicit journal;
    # no automatic retry, restoration, schema upgrade or service start follows.
    Assert-PilotStagePermissions $Journal
    Write-PilotNewJson (Join-Path $Journal 'prepared.json') $record
    foreach($row in @(Get-CompanionReportReleaseRows $delta $record)){
        Assert-PilotUpdateFile (Join-Path $root $row.path) $row.before
    }
    Assert-CompanionWorkerUpdateStopped $owner $hostState.gateway
    Assert-CompanionReportReleaseRefreshInert $owner
    foreach($item in $delta.additions){
        Copy-CompanionReportReleaseMember (Join-Path $Journal ('additions/'+$item.path)) (Join-Path $root $item.path) $item.sha256
    }
    foreach($name in @('document-host','document-worker')){Set-PilotTreeAccess $root $name $owner.plan}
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
        schema='companion-report-release-update-complete-1';instanceId=$owner.ids.app;manifestSha256=$NextSha256;observedAtUtc=[DateTime]::UtcNow.ToString('o')
    }
    return @{operationSucceeded=$true;disabledVerified=$true;instanceId=$owner.ids.app;manifestSha256=$NextSha256;journal=$Journal}
}
