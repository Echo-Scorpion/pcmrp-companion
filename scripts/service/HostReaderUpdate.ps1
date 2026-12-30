# Imported after acquisition/gateway owners and shared PayloadUpdate helpers.
# Caller holds the gateway operation lock and admits the complete installation.
# Only the reader executable and its two enrollment pins may change. No task
# registration, credentials, source configuration or capture data is modified.
function Invoke-CompanionReaderUpdateCommand([string]$Mode, [string]$Address, [string]$ManifestSha256,
    [string]$Candidate, [string]$Sha256, [string]$Request) {
    $ErrorActionPreference='Stop'
    if ($Mode -notin @('Apply','Restore')) { throw 'Unknown reader update operation.' }
    Assert-PilotUuid $Request 'N'
    if ($Sha256 -cnotmatch '\A[A-F0-9]{64}\z') { throw 'Invalid reader replacement pin.' }
    $identity=Read-CompanionInstalledIdentity $Address $ManifestSha256
    $path=Join-Path $identity.root 'admin/gateway/operation.lock'
    Assert-PilotSingleFile $path
    Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
    $lock=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    try {
        $owner=Read-CompanionInstalledOwner $Address $ManifestSha256
        if ($owner.root -cne $identity.root) { throw 'Companion installation changed during admission.' }
        if ($Mode -eq 'Restore') { return @{restoredVerified=(Restore-CompanionReaderUpdate $owner $Request $Sha256)} }
        return Update-CompanionSourceReader $owner $Candidate $Sha256 $Request
    } finally { $lock.Dispose() }
}

function Assert-CompanionReaderUpdateHostStopped([hashtable]$Owner) {
    $gateway=Read-CompanionGatewayEnrollment $Owner
    if ($gateway.phase -cne 'disabled' -or -not (Read-CompanionGatewayStatus $Owner $gateway).disabledVerified) {
        throw 'Reader update requires verified Companion shutdown.'
    }
    $null=Read-CompanionSourceCycleState $Owner
}

function Assert-CompanionReaderUpdateStopped([hashtable]$Owner) {
    Assert-CompanionReaderUpdateHostStopped $Owner
    $reader=Read-CompanionSourceReader $Owner
    Assert-CompanionReaderDisabled $reader
    return $reader
}

function Get-CompanionReaderUpdateTargets([hashtable]$Owner) {
    $readerRoot=Join-Path ([IO.Path]::GetDirectoryName($Owner.root)) 'PCMRPSourceReader'
    return @(
        @{name='reader';path=(Join-Path $readerRoot 'Reader.exe')},
        @{name='enrollment';path=(Join-Path $readerRoot 'enrollment.json')},
        @{name='binding';path=(Join-Path $Owner.root 'admin/source-reader.json')}
    )
}

function Read-CompanionReaderUpdateConfiguration([hashtable]$Owner, $Record) {
    $readerRoot=Join-Path ([IO.Path]::GetDirectoryName($Owner.root)) 'PCMRPSourceReader'
    $configPath=Join-Path $readerRoot 'reader.json'
    Assert-PilotUpdateFile $configPath $Record.configurationSha256.ToUpperInvariant()
    $configuration=Read-PilotJson $configPath
    if ($configuration.instanceId -cne $Owner.ids.source) { throw 'Reader source identity differs.' }
    Assert-PilotDescriptor (Get-Acl -LiteralPath $readerRoot) $true @{$configuration.sid='ReadAndExecute'}
    return @{captures=(Join-Path $readerRoot 'captures');configuration=$configuration}
}

