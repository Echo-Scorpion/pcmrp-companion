$ErrorActionPreference='Stop'
$tokens=$null
$errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Invoke-ManagementBackup.ps1'),[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw $errors[0] }
$function=$ast.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Get-PendingBackupReceipts'},$true)
if (!$function) { throw 'Missing backup queue selection' }
. ([scriptblock]::Create($function.Extent.Text))
$capture=$ast.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Test-RecentBackupCapture'},$true)
. ([scriptblock]::Create($capture.Extent.Text))
$baseCaptured=$ast.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Test-NightlyBaseCaptured'},$true)
. ([scriptblock]::Create($baseCaptured.Extent.Text))

$sandbox=[IO.DirectoryInfo]::new([IO.Path]::Combine([IO.Path]::GetTempPath(),('backup-queue-'+[guid]::NewGuid().ToString('N'))))
$sandbox.Create()
try {
    $now=[datetime]::UtcNow
    $entries=@(
        @('fixture-wal-receipted',-5), @('fixture-other-rejected',-4),
        @('fixture-wal-waiting',-3), @('fixture-app-waiting',-2),
        @('fixture-wal-new',-1), @('foreign-app-unrelated',-1), @('fixture-base-nightly',0)
    )
    foreach ($entry in $entries) {
        $path=[IO.Path]::Combine($sandbox.FullName,($entry[0]+'.ready.json'))
        [IO.File]::WriteAllText($path,'{}')
        [IO.File]::SetLastWriteTimeUtc($path,$now.AddMinutes($entry[1]))
    }
    [IO.File]::WriteAllText([IO.Path]::Combine($sandbox.FullName,'fixture-wal-receipted.cloud.json'),'{}')
    $pending=@(Get-PendingBackupReceipts $sandbox 'fixture' @('app','wal'))
    if (($pending.Name -join ',') -cne 'fixture-wal-waiting.ready.json,fixture-app-waiting.ready.json,fixture-wal-new.ready.json') {
        throw 'WAL or application work was omitted, duplicated, or overtaken'
    }
    if ((Get-PendingBackupReceipts $sandbox 'fixture' @('base')).Name -cne 'fixture-base-nightly.ready.json') {
        throw 'Nightly job selected the wrong queue'
    }
    if (@(Get-PendingBackupReceipts $sandbox 'absent' @('app','wal')).Count) { throw 'Expected an empty queue' }
    if (!(Test-RecentBackupCapture $sandbox 'fixture' $now.AddMinutes(-8)) -or
        (Test-RecentBackupCapture $sandbox 'fixture' $now.AddMinutes(-1)) -or
        (Test-RecentBackupCapture $sandbox 'absent' $now.AddMinutes(-8))) {
        throw 'A retry must drain existing work while fresh and resume capture after the time limit'
    }
    $localDate=(Get-Date).Date
    $configuration=@{namespace='fixture';system_identifier='fixture-cluster'}
    $basePath=[IO.Path]::Combine($sandbox.FullName,'fixture-base-nightly.ready.json')
    $base=@{kind='base';systemIdentifier='fixture-cluster';createdUtc=[datetimeoffset]::new($localDate.AddDays(-1).AddHours(1)).ToString('o')}
    [IO.File]::WriteAllText($basePath,($base|ConvertTo-Json))
    if (Test-NightlyBaseCaptured $sandbox $configuration $localDate) { throw 'A delayed upload was counted as a new nightly capture' }
    $job='Base'
    $work=$sandbox
    $kinds=@('base')
    $pending=@(Get-PendingBackupReceipts $work $configuration.namespace $kinds)
    $startedUtc=[datetimeoffset]::UtcNow
    $baseCaptureFailed=$false
    $nightly=$ast.Find({param($node) $node -is [Management.Automation.Language.IfStatementAst] -and
        $node.Clauses[0].Item1.Extent.Text -like "*'Base'*Test-NightlyBaseCaptured*"},$true)
    $runCapture=[scriptblock]::Create($nightly.Extent.Text)
    function Invoke-BackupWorker([string]$Command) {
        if ($Command -cne 'capture-base') { throw 'Unexpected command' }
        $today=$base.Clone()
        $today.createdUtc=$startedUtc.ToString('o')
        [IO.File]::WriteAllText([IO.Path]::Combine($work.FullName,'fixture-base-today.ready.json'),($today|ConvertTo-Json))
    }
    . $runCapture
    if ($baseCaptureFailed -or ($pending.Name -join ',') -cne 'fixture-base-nightly.ready.json,fixture-base-today.ready.json') {
        throw 'A retrying prior-night package prevented the scheduled capture or changed retry order'
    }
    $base.createdUtc=[datetimeoffset]::new($localDate.AddHours(1)).ToString('o')
    [IO.File]::WriteAllText($basePath,($base|ConvertTo-Json))
    if (!(Test-NightlyBaseCaptured $sandbox $configuration $localDate)) { throw 'An existing capture would be duplicated' }

    # A receipt written after midnight may describe yesterday's capture. Both
    # UTC representations must give the same day on either side of midnight.
    $midnight=[datetime]::new(2027,1,6,0,0,0,[DateTimeKind]::Local)
    $rollover=@{namespace='rollover';system_identifier='fixture-cluster'}
    $receipt=Join-Path $sandbox.FullName 'rollover-base-nightly.ready.json'
    foreach ($minutes in -1,1) {
        $utc=$midnight.AddMinutes($minutes).ToUniversalTime()
        foreach ($stamp in $utc.ToString('o'),([datetimeoffset]$utc).ToString('o')) {
            $base.createdUtc=$stamp
            [IO.File]::WriteAllText($receipt,($base|ConvertTo-Json))
            [IO.File]::SetLastWriteTimeUtc($receipt,$midnight.AddHours(2).ToUniversalTime())
            $captured=Test-NightlyBaseCaptured $sandbox $rollover $midnight
            if ($captured -ne ($minutes -gt 0)) { throw "Wrong capture day for $stamp at local midnight" }
        }
    }

    $configuration=@{namespace='delivery'}
    $kinds=@('wal','app')
    $check=$ast.Find({param($node) $node -is [Management.Automation.Language.IfStatementAst] -and
        $node.Clauses[0].Item2.Extent.Text -like "{*throw 'The backup backlog exceeded*" -and
        $node.Clauses[0].Item1.Extent.Text -like '*AddMinutes(-15)*'},$true)
    $overdue=[scriptblock]::Create($check.Clauses[0].Item1.Extent.Text)
    $old=Join-Path $sandbox.FullName 'delivery-wal-old.ready.json'
    $new=Join-Path $sandbox.FullName 'delivery-app-new.ready.json'
    [IO.File]::WriteAllText($old,(@{createdUtc=$now.AddHours(-1).ToString('o')}|ConvertTo-Json))
    [IO.File]::WriteAllText($new,(@{createdUtc=$now.ToString('o')}|ConvertTo-Json))
    $pending=@(Get-PendingBackupReceipts $work $configuration.namespace $kinds)
    if (!(& $overdue)) { throw 'A genuinely overdue upload was missed' }
    [IO.File]::WriteAllText($old.Replace('.ready.json','.cloud.json'),'{}')
    if (& $overdue) { throw 'A successfully published old package was reported as overdue' }
    'Verified ordered publication of pending WAL and application receipts, namespace isolation, and base-only selection.'
} finally {
    foreach ($file in $sandbox.EnumerateFiles()) { $file.Delete() }
    $sandbox.Delete()
}
