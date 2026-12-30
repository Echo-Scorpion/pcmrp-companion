#requires -Version 4.0
[CmdletBinding(DefaultParameterSetName='Stage')]
param(
    [Parameter(Mandatory,ParameterSetName='Stage')][switch]$Stage,
    [Parameter(Mandatory,ParameterSetName='Open')][switch]$Open,
    [Parameter(Mandatory,ParameterSetName='Routine')][switch]$EnableRoutine,
    [Parameter(Mandatory,ParameterSetName='Close')][switch]$Close,
    [Parameter(Mandatory)][string]$Backend,
    [switch]$Detached,
    [ValidateSet('PCMRPCompanion','PCMRPCompanionBomRelease')][string]$ServiceName='PCMRPCompanionBomRelease',
    [Parameter(Mandatory,ParameterSetName='Stage')][string]$SignedPackageDirectory,
    [Parameter(Mandatory,ParameterSetName='Stage')]
    [Parameter(Mandatory,ParameterSetName='Routine')]
    [Parameter(Mandatory,ParameterSetName='Open')][ValidatePattern('^[A-F0-9]{64}$')][string]$PublisherSha256,
    [Parameter(Mandatory,ParameterSetName='Routine')]
    [Parameter(Mandatory,ParameterSetName='Open')][string]$DataPath,
    [Parameter(Mandatory,ParameterSetName='Routine')]
    [Parameter(Mandatory,ParameterSetName='Open')][guid]$InstanceId,
    [Parameter(Mandatory,ParameterSetName='Routine')]
    [Parameter(Mandatory,ParameterSetName='Open')][guid]$SourceInstanceId,
    [Parameter(Mandatory,ParameterSetName='Routine')]
    [Parameter(Mandatory,ParameterSetName='Open')][guid]$TargetId,
    [Parameter(Mandatory,ParameterSetName='Open')][ValidateLength(1,31)][string]$AllowedParent,
    [Parameter(ParameterSetName='Open')][ValidateSet('existing_bom','first_bom','new_bom','create_part','edit_part','edit_part_identity','convert_first_bom')][string]$ReleaseScope='existing_bom',
    [Parameter(Mandatory,ParameterSetName='Routine')]
    [Parameter(Mandatory,ParameterSetName='Open')][ValidateLength(1,80)][string]$CompanyLabel,
    [Parameter(Mandatory,ParameterSetName='Routine')]
    [Parameter(Mandatory,ParameterSetName='Open')][string]$BackupDirectory,
    [Parameter(Mandatory,ParameterSetName='Open')][ValidateRange(1,240)][int]$WindowMinutes
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'ExistingBomHost.ps1')
. (Join-Path $PSScriptRoot '../release/companion/ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot '../release/companion/ReleaseAuthenticode.ps1')
Assert-BomBackend $Backend $Detached
$manifest = Join-Path $Backend 'bom-release-production.json'
$writerDir = Join-Path $Backend 'bom-writer'
$journal = Join-Path $Backend 'bom-writer-journal'
if ($Detached) { $sid = [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }
else {
    $svc=Get-CimInstance Win32_Service -Filter ("Name='$ServiceName'")
    if (-not $svc -or $svc.StartName -ne "NT SERVICE\$ServiceName") { throw 'Expected the registered, dedicated Windows virtual service identity.' }
    $sid = (New-Object Security.Principal.NTAccount("NT SERVICE\$ServiceName")).Translate([Security.Principal.SecurityIdentifier]).Value
    # Never enroll beneath a service-writable executable or manifest directory.
    foreach ($dir in @($Backend,(Split-Path -Parent $Backend))) {
        $acl = Get-Acl -LiteralPath $dir
        $trusted = @('S-1-5-18','S-1-5-32-544')
        if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) { throw 'The service root needs administrator ownership.' }
        foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
            if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted -and
                ([int64]$rule.FileSystemRights -band 0xD0156)) { throw 'Unsafe write grants on service enrollment.' }
        }
    }
}
if ($Close) {
    if (Test-Path -LiteralPath $manifest) {
        Assert-PilotPath $manifest
        $archive = Join-Path $Backend ('bom-release-closed-'+[DateTime]::UtcNow.ToString('yyyyMMddTHHmmssfffZ')+'.json')
        [IO.File]::Move($manifest,$archive)
    }
    return [pscustomobject]@{state='closed_to_new_calls'}
}
if (Test-Path -LiteralPath $manifest) { throw 'Close the existing window before changing its enrollment.' }
$providerHash='6C246C39A0DE062C6E238B788B050B226B8B1E03EDFD834C9010F3A1E5727BD5'
function Assert-BomPackage([string]$Dir) {
    foreach ($leaf in @('Pcmrp.BomWriter.exe','vfpoledb.dll')) { Assert-BomFixedPath (Join-Path $Dir $leaf) }
    Assert-CompanionAuthenticode (Join-Path $Dir 'Pcmrp.BomWriter.exe') $PublisherSha256
    if ((Get-FileHash -LiteralPath (Join-Path $Dir 'vfpoledb.dll')).Hash -cne $providerHash) { throw 'Unexpected native provider.' }
}