function Restore-CompanionReaderUpdateFiles([hashtable]$Owner, [string]$Journal, $Record, $Task) {
    # Caller holds both locks. Validate the complete set before any replacement.
    Assert-CompanionReaderUpdateHostStopped $Owner
    Assert-CompanionReaderTaskUnchanged $Task $Record.taskXml $Record.taskDescriptor
    $null=Read-CompanionReaderUpdateConfiguration $Owner $Record
    $targets=@(Get-CompanionReaderUpdateTargets $Owner)
    if ($Record.files -isnot [array] -or $Record.files.Count -ne $targets.Count) { throw 'Reader update file inventory differs.' }
    for ($i=0;$i -lt $targets.Count;$i++) {
        $row=$Record.files[$i];$target=$targets[$i]
        if ($row.name -cne $target.name -or $row.path -cne $target.path) { throw 'Reader update target differs.' }
        Assert-PilotUpdateFile (Join-Path $Journal ($row.name+'.old')) $row.before
        Assert-PilotUpdateFile (Join-Path $Journal ($row.name+'.new')) $row.after
        Assert-PilotSingleFile $target.path
        if ((Get-FileHash -LiteralPath $target.path).Hash -cnotin @($row.before,$row.after)) {
            throw 'Unexpected reader update bytes; restoration refused.'
        }
    }
    foreach ($row in $Record.files) {
        Assert-CompanionReaderTaskUnchanged $Task $Record.taskXml $Record.taskDescriptor
        if ((Get-FileHash -LiteralPath $row.path).Hash -ceq $row.before) { continue }
        $replacement=Join-Path $Journal ([guid]::NewGuid().ToString('N')+'.restore')
        Copy-PilotUpdateFile (Join-Path $Journal ($row.name+'.old')) $replacement $row.before
        Replace-PilotUpdateFile $replacement $row.path $row.after $row.before
    }
    $reader=Assert-CompanionReaderUpdateStopped $Owner
    if ($reader.configurationSha256 -cne $Record.configurationSha256) { throw 'Reader source configuration changed.' }
    Assert-CompanionReaderTaskUnchanged $Task $Record.taskXml $Record.taskDescriptor
    Write-PilotNewJson (Join-Path $Journal ([guid]::NewGuid().ToString('N')+'.restored.json')) @{
        schema='companion-reader-restored-1';instanceId=$Owner.ids.app;requestId=$Record.requestId;
        observedAtUtc=[DateTime]::UtcNow.ToString('o')
    }
    return $true
}

function Restore-CompanionReaderUpdate([hashtable]$Owner, [string]$Request, [string]$Sha256) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Request 'N'
    $journal=Join-Path $Owner.root ('admin/source-reader-updates/'+$Request)
    Assert-PilotTreeAccess $journal '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    if (Test-Path -LiteralPath (Join-Path $journal 'complete.json')) { throw 'Completed reader update cannot use interrupted repair.' }
    $path=Join-Path $journal 'prepared.json'
    Assert-PilotSingleFile $path
    $null=Read-PilotText $path 65536
    $record=Read-PilotJson $path
    if ($record.schema -cne 'companion-reader-update-1' -or $record.instanceId -cne $Owner.ids.app -or
        $record.sourceInstanceId -cne $Owner.ids.source -or $record.requestId -cne $Request -or
        $Sha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $record.files[0].after -cne $Sha256) { throw 'Reader update journal differs.' }
    Assert-CompanionReaderUpdateHostStopped $Owner
    $reader=Read-CompanionReaderUpdateConfiguration $Owner $record
    $task=Get-CompanionReaderTask $Owner.ids.source
    Assert-CompanionReaderTaskUnchanged $task $record.taskXml $record.taskDescriptor
    $lock=Open-CompanionReaderLock $reader
    try { return Restore-CompanionReaderUpdateFiles $Owner $journal $record $task } finally { $lock.Dispose() }
}

function Assert-CompanionReaderTaskUnchanged($Task, [string]$Xml, [string]$Descriptor) {
    if ($Task.Enabled -or $Task.GetInstances(0).Count -ne 0 -or
        $Task.Definition.XmlText -cne $Xml -or $Task.GetSecurityDescriptor(7) -cne $Descriptor) {
        throw 'Reader task changed during replacement; no credential or task repair attempted.'
    }
}

