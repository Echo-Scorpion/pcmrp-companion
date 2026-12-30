param(
    [Parameter(Mandatory)][ValidateSet('Base','Wal','SyntheticPublish')][string]$Job,
    [Parameter(Mandatory)][string]$Profile
)

$ErrorActionPreference = 'Stop'
$ProgressPreference = 'SilentlyContinue'
# A site administrator sets the machine-wide allowlist on the approved backup host.
$approvedHost = [Environment]::GetEnvironmentVariable('PCMRP_APPROVED_BACKUP_HOST', 'Machine')
if ([string]::IsNullOrWhiteSpace($approvedHost) -or $env:COMPUTERNAME -ne $approvedHost -or [Diagnostics.Process]::GetCurrentProcess().SessionId -ne 0 -or
    [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -ne 'S-1-5-18') {
    throw 'This scheduled backup job requires the server SYSTEM identity in session 0.'
}

$profileItem = Get-Item -LiteralPath $Profile
if ($profileItem.PSIsContainer -or ($profileItem.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The backup profile must be an ordinary file.'
}
$configuration = Get-Content -Raw -LiteralPath $profileItem.FullName | ConvertFrom-Json
$work = Get-Item -LiteralPath $configuration.work
$download = $null
if (!$work.PSIsContainer -or ($work.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
    $work.FullName -ne $profileItem.DirectoryName -or $configuration.namespace -cnotmatch '^[A-Za-z0-9_-]{1,64}$') {
    throw 'Unexpected backup workspace or namespace.'
}
if ($Job -eq 'SyntheticPublish') {
    if ($configuration.namespace -cnotlike 'synthetic-*' -or $configuration.mode -cne 'synthetic') {
        throw 'Synthetic publishing requires an explicit fixture profile.'
    }
    $download = Join-Path $work.FullName 'downloaded'
    $null = [IO.Directory]::CreateDirectory($download)
} elseif ($configuration.mode -cne 'production' -or $configuration.enabled -ne $true -or
    $configuration.namespace -cnotlike 'companion-production-*' -or
    $configuration.system_identifier -cnotmatch '^[0-9]{10,20}$') {
    throw 'Production backup profile is disabled or invalid.'
}

function Invoke-BackupWorker([string]$Command) {
    $worker = Join-Path $PSScriptRoot 'ManagementBackup\ManagementBackup.exe'
    $arguments = @($Command, $profileItem.FullName)
    if ($Command -in @('capture-base','capture-application')) {
        $arguments += (Join-Path $PSScriptRoot 'management_inventory.sql')
    }
    $output = & $worker @arguments
    if ($LASTEXITCODE -ne 0) { throw "Backup worker failed during $Command." }
    return $output
}

function Save-BackupReceipt([string]$Path, $Value) {
    $temporary = Join-Path ([IO.Path]::GetDirectoryName($Path)) ('.receipt-' + [guid]::NewGuid().ToString('N') + '.tmp')
    try {
        [IO.File]::WriteAllText($temporary, ($Value | ConvertTo-Json -Depth 6), [Text.Encoding]::UTF8)
        [IO.File]::Move($temporary, $Path)
    } finally {
        if (Test-Path -LiteralPath $temporary) { Remove-Item -LiteralPath $temporary }
    }
}

function Get-PendingBackupReceipts([IO.DirectoryInfo]$Directory, [string]$Namespace, [string[]]$Kinds) {
    # Skip completed objects before sorting. Historical receipts are immutable
    # and much more numerous than pending work on a long-running installation.
    $pending = foreach ($kind in $Kinds) {
        foreach ($ready in $Directory.EnumerateFiles("$Namespace-$kind-*.ready.json")) {
            $complete = $ready.FullName.Substring(0, $ready.FullName.Length - '.ready.json'.Length) + '.cloud.json'
            if (![IO.File]::Exists($complete)) { $ready }
        }
    }
    # One age-ordered queue for both WAL and application packages prevents a
    # fresh application snapshot overtaking yesterday's unshipped WAL each run.
    $pending | Sort-Object LastWriteTimeUtc, Name
}

function Test-RecentBackupCapture([IO.DirectoryInfo]$Directory, [string]$Namespace, [datetime]$Cutoff) {
    foreach ($ready in $Directory.EnumerateFiles("$Namespace-app-*.ready.json")) {
        if ($ready.LastWriteTimeUtc -ge $Cutoff) { return $true }
    }
    return $false
}

function Test-NightlyBaseCaptured([IO.DirectoryInfo]$Directory, $Configuration, [datetime]$LocalDate) {
    foreach ($ready in $Directory.EnumerateFiles("$($Configuration.namespace)-base-*.ready.json")) {
        if ($ready.LastWriteTimeUtc -lt $LocalDate.Date.ToUniversalTime()) { continue }
        $base=Get-Content -LiteralPath $ready.FullName -Raw | ConvertFrom-Json
        # Windows PowerShell returns an ISO string. PowerShell 7 may return a
        # DateTime whose UTC kind would be lost by converting it back to text.
        if ($base.kind -ceq 'base' -and $base.systemIdentifier -ceq $Configuration.system_identifier -and
            ([datetimeoffset]$base.createdUtc).LocalDateTime.Date -eq $LocalDate.Date) { return $true }
    }
    return $false
}

$lock = Join-Path $work.FullName "$Job.lock"
$held = [IO.File]::Open($lock, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
$startedUtc = [DateTimeOffset]::UtcNow
$elapsed = [Diagnostics.Stopwatch]::StartNew()
$uploaded = 0
$nextPackage = $null
$state = 'failed'
try {
    $applicationFailed = $false
    $kinds = switch ($Job) { 'Base' {'base'} 'Wal' {'app'; 'wal'} default {'*'} }
    $pending = @(Get-PendingBackupReceipts $work $configuration.namespace $kinds)
    # A normal capture also hashes the entire retained raw WAL spool. Let a
    # retry publish already-sealed work immediately. Re-capture within eight
    # minutes even during a prolonged backlog so application changes are kept.
    if ($Job -eq 'Wal' -and (!$pending -or
        !(Test-RecentBackupCapture $work $configuration.namespace ([datetime]::UtcNow.AddMinutes(-8))))) {
        try { $null = Invoke-BackupWorker 'capture-application' }
        catch { $applicationFailed = $true }
        $null = Invoke-BackupWorker 'seal-wal'
        $pending = @(Get-PendingBackupReceipts $work $configuration.namespace $kinds)
    }
    # Preserve each scheduled day's capture, including the day a previous
    # night's upload is retried. Keep the oldest queued package first.
    $baseCaptureFailed=$false
    if ($Job -eq 'Base' -and !(Test-NightlyBaseCaptured $work $configuration $startedUtc.LocalDateTime)) {
        try {
            $null=Invoke-BackupWorker 'capture-base'
            $pending=@(Get-PendingBackupReceipts $work $configuration.namespace $kinds)
            if (!(Test-NightlyBaseCaptured $work $configuration $startedUtc.LocalDateTime)) { throw 'The nightly base capture did not produce a matching receipt.' }
        } catch {
            if (!$pending) { throw }
            $baseCaptureFailed=$true
        }
    }

    $publish = @{
        ClientId=$configuration.graph.clientId; Thumbprint=$configuration.graph.thumbprint
        TenantId=$configuration.graph.tenantId; DriveId=$configuration.graph.driveId
        FolderId=$configuration.graph.folderId; SharePointHost=$configuration.graph.sharePointHost
    }
    foreach ($ready in $pending) {
        $nextPackage = $ready.Name
        # The enrolled WAL task has an eight-minute hard deadline. Leave room
        # for slow network reads and resume the existing receipts on its next run.
        if ($Job -eq 'Wal' -and $uploaded -gt 0 -and $elapsed.Elapsed.TotalMinutes -ge 4) {
            $state = 'deferred'
            throw 'Backup batch yielded before the scheduled deadline. Pending packages will be retried.'
        }
        $record = Get-Content -Raw -LiteralPath $ready.FullName | ConvertFrom-Json
        if ($record.systemIdentifier -cne $configuration.system_identifier) { throw 'Pending object belongs to another cluster.' }
        if ($download) { $publish.VerifiedDownload = Join-Path $download ([IO.Path]::GetFileName([string]$record.file)) }
        try {
            $result = & (Join-Path $PSScriptRoot 'Publish-ManagementBackup.ps1') -ReadyReceipt $ready.FullName @publish |
                ConvertFrom-Json
        } catch {
            $status = $_.Exception.Response
            if ($null -ne $status) { throw "Backup publisher returned HTTP $([int]$status.StatusCode)." }
            throw $_.Exception.Message
        }
        $completed = Join-Path $work.FullName ($ready.Name.Replace('.ready.json', '.cloud.json'))
        Save-BackupReceipt $completed @{
            source=$record; destination=$result; uploadedUtc=[DateTimeOffset]::UtcNow.ToString('o')
        }
        $uploaded++
        $nextPackage = $null
    }
    if ($Job -eq 'Wal') {
        $null = Invoke-BackupWorker 'prune-wal'
        $null = Invoke-BackupWorker 'prune-packages'
        if ($applicationFailed) { throw 'The application snapshot failed validation. WAL delivery ran without advancing the application recovery point.' }
        if (Get-PendingBackupReceipts $work $configuration.namespace $kinds | Where-Object {
            $source = Get-Content -Raw -LiteralPath $_.FullName | ConvertFrom-Json
            [DateTimeOffset]$source.createdUtc -lt [DateTimeOffset]::UtcNow.AddMinutes(-15)
        } | Select-Object -First 1) {
            throw 'The backup backlog exceeded the 15-minute delivery target before this run completed.'
        }
    }
    if ($baseCaptureFailed) { throw 'The nightly base capture failed. Prior pending backups were retried.' }
    $state = 'verified'
    [pscustomobject]@{job=$Job; verifiedUploads=$uploaded; completedUtc=[DateTimeOffset]::UtcNow.ToString('o')} |
        ConvertTo-Json -Compress
} finally {
    try {
        $status = Join-Path $work.FullName "$Job.status.json"
        $next = Join-Path $work.FullName ('.status-' + [guid]::NewGuid().ToString('N'))
        Save-BackupReceipt $next @{
            job=$Job; state=$state; verifiedUploads=$uploaded; startedUtc=$startedUtc.ToString('o')
            completedUtc=[DateTimeOffset]::UtcNow.ToString('o'); nextPackage=$nextPackage
        }
        try {
            if ([IO.File]::Exists($status)) { [IO.File]::Replace($next,$status,[NullString]::Value) }
            else { [IO.File]::Move($next,$status) }
        } finally { if ([IO.File]::Exists($next)) { [IO.File]::Delete($next) } }
    } finally { $held.Dispose() }
}
