# Real closed payloads, retained bytes and NTFS replacement; privileged host,
# scheduler and ACL boundaries are substituted. No services or database calls.
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')){
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle',
    'HostSource','HostRefresh','HostSourceRetention','HostAcquisition','HostSourcePreparation','HostSourceCycle','HostWorkerUpdate',
    'HostSourceScheduleTask','HostSourceSchedule','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind')){. (Join-Path $PSScriptRoot ($name+'.ps1'))}
$script:reportReleaseCopy=${function:Copy-PilotUpdateFile}
$script:reportReleaseReplace=${function:Replace-PilotUpdateFile}
$script:reportReleaseHost=${function:Read-CompanionWorkerUpdateHost}

function New-DocumentGatewayVariant([string]$Kind,[string]$Base,[string]$Root,$Manifest,[string[]]$Runtime) {
    $seed=Join-Path $Base 'stage'
    $next=$Manifest | ConvertTo-Json -Depth 8 | ConvertFrom-Json
    if($Kind -ceq 'gateway'){
        foreach($name in $Runtime){
            $path=Join-Path $seed ('payload/'+$name)
            Copy-Item -LiteralPath (Join-Path $Root $name) -Destination $path -Force
            $row=$next.files | Where-Object path -CEQ $name
            $row.bytes=(Get-Item -LiteralPath $path).Length;$row.sha256=(Get-FileHash -LiteralPath $path).Hash
        }
    }elseif($Kind -cne 'combined'){throw 'Unknown document gateway fixture'}
    $name='site/bin/Pcmrp.BridgeProof.dll';$path=Join-Path $seed ('payload/'+$name)
    [IO.File]::WriteAllText($path,'new inert document gateway')
    $row=$next.files | Where-Object path -CEQ $name
    $row.bytes=(Get-Item -LiteralPath $path).Length;$row.sha256=(Get-FileHash -LiteralPath $path).Hash
    [IO.File]::WriteAllText((Join-Path $seed 'payload-manifest.json'),($next | ConvertTo-Json -Depth 8))
    $sha=(Get-FileHash -LiteralPath (Join-Path $seed 'payload-manifest.json')).Hash
    $stage=Join-Path $Base ('protected-'+$Kind+'-stage')
    $null=New-CompanionPayloadStage $seed $sha $stage
    return @{content=$stage;manifest=$next;sha256=$sha}
}

