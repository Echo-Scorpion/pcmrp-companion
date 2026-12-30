#requires -Version 4.0
[CmdletBinding(DefaultParameterSetName='Capture')]
param(
    [Parameter(Mandatory,ParameterSetName='Capture')][string]$DataPath,
    [Parameter(Mandatory,ParameterSetName='Capture')][string]$Backend,
    [Parameter(ParameterSetName='Capture')][switch]$RoutineExistingBom,
    [switch]$Detached,
    [Parameter(ParameterSetName='Capture')][string]$CompanionRecoveryPoint,
    [Parameter(Mandatory)][string]$BackupDirectory,
    [Parameter(Mandatory,ParameterSetName='Restore')][string]$RestoreToNewDirectory,
    [Parameter(ParameterSetName='Restore')][ValidatePattern('\A[A-F0-9]{64}\z')][string]$ExpectedReceiptSha256
)
$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'ExistingBomHost.ps1')

$cohort = @(Get-BomNativeCohort -RoutineExistingBom:$RoutineExistingBom)
$receiptName = 'bom-backup.json'
if ($PSCmdlet.ParameterSetName -eq 'Restore') {
    Assert-BomFixedPath $BackupDirectory
    if ($Detached) {
        if ((Get-BomDetachedRecoveryRun $BackupDirectory) -ne (Get-BomDetachedRecoveryRun $RestoreToNewDirectory)) {throw 'Detached backup and restore must share the private test run.'}
    } else {
        Assert-BomBackupParent (Split-Path -Parent $BackupDirectory)
        Assert-BomPrivateBackupItem $BackupDirectory
    }
    $receiptPath = Join-Path $BackupDirectory $receiptName
    if (-not $Detached) {Assert-BomPrivateBackupItem $receiptPath}
    $checked=Read-BomBackupReceipt $receiptPath
    if ($ExpectedReceiptSha256 -and $ExpectedReceiptSha256 -cne $checked.sha256) {throw 'Backup receipt changed during verification.'}
    $receipt=$checked.receipt
    foreach ($group in @('data','journal')) {
        $dir=Join-Path $BackupDirectory $group
        Assert-BomFixedPath $dir
        if (-not $Detached) {Assert-BomPrivateBackupItem $dir}
        $listed=@($receipt.files | Where-Object group -ceq $group)
        if (@(Get-ChildItem -Force -LiteralPath $dir).Count -ne $listed.Count) {throw 'Backup directory membership differs from its receipt.'}
    }
    foreach ($row in $receipt.files) {
        $source=Join-Path $BackupDirectory ($row.group+'\'+$row.name)
        Assert-BomOrdinaryFile $source
        if (-not $Detached) {Assert-BomPrivateBackupItem $source}
        if ((Get-FileHash -LiteralPath $source).Hash -cne $row.sha256) {throw 'Backup member failed integrity verification.'}
    }
    New-BomRecoveryDirectory $RestoreToNewDirectory $Detached
    foreach ($group in @('data','journal')) { New-BomRecoveryDirectory (Join-Path $RestoreToNewDirectory $group) $Detached }
    foreach ($row in $receipt.files) {
        $key = $row.group + '\' + $row.name
        $target = Join-Path $RestoreToNewDirectory $key
        [IO.File]::Copy((Join-Path $BackupDirectory $key),$target,$false)
        if (-not $Detached) {Confirm-BomCreatedRecoveryFile $target}
        if ((Get-FileHash -LiteralPath $target).Hash -cne $row.sha256) { throw 'Restored member failed verification.' }
    }
    return [pscustomobject]@{state='verified_restored_copy'; files=$receipt.files.Count; path=$RestoreToNewDirectory; companion_recovery_point=$receipt.companion_recovery_point}
}

Assert-BomBackend $Backend $Detached
Assert-BomFixedPath $DataPath
if ($Detached -and $DataPath -ne (Join-Path (Get-BomDetachedRoot $Backend) 'data')) { throw 'Data differs from detached company.' }
if (-not $Detached -and -not $CompanionRecoveryPoint) { throw 'Supply the matching verified Companion recovery point from shared-service backup.' }
Assert-PilotLocalPath $BackupDirectory
if ($Detached -and (Get-BomDetachedRecoveryRun $BackupDirectory) -ne (Get-BomDetachedRoot $Backend)) {throw 'Detached snapshot must stay inside its isolated run.'}
foreach ($sourceRoot in @($DataPath,$Backend)) {
    if (($BackupDirectory+'\').StartsWith($sourceRoot+'\',[StringComparison]::OrdinalIgnoreCase) -or
        ($sourceRoot+'\').StartsWith($BackupDirectory+'\',[StringComparison]::OrdinalIgnoreCase)) {
        throw 'Use a disjoint backup location outside the native company and service enrollment.'
    }
}
$journal = Join-Path $Backend 'bom-writer-journal'
Assert-BomFixedPath $journal
$streams = [ordered]@{}
try {
    # Holding the writer lock first stabilizes the journal; holding the whole table set concurrently
    # denies writers for the complete copy, including FoxPro clients outside Companion.
    $lock = Join-Path $journal 'writer.lock'
    Assert-BomOrdinaryFile $lock
    $streams['journal\writer.lock'] = [IO.File]::Open($lock,'Open','Read','Read')
    foreach ($name in $cohort) {
        $path = Join-Path $DataPath $name
        Assert-BomOrdinaryFile $path
        $streams['data\'+$name] = [IO.File]::Open($path,'Open','Read','Read')
    }
    foreach ($file in (Get-ChildItem -LiteralPath $journal -Force)) {
        if ($file.Name -ceq 'writer.lock') { continue }
        if ($file.PSIsContainer -or -not (Test-BomJournalName $file.Name)) { throw 'Unrecognized writer journal member.' }
        Assert-BomOrdinaryFile $file.FullName
        $streams['journal\'+$file.Name] = [IO.File]::OpenRead($file.FullName)
    }
    New-BomRecoveryDirectory $BackupDirectory $Detached
    foreach ($group in @('data','journal')) { New-BomRecoveryDirectory (Join-Path $BackupDirectory $group) $Detached }
    $rows = @(foreach ($entry in $streams.GetEnumerator()) {
        $target = Join-Path $BackupDirectory $entry.Key
        $output = [IO.File]::Open($target,'CreateNew','Write','None')
        try { $entry.Value.CopyTo($output); $output.Flush($true) } finally { $output.Dispose() }
        if (-not $Detached) {Confirm-BomCreatedRecoveryFile $target}
        $entry.Value.Position = 0
        $sourceHash = (Get-FileHash -InputStream $entry.Value -Algorithm SHA256).Hash
        if ((Get-FileHash -LiteralPath $target).Hash -cne $sourceHash) { throw 'Backup member differs from the locked source.' }
        [ordered]@{ group=(Split-Path -Parent $entry.Key); name=(Split-Path -Leaf $entry.Key); sha256=$sourceHash }
    })
    $meta = [ordered]@{schema='companion-bom-native-backup-1'; created_utc=[DateTime]::UtcNow.ToString('o'); data_identity=(Get-BomDataIdentity $DataPath);
        companion_recovery_point=$CompanionRecoveryPoint; files=$rows}
    if ($RoutineExistingBom) {$meta.schema='companion-routine-bom-native-backup-1'}
    [IO.File]::WriteAllText((Join-Path $BackupDirectory $receiptName),($meta|ConvertTo-Json -Depth 5),(New-Object Text.UTF8Encoding($false)))
    if (-not $Detached) {Confirm-BomCreatedRecoveryFile (Join-Path $BackupDirectory $receiptName)}
    [pscustomobject]@{state='verified_snapshot'; files=$rows.Count; path=$BackupDirectory; data_identity=$meta.data_identity}
} finally {
    foreach ($stream in $streams.Values) { $stream.Dispose() }
}