if ($Stage) {
    Assert-BomPackage $SignedPackageDirectory
    foreach ($dir in @($writerDir,$journal)) {
        $access = if ($dir -eq $writerDir) { 'ReadAndExecute' } else { 'Modify' }
        if (-not (Test-Path -LiteralPath $dir)) {
            if ($Detached) { $null=New-Item -ItemType Directory -Path $dir }
            else { New-BomPrivateDirectory $dir $sid $access }
        }
        Assert-BomFixedPath $dir
        if (-not $Detached) { Assert-BomPrivateDirectory $dir $sid $access }
    }
    foreach ($leaf in @('Pcmrp.BomWriter.exe','vfpoledb.dll')) {
        $from=Join-Path $SignedPackageDirectory $leaf
        $to=Join-Path $writerDir $leaf
        if ($leaf -ceq 'vfpoledb.dll') { Install-BomVerifiedMember $from $to $providerHash }
        else { Install-BomVerifiedMember $from $to (Get-FileHash -LiteralPath $from).Hash $PublisherSha256 }
    }
    Assert-BomPackage $writerDir
    $lock=Join-Path $journal 'writer.lock'
    if (-not (Test-Path -LiteralPath $lock)) { [IO.File]::Open($lock,'CreateNew','Write','None').Dispose() }
    return [pscustomobject]@{state='staged_window_closed'; service_sid=$sid; writer_sha256=(Get-FileHash -LiteralPath (Join-Path $writerDir 'Pcmrp.BomWriter.exe')).Hash}
}

Assert-BomPackage $writerDir
Assert-BomFixedPath $journal
if ($Detached -and $DataPath -ne (Join-Path (Get-BomDetachedRoot $Backend) 'data')) { throw 'The detached window can only select its own company.' }
if (@($InstanceId,$SourceInstanceId,$TargetId | Select-Object -Unique).Count -ne 3 -or @($InstanceId,$SourceInstanceId,$TargetId) -contains [guid]::Empty -or
    ($Open -and ($AllowedParent -cne $AllowedParent.Trim().ToUpperInvariant() -or $AllowedParent -match '[\x00-\x1f]')) -or
    ($CompanyLabel -cne $CompanyLabel.Trim() -or -not $CompanyLabel.Trim() -or $CompanyLabel -match '[\x00-\x1f]')) { throw 'Invalid BOM release identity, label or part number.' }