Describe 'Stopped same-schema Document refresh installation' {
    BeforeEach {
        $base=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $root=Join-Path $base 'installed';$content=Join-Path $base 'stage';$journal=Join-Path $base 'journal'
        foreach($name in @('installed/admin/gateway','installed/backend','installed/database/data','installed/runtime/documents','stage/payload')){
            New-Item -ItemType Directory -Path (Join-Path $base $name) -Force | Out-Null
        }
        $changed=@('document-host/Pcmrp.DocumentWorkerHost.exe','document-worker/DocumentWorker.exe','document-worker/_internal/base_library.zip',
            'enrollment/CompanionEnrollment.exe','enrollment/_internal/base_library.zip','view-worker/InventoryViewWorker.exe',
            'view-worker/_internal/base_library.zip','worker/InventoryServiceWorker.exe','worker/_internal/base_library.zip')
        $names=@((Get-ServicePayloadProfile 'companion').entries)+$changed+@('library-worker/LibraryWorker.exe','library-host/Pcmrp.LibraryWorkerHost.exe','library-host/Pcmrp.LibraryWorkerHost.exe.config','document-host/Pcmrp.DocumentWorkerHost.exe.config')
        $old=@{schema='companion-payload-1';stage='inputs-only';python='3.13.16';postgresql='17.11';runtimeLockSha256=('A'*64);buildLockSha256=('B'*64);files=@()}
        foreach($name in @($names | Sort-Object -Unique)){
            foreach($directory in @($root,(Join-Path $content 'payload'))){
                $path=Join-Path $directory $name;New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($path)) -Force | Out-Null
                [IO.File]::WriteAllText($path,('old inert '+$name))
            }
            $path=Join-Path $root $name
            $old.files+=@{path=$name;bytes=(Get-Item -LiteralPath $path).Length;sha256=(Get-FileHash -LiteralPath $path).Hash}
        }
        Write-PilotNewJson (Join-Path $root 'payload-manifest.json') $old
        $old=$old | ConvertTo-Json -Depth 8 | ConvertFrom-Json
        $oldSha=(Get-FileHash -LiteralPath (Join-Path $root 'payload-manifest.json')).Hash
        $next=($old | ConvertTo-Json -Depth 8 | ConvertFrom-Json)
        foreach($name in $changed){
            $path=Join-Path $content ('payload/'+$name);[IO.File]::WriteAllText($path,('new inert '+$name))
            $row=$next.files | Where-Object path -CEQ $name;$row.bytes=(Get-Item -LiteralPath $path).Length;$row.sha256=(Get-FileHash -LiteralPath $path).Hash
        }
        Write-PilotNewJson (Join-Path $content 'payload-manifest.json') $next
        $newSha=(Get-FileHash -LiteralPath (Join-Path $content 'payload-manifest.json')).Hash
        $instance=[guid]::NewGuid().ToString('D');$address='192.0.2.98'
        Write-PilotNewJson (Join-Path $root 'ownership.json') @{instanceId=$instance;packageIdentity=$oldSha;address=$address;token='original ownership'}
        Write-PilotNewJson (Join-Path $root 'admin/gateway/ownership.json') @{phase='disabled';packageIdentity=$oldSha;client='original client'}
        $preserved=@{}
        foreach($name in @(Get-CompanionDocumentReleasePreservedNames)){
            $path=Join-Path $root $name;New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($path)) -Force | Out-Null
            if($name -ceq 'backend/document-worker.json'){Write-PilotNewJson $path @{schema='companion-document-worker-1';instance_id=$instance}}else{[IO.File]::WriteAllText($path,('opaque original '+$name))};$preserved[$name]=(Get-FileHash -LiteralPath $path).Hash
        }
        [IO.File]::WriteAllText((Join-Path $root 'database/data/operational'),'original database bytes')
        [IO.File]::WriteAllText((Join-Path $root 'runtime/documents/completed-receipt'),'retained Report receipt')
        $script:reportRoot=$root;$script:reportFailCopy='';$script:reportFailReplace=0;$script:reportReplacements=0
        $script:reportRefreshEnabled=$false;$script:reportRefreshRunning=0;$script:reportCyclePending=$false;$script:reportReaderActive=$false
        Mock Read-CompanionWorkerUpdateHost { & $script:reportReleaseHost $Address $ManifestSha256 }
        Mock Get-CompanionInstallationRoot { $script:reportRoot }
        Mock Read-CompanionInstalledIdentity {
            $state=Read-PilotJson (Join-Path $script:reportRoot 'ownership.json')
            if($state.packageIdentity -cne $ManifestSha256){throw 'Unexpected installed package pin'}
            return @{root=$script:reportRoot;state=$state;ids=@{app=$state.instanceId};plan=@{}}
        }
        Mock Read-PilotBackendEnrollment { 'fixture certificate' }
        Mock Read-CompanionInstalledOwner {
            $state=Read-PilotJson (Join-Path $script:reportRoot 'ownership.json')
            if($state.packageIdentity -cne $ManifestSha256){throw 'Unexpected installed package pin'}
            $manifest=Read-CompanionPayload $script:reportRoot (Join-Path $script:reportRoot 'payload-manifest.json') $ManifestSha256
            return @{root=$script:reportRoot;state=$state;ids=@{app=$state.instanceId};manifest=$manifest;plan=@{}}
        }
        Mock Read-CompanionGatewayEnrollment { Read-PilotJson (Join-Path $script:reportRoot 'admin/gateway/ownership.json') }
        Mock Read-CompanionGatewayStatus { @{disabledVerified=$true} }
        Mock ConvertTo-CompanionGatewayEnrollment { Read-PilotJson (Join-Path $script:reportRoot 'admin/gateway/ownership.json') }
        Mock Read-CompanionSourceSchedule { @{task=@{Enabled=$script:reportRefreshEnabled}} }
        Mock Get-CompanionSourceScheduleRunningCount { $script:reportRefreshRunning }
        Mock Read-CompanionSourceCycleState { if($script:reportCyclePending){throw 'Pending source work'};@{state=@{}} }
        Mock Read-CompanionSourceReader { @{fixture='disabled reader'} }
        Mock Assert-CompanionReaderDisabled { if($script:reportReaderActive){throw 'Reader remains active'} }
        Mock Assert-PilotStagePermissions {}
        Mock Assert-PilotDescriptor {}
        Mock Get-Acl { New-PilotDescriptor (Get-Item -LiteralPath $LiteralPath).PSIsContainer }
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path | Out-Null }
        Mock Set-PilotTreeAccess {}
        Mock Protect-CompanionRecoveredBookDependencies {}
        Mock Copy-PilotUpdateFile {
            if($script:reportFailCopy -and $Target -like ($script:reportRoot+'*') -and $Target.EndsWith($script:reportFailCopy)){throw 'Synthetic installed copy interruption'}
            if($script:reportFailCopy -ceq 'backup' -and $Target -like '*\after\*'){throw 'Synthetic retained-byte interruption'}
            & $script:reportReleaseCopy $Source $Target $Sha256
        }
        Mock Replace-PilotUpdateFile {
            $script:reportReplacements++
            if($script:reportReplacements -eq $script:reportFailReplace){throw 'Synthetic replacement acknowledgement interruption'}
            & $script:reportReleaseReplace $Source $Target $Before $After
        }
        Mock Invoke-CompanionSetup { throw 'Package copying invoked schema setup' }
        Mock Start-Service { throw 'Package copying started a service' }
        Mock Set-Service { throw 'Package copying changed a service' }
        $protectedStage=Join-Path $base 'protected-stage'
        $null=New-CompanionPayloadStage $content $newSha $protectedStage
        $content=$protectedStage
    }
    It 'preserves exact Book dependencies and document history: <operation>' -TestCases @(
        @{operation='install';interruption=0},@{operation='restore-before-code';interruption=1},
        @{operation='restore-after-owner';interruption=12},@{operation='restore-before-start';interruption=-1}
    ) {
        param($operation,$interruption)
        $bookSource=Join-Path $base 'book-source'
        New-Item -ItemType Directory -Path $bookSource | Out-Null
        Copy-Item -LiteralPath (Join-Path $content 'payload') -Destination $bookSource -Recurse
        foreach($name in @(Get-CompanionBookWorkerDependencies)){
            $target=Join-Path $bookSource ('payload/'+$name)
            New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($target)) -Force | Out-Null
            [IO.File]::WriteAllText($target,('synthetic Book dependency '+$name))
            $next.files+=([pscustomobject]@{path=$name;bytes=(Get-Item -LiteralPath $target).Length;sha256=(Get-FileHash -LiteralPath $target).Hash})
        }
        [IO.File]::WriteAllText((Join-Path $bookSource 'payload-manifest.json'),($next | ConvertTo-Json -Depth 8))
        $bookSha=(Get-FileHash -LiteralPath (Join-Path $bookSource 'payload-manifest.json')).Hash
        $bookStage=Join-Path $base 'book-stage'
        $null=New-CompanionPayloadStage $bookSource $bookSha $bookStage
        if($interruption -gt 0){
            $script:reportFailReplace=$interruption
            {Install-CompanionDocumentRelease $bookStage $journal $address $oldSha $bookSha} | Should Throw 'Synthetic replacement acknowledgement interruption'
            $script:reportFailReplace=0
            $result=Restore-CompanionDocumentRelease $journal $address $oldSha $bookSha
            $result.manifestSha256 | Should Be $oldSha
            (Test-Path -LiteralPath (Join-Path $root 'document-worker/_internal/lxml')) | Should Be $false
            (Test-Path -LiteralPath (Join-Path $journal 'book-recovered/etree.cp313-win_amd64.pyd')) | Should Be $true
            (Test-Path -LiteralPath (Join-Path $journal 'restored.json')) | Should Be $true
        }else{
            $result=Install-CompanionDocumentRelease $bookStage $journal $address $oldSha $bookSha
            $result.manifestSha256 | Should Be $bookSha
            if($interruption -lt 0){
                $installed=Read-CompanionInstalledOwner $address $bookSha
                $result=Restore-CompanionDocumentRelease $journal $address $oldSha $bookSha -BeforeStart
                $result.manifestSha256 | Should Be $oldSha
                (Test-Path -LiteralPath (Join-Path $root 'document-worker/_internal/lxml')) | Should Be $false
                (Test-Path -LiteralPath (Join-Path $journal 'restored.json')) | Should Be $true
                {Read-CompanionScheduleUpdateChain $installed $oldSha @($journal)} | Should Throw 'restored package'
            }
        }
        $result.operationSucceeded | Should Be $true
        foreach($item in @((Get-CompanionDocumentReleaseDelta $old $next).additions)){
            if(-not $interruption){(Get-FileHash -LiteralPath (Join-Path $root $item.path)).Hash | Should Be $item.sha256}
            (Get-FileHash -LiteralPath (Join-Path $journal ('additions/'+$item.path))).Hash | Should Be $item.sha256
        }
        [IO.File]::ReadAllText((Join-Path $root 'runtime/documents/completed-receipt')) | Should Be 'retained Report receipt'
        Assert-MockCalled Set-PilotTreeAccess -Scope It -Exactly 1 -ParameterFilter {$Relative -ceq 'document-worker/_internal/lxml'}
        Assert-MockCalled Start-Service -Scope It -Exactly 0
    }
    It 'retains every prior and new byte, updates only selected code/pins and leaves runtime activation separate' {
        $result=Install-CompanionDocumentRelease $content $journal $address $oldSha $newSha
        $result.operationSucceeded | Should Be $true
        $current=Read-CompanionInstalledOwner $address $newSha
        $chain=Read-CompanionScheduleUpdateChain $current $oldSha @($journal)
        $chain.previousOwner.state.packageIdentity | Should Be $oldSha
        [object]::ReferenceEquals($chain.previousOwner.plan,$current.plan) | Should Be $true
        @($chain.journals).Count | Should Be 1
        (Read-PilotJson (Join-Path $root 'ownership.json')).packageIdentity | Should Be $newSha
        (Read-PilotJson (Join-Path $root 'admin/gateway/ownership.json')).packageIdentity | Should Be $newSha
        $record=Read-PilotJson (Join-Path $journal 'prepared.json')
        $delta=Get-CompanionDocumentReleaseDelta $old $next
        foreach($row in @(Get-CompanionReportReleaseRows $delta $record)){
            (Get-FileHash -LiteralPath (Join-Path $root $row.path)).Hash | Should Be $row.after
            (Get-FileHash -LiteralPath (Join-Path $journal $row.oldRelative)).Hash | Should Be $row.before
            (Get-FileHash -LiteralPath (Join-Path $journal $row.newRelative)).Hash | Should Be $row.after
        }
        foreach($name in $preserved.Keys){(Get-FileHash -LiteralPath (Join-Path $root $name)).Hash | Should Be $preserved[$name]}
        [IO.File]::ReadAllText((Join-Path $root 'database/data/operational')) | Should Be 'original database bytes'
        (Test-Path -LiteralPath (Join-Path $root 'backend/document-worker.json')) | Should Be $true
        [IO.File]::ReadAllText((Join-Path $root 'runtime/documents/completed-receipt')) | Should Be 'retained Report receipt'
        Assert-MockCalled Set-PilotTreeAccess -Scope It -Exactly 0
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 0
        Assert-MockCalled Start-Service -Scope It -Exactly 0
        Assert-MockCalled Set-Service -Scope It -Exactly 0
    }
    It 'retains and rebinds the exact <kind> replacement without data or schema changes' -TestCases @(
        @{kind='gateway';count=1},@{kind='combined';count=10}
    ) {
        param($kind,$count)
        $variant=New-DocumentGatewayVariant $kind $base $root $next $changed
        $result=Install-CompanionDocumentRelease $variant.content $journal $address $oldSha $variant.sha256
        $result.operationSucceeded | Should Be $true
        $current=Read-CompanionInstalledOwner $address $variant.sha256
        $chain=Read-CompanionScheduleUpdateChain $current $oldSha @($journal)
        $chain.previousOwner.state.packageIdentity | Should Be $oldSha
        @($chain.journals).Count | Should Be 1
        $delta=Get-CompanionDocumentReleaseDelta $old $variant.manifest
        $delta.changes.Count | Should Be $count
        $record=Read-PilotJson (Join-Path $journal 'prepared.json')
        foreach($row in @(Get-CompanionReportReleaseRows $delta $record)){
            (Get-FileHash -LiteralPath (Join-Path $root $row.path)).Hash | Should Be $row.after
            (Get-FileHash -LiteralPath (Join-Path $journal $row.oldRelative)).Hash | Should Be $row.before
            (Get-FileHash -LiteralPath (Join-Path $journal $row.newRelative)).Hash | Should Be $row.after
        }
        foreach($row in $old.files | Where-Object {$_.path -cnotin @($delta.changes.path)}){
            (Get-FileHash -LiteralPath (Join-Path $root $row.path)).Hash | Should Be $row.sha256
        }
        foreach($name in $preserved.Keys){(Get-FileHash -LiteralPath (Join-Path $root $name)).Hash | Should Be $preserved[$name]}
        [IO.File]::ReadAllText((Join-Path $root 'database/data/operational')) | Should Be 'original database bytes'
        [IO.File]::ReadAllText((Join-Path $root 'runtime/documents/completed-receipt')) | Should Be 'retained Report receipt'
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 0
        Assert-MockCalled Start-Service -Scope It -Exactly 0
        Assert-MockCalled Set-Service -Scope It -Exactly 0
    }
    It 'retains a gateway-only interruption without replay or restoration: <position>' -TestCases @(
        @{position='backup';replacement=0},@{position='code';replacement=1},@{position='manifest';replacement=2},
        @{position='owner';replacement=3},@{position='gateway';replacement=4}
    ) {
        param($position,$replacement)
        $variant=New-DocumentGatewayVariant 'gateway' $base $root $next $changed
        if($position -ceq 'backup'){$script:reportFailCopy='backup'}else{$script:reportFailReplace=$replacement}
        {Install-CompanionDocumentRelease $variant.content $journal $address $oldSha $variant.sha256} | Should Throw
        (Test-Path -LiteralPath (Join-Path $journal 'complete.json')) | Should Be $false
        if($position -ceq 'backup'){
            (Test-Path -LiteralPath (Join-Path $journal 'prepared.json')) | Should Be $false
        }else{
            (Test-Path -LiteralPath (Join-Path $journal 'prepared.json')) | Should Be $true
            (Get-FileHash -LiteralPath (Join-Path $journal 'before/site/bin/Pcmrp.BridgeProof.dll')).Hash | Should Be ($old.files | Where-Object path -CEQ 'site/bin/Pcmrp.BridgeProof.dll').sha256
            (Get-FileHash -LiteralPath (Join-Path $journal 'after/site/bin/Pcmrp.BridgeProof.dll')).Hash | Should Be ($variant.manifest.files | Where-Object path -CEQ 'site/bin/Pcmrp.BridgeProof.dll').sha256
        }
        foreach($name in $changed){(Get-FileHash -LiteralPath (Join-Path $root $name)).Hash | Should Be ($old.files | Where-Object path -CEQ $name).sha256}
        foreach($name in $preserved.Keys){(Get-FileHash -LiteralPath (Join-Path $root $name)).Hash | Should Be $preserved[$name]}
        $attempted=$script:reportReplacements
        {Install-CompanionDocumentRelease $variant.content $journal $address $oldSha $variant.sha256} | Should Throw
        $script:reportReplacements | Should Be $attempted
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 0
        Assert-MockCalled Start-Service -Scope It -Exactly 0
        Assert-MockCalled Set-Service -Scope It -Exactly 0
    }
    It 'refuses changed or incomplete Report update lineage: <fault>' -TestCases @(
        @{fault='completion'},@{fault='before'},@{fault='after'},@{fault='activation'},@{fault='preserved'},@{fault='owner'},@{fault='schema'}
    ) {
        param($fault)
        $null=Install-CompanionDocumentRelease $content $journal $address $oldSha $newSha
        switch -CaseSensitive ($fault){
            'completion' {Remove-Item -LiteralPath (Join-Path $journal 'complete.json')}
            'before' {[IO.File]::WriteAllText((Join-Path $journal 'before/worker/InventoryServiceWorker.exe'),'changed retained original')}
            'after' {[IO.File]::WriteAllText((Join-Path $journal 'after/worker/InventoryServiceWorker.exe'),'changed retained candidate')}
            'activation' {[IO.File]::WriteAllText((Join-Path $root 'backend/document-worker.json'),'changed retained activation')}
            'preserved' {[IO.File]::WriteAllText((Join-Path $root 'backend/library.json'),'changed preserved enrollment')}
            'owner' {$value=Read-PilotJson (Join-Path $root 'ownership.json');$value.token='changed owner';[IO.File]::WriteAllText((Join-Path $root 'ownership.json'),($value | ConvertTo-Json))}
            'schema' {$value=Read-PilotJson (Join-Path $journal 'prepared.json');$value.schema='unreviewed-transition';[IO.File]::WriteAllText((Join-Path $journal 'prepared.json'),($value | ConvertTo-Json))}
        }
        $current=Read-CompanionInstalledOwner $address $newSha
        { Read-CompanionScheduleUpdateChain $current $oldSha @($journal) } | Should Throw
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 0
        Assert-MockCalled Start-Service -Scope It -Exactly 0
    }
    It 'refuses enabled refresh, competing acquisition or unbound content before intent: <fault>' -TestCases @(
        @{fault='enabled'},@{fault='running'},@{fault='pending'},@{fault='reader'},@{fault='extra'},@{fault='missing-activation'},
        @{fault='stage-claim'},@{fault='stage-completion'}
    ) {
        param($fault)
        switch -CaseSensitive ($fault){
            'enabled' {$script:reportRefreshEnabled=$true}
            'running' {$script:reportRefreshRunning=1}
            'pending' {$script:reportCyclePending=$true}
            'reader' {$script:reportReaderActive=$true}
            'extra' {[IO.File]::WriteAllText((Join-Path $content 'unlisted'),'unlisted stage bytes')}
            'missing-activation' {Remove-Item -LiteralPath (Join-Path $root 'backend/document-worker.json')}
            'stage-claim' {$value=Read-PilotJson (Join-Path $content 'stage.launch.json');$value.path+='-unrelated';[IO.File]::WriteAllText((Join-Path $content 'stage.launch.json'),($value | ConvertTo-Json))}
            'stage-completion' {$value=Read-PilotJson (Join-Path $content 'complete.json');$value.files=1;[IO.File]::WriteAllText((Join-Path $content 'complete.json'),($value | ConvertTo-Json))}
        }
        { Install-CompanionDocumentRelease $content $journal $address $oldSha $newSha } | Should Throw
        (Test-Path -LiteralPath $journal) | Should Be $false
        $script:reportReplacements | Should Be 0
    }
    It 'retains an interrupted transition without retry or automatic restoration: <fault>' -TestCases @(
        @{fault='backup'},@{fault='first-code'},@{fault='later-code'},@{fault='manifest'},@{fault='owner'},@{fault='gateway'}
    ) {
        param($fault)
        switch -CaseSensitive ($fault){
            'backup' {$script:reportFailCopy='backup'}
            'first-code' {$script:reportFailReplace=1}
            'later-code' {$script:reportFailReplace=6}
            'manifest' {$script:reportFailReplace=10}
            'owner' {$script:reportFailReplace=11}
            'gateway' {$script:reportFailReplace=12}
        }
        { Install-CompanionDocumentRelease $content $journal $address $oldSha $newSha } | Should Throw
        (Test-Path -LiteralPath (Join-Path $journal 'complete.json')) | Should Be $false
        if($fault -ceq 'backup'){
            (Test-Path -LiteralPath (Join-Path $journal 'prepared.json')) | Should Be $false
            (Test-Path -LiteralPath (Join-Path $root 'document-host')) | Should Be $true
        }else{
            (Test-Path -LiteralPath (Join-Path $journal 'prepared.json')) | Should Be $true
            foreach($name in $changed){
                (Get-FileHash -LiteralPath (Join-Path $journal ('before/'+$name))).Hash | Should Be ($old.files | Where-Object path -CEQ $name).sha256
                (Get-FileHash -LiteralPath (Join-Path $journal ('after/'+$name))).Hash | Should Be ($next.files | Where-Object path -CEQ $name).sha256
            }
        }
        foreach($name in $preserved.Keys){(Get-FileHash -LiteralPath (Join-Path $root $name)).Hash | Should Be $preserved[$name]}
        { Install-CompanionDocumentRelease $content $journal $address $oldSha $newSha } | Should Throw
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 0
        Assert-MockCalled Start-Service -Scope It -Exactly 0
    }
}