function Update-CompanionSourceReader([hashtable]$Owner, [string]$Candidate, [string]$Sha256, [string]$Request) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Request 'N'
    Assert-PilotUpdateFile $Candidate $Sha256
    Assert-PilotDescriptor (Get-Acl -LiteralPath $Candidate) $false @{} $true $true
    $length=(Get-Item -LiteralPath $Candidate).Length
    if ($length -le 0 -or $length -gt 16777216) { throw 'Reader replacement size is outside its bound.' }
    $reader=Assert-CompanionReaderUpdateStopped $Owner
    $targets=@(Get-CompanionReaderUpdateTargets $Owner)
    foreach ($row in $targets) { $row.before=(Get-FileHash -LiteralPath $row.path).Hash }
    if ($targets[0].before -ceq $Sha256) { throw 'Reader replacement must change its reviewed bytes.' }
    $parent=Join-Path $Owner.root 'admin/source-reader-updates'
    if (-not (Test-Path -LiteralPath $parent)) { New-PilotDirectory $parent (New-PilotDescriptor $true) }
    Assert-PilotDescriptor (Get-Acl -LiteralPath $parent) $true
    $journal=Join-Path $parent $Request
    if (Test-Path -LiteralPath $journal) { throw 'Reader update has retained evidence; do not repeat it.' }
    $task=Get-CompanionReaderTask $Owner.ids.source
    $taskXml=$task.Definition.XmlText; $taskDescriptor=$task.GetSecurityDescriptor(7)
    Assert-CompanionReaderTaskUnchanged $task $taskXml $taskDescriptor
    $lock=Open-CompanionReaderLock $reader
    try {
        New-PilotDirectory $journal (New-PilotDescriptor $true)
        foreach ($row in $targets) { Copy-PilotUpdateFile $row.path (Join-Path $journal ($row.name+'.old')) $row.before }
        Copy-PilotUpdateFile $Candidate (Join-Path $journal 'reader.new') $Sha256
        $installed=Read-PilotJson (Join-Path $journal 'enrollment.old')
        $installed.files.'Reader.exe'=$Sha256
        Write-PilotNewJson (Join-Path $journal 'enrollment.new') $installed
        $binding=Read-PilotRuntimeJson (Join-Path $journal 'binding.old')
        $binding.enrollmentSha256=(Get-FileHash -LiteralPath (Join-Path $journal 'enrollment.new')).Hash.ToLowerInvariant()
        Write-PilotNewJson (Join-Path $journal 'binding.new') $binding
        foreach ($row in $targets) { $row.after=(Get-FileHash -LiteralPath (Join-Path $journal ($row.name+'.new'))).Hash }
        $record=@{
            schema='companion-reader-update-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
            requestId=$Request;files=$targets;configurationSha256=$reader.configurationSha256;
            taskXml=$taskXml;taskDescriptor=$taskDescriptor
        }
        Write-PilotNewJson (Join-Path $journal 'prepared.json') $record
        Assert-PilotTreeAccess $journal '' ([ordered]@{''=@{grants=@{};inherit=$true}})
        try {
            foreach ($row in $targets) {
                Assert-CompanionReaderTaskUnchanged $task $taskXml $taskDescriptor
                $replacement=Join-Path $journal ([guid]::NewGuid().ToString('N')+'.replace')
                Copy-PilotUpdateFile (Join-Path $journal ($row.name+'.new')) $replacement $row.after
                Replace-PilotUpdateFile $replacement $row.path $row.before $row.after
            }
            $after=Assert-CompanionReaderUpdateStopped $Owner
            if ($after.configurationSha256 -cne $reader.configurationSha256) { throw 'Reader source configuration changed.' }
            Assert-CompanionReaderTaskUnchanged $task $taskXml $taskDescriptor
        } catch {
            $failure=$_.Exception.Message; $restored=$false; $restoreError=$null
            try {
                $restored=Restore-CompanionReaderUpdateFiles $Owner $journal $record $task
            } catch { $restoreError=$_.Exception.Message }
            $result=@{operationSucceeded=$false;restoredVerified=$restored;error=$failure;restoreError=$restoreError}
            Write-PilotNewJson (Join-Path $journal 'failed.json') $result
            return $result
        }
        $result=@{schema='companion-reader-updated-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;
            requestId=$Request;readerSha256=$Sha256;configurationSha256=$reader.configurationSha256;
            operationSucceeded=$true;readerDisabled=$true;taskUnchanged=$true;
            preparedSha256=(Get-FileHash -LiteralPath (Join-Path $journal 'prepared.json')).Hash;
            observedAtUtc=[DateTime]::UtcNow.ToString('o')}
        $completion=Join-Path $journal ([guid]::NewGuid().ToString('N')+'.pending.json')
        Write-PilotNewJson $completion $result
        [IO.File]::Move($completion,(Join-Path $journal 'complete.json'))
        return $result
    } finally { $lock.Dispose() }
}