$identity=Get-BomDataIdentity $DataPath
$backupPath=Join-Path $BackupDirectory 'bom-backup.json'
if (-not $Detached) {
    Assert-BomBackupParent (Split-Path -Parent $BackupDirectory)
    Assert-BomPrivateBackupItem $BackupDirectory
    Assert-BomPrivateBackupItem $backupPath
} elseif ((Get-BomDetachedRecoveryRun $BackupDirectory) -ne (Get-BomDetachedRoot $Backend)) {throw 'Detached checkpoint is outside its run.'}
$checked=Read-BomBackupReceipt $backupPath
$receipt=$checked.receipt
$created = if ($receipt.created_utc -is [DateTime]) { [DateTimeOffset]$receipt.created_utc } else { [DateTimeOffset]::ParseExact($receipt.created_utc,'o',[Globalization.CultureInfo]::InvariantCulture) }
$validCohort=$receipt.schema -ceq 'companion-bom-native-backup-1' -or ($EnableRoutine -and $receipt.schema -ceq 'companion-routine-bom-native-backup-1')
if (-not $validCohort -or $receipt.data_identity -cne $identity -or $created -gt [DateTimeOffset]::UtcNow -or
    ([DateTimeOffset]::UtcNow-$created).TotalHours -gt 4 -or (-not $Detached -and -not $receipt.companion_recovery_point)) {
    throw 'Expected a current backup for this company and the matching Companion recovery point.'
}
# Verify the actual backup bytes and the unchanged native and journal state before opening.
$restoreProof = Join-Path $BackupDirectory ('proof-'+[Guid]::NewGuid().ToString('N'))
$null = & (Join-Path $PSScriptRoot 'Backup-ExistingBomRelease.ps1') -BackupDirectory $BackupDirectory -RestoreToNewDirectory $restoreProof -ExpectedReceiptSha256 $checked.sha256 -Detached:$Detached
foreach ($row in $receipt.files) {
    $root = if ($row.group -ceq 'data') { $DataPath } else { $journal }
    $file = Join-Path $root $row.name
    Assert-BomOrdinaryFile $file
    if ((Get-FileHash -LiteralPath $file).Hash -cne $row.sha256) { throw 'Live files differ from the backup; take a fresh checkpoint.' }
}
$journalMembers = @($receipt.files | Where-Object group -ceq 'journal')
if (@(Get-ChildItem -Force -LiteralPath $journal).Count -ne $journalMembers.Count) { throw 'Writer journal has changed since the backup.' }
$bindingPath = Join-Path $Backend 'bom-existing-target.json'
$bindingJson = [ordered]@{instance_id=$InstanceId.ToString('D');source_instance_id=$SourceInstanceId.ToString('D');
    target_id=$TargetId.ToString('D');data_identity=$identity;service_sid=$sid} | ConvertTo-Json -Compress
if (-not (Test-Path -LiteralPath $bindingPath)) {
    $bindingTemp = Join-Path $Backend ([guid]::NewGuid().ToString('N')+'.new')
    [IO.File]::WriteAllText($bindingTemp,$bindingJson,(New-Object Text.UTF8Encoding($false)))
    [IO.File]::Move($bindingTemp,$bindingPath)
}
Assert-PilotPath $bindingPath
if ([IO.File]::ReadAllText($bindingPath) -cne $bindingJson) { throw 'Window differs from the existing service, source or company binding.' }
$configuration = [ordered]@{schema='companion-bom-release-production-1'; instance_id=$InstanceId.ToString('D'); source_instance_id=$SourceInstanceId.ToString('D');
    target_id=$TargetId.ToString('D'); writer_sha256=(Get-FileHash -LiteralPath (Join-Path $writerDir 'Pcmrp.BomWriter.exe')).Hash; data_path=$DataPath;
    data_identity=$identity;service_sid=$sid;company_label=$CompanyLabel}
if ($EnableRoutine) {
    $configuration.schema = 'companion-bom-routine-production-1'
    $configuration.release_scope = 'existing_bom'
} else {
    $now = [DateTime]::UtcNow
    $configuration.window_start_utc=$now.ToString('yyyy-MM-ddTHH:mm:ssZ')
    $configuration.window_end_utc=$now.AddMinutes($WindowMinutes).ToString('yyyy-MM-ddTHH:mm:ssZ')
    $configuration.allowed_parent=$AllowedParent
    if ($ReleaseScope -cne 'existing_bom') {
        $configuration.schema = 'companion-ecn-release-production-1'
        $configuration.release_scope = $ReleaseScope
    }
}
$temp = Join-Path $Backend ([guid]::NewGuid().ToString('N')+'.new')
[IO.File]::WriteAllText($temp,($configuration|ConvertTo-Json -Compress),(New-Object Text.UTF8Encoding($false)))
[IO.File]::Move($temp,$manifest)
if ($EnableRoutine) {
    return [pscustomobject]@{state='routine_existing_bom';target=$TargetId;enrollment_sha256=(Get-FileHash -LiteralPath $manifest).Hash}
}
[pscustomobject]@{state='open';parent=$AllowedParent;target_id=$TargetId;window_end_utc=$configuration.window_end_utc;enrollment_sha256=(Get-FileHash -LiteralPath $manifest).Hash}
