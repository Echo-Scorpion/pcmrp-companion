# Maintained reader/task boundary. Import shared helpers, Companion runtime and
# source retention. The caller admits the installed service and holds its gateway
# operation lock. Reader credentials remain in the existing Windows task.
function Invoke-CompanionReaderControl([string]$Setup, [string]$Mode) {
    if ($Mode -cnotin @('Status','Disable')) { throw 'Unknown reader inspection/control mode.' }
    return ((& $Setup -Mode $Mode | Out-String) | ConvertFrom-Json)
}

function Read-CompanionSourceReader([hashtable]$Owner) {
    $ErrorActionPreference='Stop'
    Assert-CompanionIdentities $Owner.root 'app' $Owner.ids
    $enrollment=Join-Path $Owner.root 'admin/source-reader.json'
    Assert-PilotSingleFile $enrollment
    $record=Read-PilotRuntimeJson $enrollment
    Assert-CompanionFields $record @('schema','instanceId','sourceInstanceId','configurationSha256','enrollmentSha256','setupSha256')
    if ($record.schema -cne 'companion-source-reader-1' -or $record.instanceId -cne $Owner.ids.app -or
        $record.sourceInstanceId -cne $Owner.ids.source) { throw 'Source reader binding differs from Companion.' }
    $root=Join-Path ([IO.Path]::GetDirectoryName($Owner.root)) 'PCMRPSourceReader'
    foreach ($pair in @(@('reader.json','configurationSha256'),@('enrollment.json','enrollmentSha256'),@('Set-UpSourceReader.ps1','setupSha256'))) {
        $digest=$record.($pair[1]); $path=Join-Path $root $pair[0]
        if ($digest -isnot [string] -or $digest -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Invalid source reader binding pin.' }
        Assert-PilotSingleFile $path
        if ((Get-FileHash -LiteralPath $path).Hash -cne $digest.ToUpperInvariant()) { throw 'Bound source reader control changed.' }
    }
    $configuration=Read-PilotJson (Join-Path $root 'reader.json')
    if ($configuration.sid -isnot [string] -or [Security.Principal.SecurityIdentifier]::new($configuration.sid).Value -cne $configuration.sid) {
        throw 'Invalid bound reader Windows identity.'
    }
    # Setup imports two helpers before its internal admission runs. Verify the
    # entire executable/import closure with our already-trusted helpers FIRST.
    Assert-PilotDescriptor (Get-Acl -LiteralPath $root) $true @{$configuration.sid='ReadAndExecute'}
    Assert-PilotDescriptor (Get-Acl -LiteralPath (Join-Path $root 'enrollment.json')) $false @{} $true $true
    $installed=Read-PilotJson (Join-Path $root 'enrollment.json')
    $controls=@('Reader.exe','reader.json','Set-UpSourceReader.ps1','HostPackage.ps1','HostSecurity.ps1')
    Assert-CompanionFields $installed.files $controls
    if ($installed.schema -cne 'pcmrp-source-installation-1' -or $installed.instanceId -cne $Owner.ids.source) { throw 'Bound reader installation differs.' }
    foreach ($name in $controls) {
        $path=Join-Path $root $name; $digest=$installed.files.$name
        if ($digest -isnot [string] -or $digest -cnotmatch '\A[A-F0-9]{64}\z') { throw 'Invalid installed reader control pin.' }
        Assert-PilotSingleFile $path
        Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{$configuration.sid='ReadAndExecute'} $true $true
        if ((Get-FileHash -LiteralPath $path).Hash -cne $digest) { throw 'Bound source reader control changed.' }
    }
    Assert-PilotPath (Join-Path $root 'captures')
    Assert-PilotDescriptor (Get-Acl -LiteralPath (Join-Path $root 'captures')) $true @{$configuration.sid='Modify'}
    $setup=Join-Path $root 'Set-UpSourceReader.ps1'
    # The pinned existing owner verifies all installed reader bytes, exact file
    # permissions and task identity/action/credential mode/limits/permissions.
    $status=Invoke-CompanionReaderControl $setup 'Status'
    if (-not $status.taskRegistered -or $status.instanceId -cne $Owner.ids.source -or
        $configuration.instanceId -cne $Owner.ids.source) { throw 'Bound source reader is not enrolled.' }
    return @{root=$root;captures=(Join-Path $root 'captures');setup=$setup;configuration=$configuration;
        configurationSha256=$record.configurationSha256;status=$status}
}

function Assert-CompanionReaderDisabled($Reader) {
    if ($Reader.status.enabled -or $Reader.status.running -ne 0) { throw 'Source reader must be disabled with no instances.' }
}

function Open-CompanionReaderLock($Reader) {
    $path=Join-Path $Reader.captures 'reader.lock'
    Assert-PilotSingleFile $path
    Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{$Reader.configuration.sid='Modify'} $true $true $true
    return [IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
}

function Get-CompanionReaderTask([string]$SourceInstance) {
    Assert-PilotUuid $SourceInstance 'D'
    $scheduler=New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    return $scheduler.GetFolder('\').GetTask('PCMRP-Source-Reader-'+$SourceInstance)
}

function Read-CompanionWorkingMembership([string]$Directory) {
    Assert-PilotPath $Directory
    $items=@(Get-ChildItem -LiteralPath $Directory -Force)
    if ($items.Count -gt 256) { throw 'Reader working membership exceeds its bound.' }
    foreach ($item in $items) {
        Assert-PilotPath $item.FullName
        if ($item.PSIsContainer) { Assert-PilotUuid $item.Name 'N' }
        elseif ($item.Name -ceq 'reader.lock' -or $item.Name -cmatch '\Afailure-[a-f0-9]{32}\.json\z') { Assert-PilotSingleFile $item.FullName }
        else { throw 'Unexpected reader working entry; inspect retained evidence.' }
    }
    return @($items.Name)
}

function Read-CompanionAcquisitionAttempt([hashtable]$Owner, [string]$Request, $Reader) {
    Assert-PilotUuid $Request 'N'
    Assert-CompanionReaderDisabled $Reader
    $journal=Join-Path $Owner.root ('admin/source-acquisitions/'+$Request)
    Assert-PilotTreeAccess $journal '' ([ordered]@{''=@{grants=@{};inherit=$true}})
    $intentPath=Join-Path $journal 'intent.json'
    Assert-PilotSingleFile $intentPath
    $null=Read-PilotText $intentPath 16384
    $intent=Read-PilotJson $intentPath
    Assert-CompanionFields $intent @('schema','instanceId','sourceInstanceId','requestId','configurationSha256','before')
    if ($intent.schema -cne 'companion-source-acquisition-1' -or $intent.instanceId -cne $Owner.ids.app -or
        $intent.sourceInstanceId -cne $Owner.ids.source -or $intent.requestId -cne $Request -or
        $intent.configurationSha256 -cne $Reader.configurationSha256 -or $intent.before -isnot [array] -or
        $intent.before.Count -lt 1 -or $intent.before.Count -gt 256 -or 'reader.lock' -cnotin $intent.before) {
        throw 'Acquisition intent differs from its bound reader.'
    }
    $members=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($member in $intent.before) {
        if ($member -isnot [string] -or $member -cnotmatch '\A(?:[a-f0-9]{32}|reader\.lock|failure-[a-f0-9]{32}\.json)\z' -or
            -not $members.Add($member)) { throw 'Acquisition intent has invalid prior membership.' }
    }
    $stopped=Read-PilotRuntimeJson (Join-Path $journal 'reader-stopped.json')
    Assert-CompanionFields $stopped @('schema','sourceInstanceId','requestId','disabled','running')
    if ($stopped.schema -cne 'companion-reader-stopped-1' -or $stopped.sourceInstanceId -cne $Owner.ids.source -or
        $stopped.requestId -cne $Request -or $stopped.disabled -isnot [bool] -or -not $stopped.disabled -or
        $stopped.running -isnot [int] -or $stopped.running -ne 0) { throw 'Acquisition reader cleanup differs.' }
    return @{journal=$journal;intent=$intent;members=$members}
}

function Read-CompanionSourceAcquisition([hashtable]$Owner, [string]$Request, $Reader) {
    $attempt=Read-CompanionAcquisitionAttempt $Owner $Request $Reader
    $journal=$attempt.journal; $members=$attempt.members
    if (Test-Path -LiteralPath (Join-Path $journal 'failed.json')) { throw 'Acquisition retains failed work.' }
    $value=Read-PilotRuntimeJson (Join-Path $journal 'acquired.json')
    Assert-CompanionFields $value @('schema','instanceId','sourceInstanceId','requestId','captureId','readerConfigurationSha256','receiptSha256','bytes','readerDisabled')
    if ($value.schema -cne 'companion-source-acquired-1' -or $value.instanceId -cne $Owner.ids.app -or
        $value.sourceInstanceId -cne $Owner.ids.source -or $value.requestId -cne $Request -or
        $value.readerConfigurationSha256 -cne $Reader.configurationSha256 -or $value.readerDisabled -isnot [bool] -or -not $value.readerDisabled) {
        throw 'Acquired source differs from its bound reader.'
    }
    if ($members.Contains($value.captureId)) { throw 'Acquired source was already present before this acquisition.' }
    $inventory=Read-CompanionWorkingCapture (Join-Path $Reader.captures $value.captureId) $Owner.ids.source $value.captureId $value.receiptSha256
    if (($value.bytes -isnot [int] -and $value.bytes -isnot [long]) -or $value.bytes -ne $inventory.bytes) { throw 'Acquired source byte count differs.' }
    return $value
}

function Invoke-CompanionSourceAcquisition([hashtable]$Owner, [string]$Request) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Request 'N'
    $reader=Read-CompanionSourceReader $Owner
    Assert-CompanionReaderDisabled $reader
    $parent=Join-Path $Owner.root 'admin/source-acquisitions'
    if (-not (Test-Path -LiteralPath $parent)) { New-PilotDirectory $parent (New-PilotDescriptor $true) }
    Assert-PilotDescriptor (Get-Acl -LiteralPath $parent) $true
    $journal=Join-Path $parent $Request
    if (Test-Path -LiteralPath $journal) { throw 'Acquisition has retained work; do not repeat it.' }
    $readerLock=Open-CompanionReaderLock $reader
    try {
        $before=@(Read-CompanionWorkingMembership $reader.captures)
        New-PilotDirectory $journal (New-PilotDescriptor $true)
        Write-PilotNewJson (Join-Path $journal 'intent.json') @{schema='companion-source-acquisition-1';instanceId=$Owner.ids.app;
            sourceInstanceId=$Owner.ids.source;requestId=$Request;configurationSha256=$reader.configurationSha256;before=$before}
    } finally { $readerLock.Dispose() }
    # The enrolled native reader needs its own exclusive lock while capturing.
    # The gateway lock remains held; the task has no triggers or automatic retry.
    $task=Get-CompanionReaderTask $Owner.ids.source
    $captureError=$null; $cleanupError=$null
    try {
        $task.Enabled=$true
        $admitted=Read-CompanionSourceReader $Owner
        if (-not $admitted.status.enabled -or $admitted.status.running -ne 0) { throw 'Reader demand-start state differs.' }
        $null=$task.Run($null)
        $watch=[Diagnostics.Stopwatch]::StartNew()
        while ($task.GetInstances(0).Count -ne 0 -and $watch.Elapsed.TotalSeconds -lt 240) { Start-Sleep -Milliseconds 200 }
        if ($task.GetInstances(0).Count -ne 0 -or $task.LastTaskResult -ne 0) { throw 'Source capture did not complete normally.' }
    } catch { $captureError=$_.Exception.Message }
    finally {
        try {
            $stopped=Invoke-CompanionReaderControl $reader.setup 'Disable'
            if (-not $stopped.taskRegistered -or $stopped.instanceId -cne $Owner.ids.source -or $stopped.enabled -or $stopped.running -ne 0) {
                throw 'Source reader shutdown is unverified.'
            }
            Write-PilotNewJson (Join-Path $journal 'reader-stopped.json') @{schema='companion-reader-stopped-1';sourceInstanceId=$Owner.ids.source;
                requestId=$Request;disabled=$true;running=0}
        } catch { $cleanupError=$_.Exception.Message }
    }
    if ($captureError -or $cleanupError) {
        Write-PilotNewJson (Join-Path $journal 'failed.json') @{schema='companion-source-acquisition-failed-1';requestId=$Request;
            captureError=$captureError;cleanupError=$cleanupError}
        throw 'Source acquisition failed or cleanup is unverified; retain evidence without automatic retry.'
    }
    $reader=Read-CompanionSourceReader $Owner
    Assert-CompanionReaderDisabled $reader
    $readerLock=Open-CompanionReaderLock $reader
    try {
        $after=Read-CompanionWorkingMembership $reader.captures
        $new=@($after | Where-Object { $_ -cnotin $before })
        if ($new.Count -ne 1 -or @($before | Where-Object { $_ -cnotin $after }).Count) { throw 'Capture membership is ambiguous; inspect retained evidence.' }
        Assert-PilotUuid $new[0] 'N'
        $directory=Join-Path $reader.captures $new[0]
        $receipt=Join-Path $directory 'complete.json'
        Assert-PilotSingleFile $receipt
        $digest=(Get-FileHash -LiteralPath $receipt).Hash.ToLowerInvariant()
        $inventory=Read-CompanionWorkingCapture $directory $Owner.ids.source $new[0] $digest
        $result=@{schema='companion-source-acquired-1';instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source;requestId=$Request;
            captureId=$new[0];readerConfigurationSha256=$reader.configurationSha256;receiptSha256=$digest;bytes=$inventory.bytes;readerDisabled=$true}
        Write-PilotNewJson (Join-Path $journal 'acquired.json') $result
        return $result
    } finally { $readerLock.Dispose() }
}
