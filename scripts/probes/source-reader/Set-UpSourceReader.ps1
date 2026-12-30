param([Parameter(Mandatory=$true)][ValidateSet('Prepare','Enroll','Status','Run','Disable')][string]$Mode)
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
Set-StrictMode -Version Latest
# Reuse the reviewed directory creation, path and exact ACL admission functions.
# These files define functions only; no pilot operation runs on import.
. (Join-Path $PSScriptRoot 'HostPackage.ps1')
. (Join-Path $PSScriptRoot 'HostSecurity.ps1')
$readerRoot=Join-Path $env:ProgramData 'PCMRPSourceReader'
$taskSddl='O:BAG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)'
$controlNames=@('Reader.exe','reader.json','Set-UpSourceReader.ps1','HostPackage.ps1','HostSecurity.ps1')

function Read-SourceConfiguration([string]$Path) {
    Assert-PilotPath $Path
    if ((Get-Item -LiteralPath $Path).Length -gt 8192) { throw 'Configuration exceeds its bound.' }
    $value=Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
    if (@($value.PSObject.Properties).Count -ne 5 -or $value.schema -cne 'pcmrp-source-reader-1' -or
        $value.host -cne $env:COMPUTERNAME -or $value.instanceId -cnotmatch '^[a-f0-9]{8}(-[a-f0-9]{4}){3}-[a-f0-9]{12}$' -or
        $value.source -cnotmatch '^\\\\[A-Za-z0-9.-]+\\[A-Za-z0-9$ _-]+(?:\\[A-Za-z0-9 _-]+)+$') {
        throw 'Expected the enrolled host, instance and fixed UNC directory.'
    }
    $user=Get-LocalUser -SID $value.sid
    if (-not $user.Enabled -or $user.SID.Value -ne $value.sid -or $value.sid -match '-500$') { throw 'Existing local account mismatch.' }
    return $value
}

function Get-SourceTaskName($Configuration) { return 'PCMRP-Source-Reader-'+$Configuration.instanceId }

function New-SourceTaskDefinition($Scheduler, $Configuration) {
    $definition=$Scheduler.NewTask(0)
    $definition.RegistrationInfo.Description='PCMRP bounded read-only FoxPro acquisition; '+$Configuration.instanceId
    $definition.Principal.UserId=$Configuration.sid
    $definition.Principal.LogonType=1 # TASK_LOGON_PASSWORD: independent of an interactive session.
    $definition.Principal.RunLevel=0 # TASK_RUNLEVEL_LUA.
    $definition.Settings.Enabled=$false # Remain inert until ACL readback passes.
    $definition.Settings.AllowDemandStart=$true
    $definition.Settings.MultipleInstances=2 # TASK_INSTANCES_IGNORE_NEW.
    $definition.Settings.ExecutionTimeLimit='PT4M'
    $definition.Settings.DisallowStartIfOnBatteries=$false
    $definition.Settings.StopIfGoingOnBatteries=$false
    $definition.Settings.StartWhenAvailable=$false
    $definition.Settings.RestartCount=0
    $action=$definition.Actions.Create(0)
    $action.Path=Join-Path $readerRoot 'Reader.exe'
    $action.WorkingDirectory=$readerRoot
    # No triggers. The credential persists; acquisition starts only on explicit Run.
    return $definition
}

function Assert-SourceTask($Task, $Configuration, [bool]$CheckAcl=$true) {
    $definition=$Task.Definition
    $principal=$definition.Principal
    $actualSid=if ($principal.UserId -match '^S-1-') { $principal.UserId } else {
        ([Security.Principal.NTAccount]::new($principal.UserId)).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    if ($Task.Path -cne ('\'+(Get-SourceTaskName $Configuration)) -or
        $definition.RegistrationInfo.Description -cne ('PCMRP bounded read-only FoxPro acquisition; '+$Configuration.instanceId) -or
        $actualSid -cne $Configuration.sid -or $principal.LogonType -ne 1 -or $principal.RunLevel -ne 0 -or
        $definition.Triggers.Count -ne 0 -or $definition.Actions.Count -ne 1 -or
        $definition.Actions.Item(1).Type -ne 0 -or $definition.Actions.Item(1).Path -cne (Join-Path $readerRoot 'Reader.exe') -or
        $definition.Actions.Item(1).WorkingDirectory -cne $readerRoot -or -not [string]::IsNullOrEmpty($definition.Actions.Item(1).Arguments) -or
        $definition.Settings.ExecutionTimeLimit -cne 'PT4M' -or $definition.Settings.MultipleInstances -ne 2 -or
        -not $definition.Settings.AllowDemandStart -or -not $definition.Settings.AllowHardTerminate -or
        $definition.Settings.StartWhenAvailable -or $definition.Settings.RestartCount -ne 0 -or
        $definition.Settings.RunOnlyIfIdle -or $definition.Settings.IdleSettings.RestartOnIdle) {
        throw 'Reader task differs from enrollment; no adoption or credential replacement attempted.'
    }
    if ($CheckAcl) {
        $actual=[Security.AccessControl.RawSecurityDescriptor]::new($Task.GetSecurityDescriptor(7))
        # Scheduler maps GENERIC_ALL to FILE_ALL_ACCESS and adds AUTO_INHERITED.
        # Compare effective explicit grants, retaining protected DACL and owners.
        if ($actual.Owner.Value -cne 'S-1-5-32-544' -or $actual.Group.Value -cne 'S-1-5-18' -or
            -not ($actual.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected) -or
            $null -eq $actual.DiscretionaryAcl -or $actual.DiscretionaryAcl.Count -ne 2) { throw 'Reader task permissions differ from enrollment.' }
        $seen=@{}
        foreach ($ace in $actual.DiscretionaryAcl) {
            if ($ace -isnot [Security.AccessControl.CommonAce] -or $ace.AceQualifier -ne 'AccessAllowed' -or
                $ace.AceFlags -ne 'None' -or $ace.IsCallback -or $ace.AccessMask -notin @(268435456,2032127) -or
                $ace.SecurityIdentifier.Value -notin @('S-1-5-18','S-1-5-32-544') -or $seen.ContainsKey($ace.SecurityIdentifier.Value)) {
                throw 'Reader task permissions differ from enrollment.'
            }
            $seen[$ace.SecurityIdentifier.Value]=$true
        }
    }
}

function Stop-SourceTaskVerified($Task) {
    $Task.Enabled=$false
    $Task.Stop(0)
    $deadline=[DateTime]::UtcNow.AddSeconds(10)
    while ($Task.GetInstances(0).Count -ne 0 -and [DateTime]::UtcNow -lt $deadline) { Start-Sleep -Milliseconds 200 }
    if ($Task.Enabled -or $Task.GetInstances(0).Count -ne 0) { throw 'Reader stop could not be verified.' }
}

function Complete-SourceTaskEnrollment($Task,$Configuration) {
    Assert-SourceTask $Task $Configuration $false
    if ($Task.Enabled) { throw 'New reader registration must remain disabled until admission.' }
    try {
        $Task.SetSecurityDescriptor($taskSddl,16)
        Assert-SourceTask $Task $Configuration
        $Task.Enabled=$true
        Assert-SourceTask $Task $Configuration
        if (-not $Task.Enabled) { throw 'Reader enable verification failed.' }
    } catch {
        Stop-SourceTaskVerified $Task
        throw
    }
}

function Assert-SourceInstallation {
    Assert-PilotPath $readerRoot
    $recordPath=Join-Path $readerRoot 'enrollment.json'
    Assert-PilotPath $recordPath
    Assert-PilotDescriptor (Get-Acl -LiteralPath $recordPath) $false @{} $true $true
    $record=Get-Content -LiteralPath $recordPath -Raw | ConvertFrom-Json
    if ($record.schema -cne 'pcmrp-source-installation-1' -or @($record.files.PSObject.Properties).Count -ne $controlNames.Count) {
        throw 'Reader installation record mismatch.'
    }
    $configuration=Read-SourceConfiguration (Join-Path $readerRoot 'reader.json')
    if ($record.instanceId -cne $configuration.instanceId) { throw 'Reader instance mismatch.' }
    Assert-PilotDescriptor (Get-Acl -LiteralPath $readerRoot) $true @{$configuration.sid='ReadAndExecute'}
    foreach ($name in $controlNames) {
        $path=Join-Path $readerRoot $name
        Assert-PilotPath $path
        Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{$configuration.sid='ReadAndExecute'} $true $true
        if ((Get-FileHash -LiteralPath $path).Hash -cne $record.files.$name) { throw 'Installed reader file changed.' }
    }
    Assert-PilotPath (Join-Path $readerRoot 'captures')
    Assert-PilotDescriptor (Get-Acl -LiteralPath (Join-Path $readerRoot 'captures')) $true @{$configuration.sid='Modify'}
    return $configuration
}

Assert-PilotAdministrator
if ($Mode -eq 'Prepare') {
    if (Test-Path -LiteralPath $readerRoot) { throw 'Reader enrollment already exists; inspect it instead of overwriting.' }
    $configuration=Read-SourceConfiguration (Join-Path $PSScriptRoot 'reader.json')
    $package=Get-Content -LiteralPath (Join-Path $PSScriptRoot 'package.json') -Raw | ConvertFrom-Json
    if ($package.schema -cne 'pcmrp-source-package-1' -or @($package.files.PSObject.Properties).Count -ne $controlNames.Count) { throw 'Package manifest mismatch.' }
    foreach ($name in $controlNames) {
        Assert-PilotPath (Join-Path $PSScriptRoot $name)
        if ((Get-FileHash -LiteralPath (Join-Path $PSScriptRoot $name)).Hash -cne $package.files.$name) { throw 'Package hash mismatch.' }
    }
    # Create protected permissions atomically before adding any credential-related control.
    New-PilotDirectory $readerRoot (New-PilotDescriptor $true @{$configuration.sid='ReadAndExecute'})
    foreach ($name in $controlNames) { [IO.File]::Copy((Join-Path $PSScriptRoot $name),(Join-Path $readerRoot $name),$false) }
    New-PilotDirectory (Join-Path $readerRoot 'captures') (New-PilotDescriptor $true @{$configuration.sid='Modify'})
    $recordPath=Join-Path $readerRoot 'enrollment.json'
    Write-PilotNewJson $recordPath ([ordered]@{schema='pcmrp-source-installation-1';instanceId=$configuration.instanceId;files=$package.files})
    Set-Acl -LiteralPath $recordPath -AclObject (New-PilotDescriptor $false)
    $null=Assert-SourceInstallation
    [ordered]@{prepared=$true;taskRegistered=$false;credentialSaved=$false;root=$readerRoot} | ConvertTo-Json
    exit
}

if ($PSScriptRoot -cne $readerRoot) { throw 'Use the installed protected setup script.' }
$configuration=Assert-SourceInstallation
$scheduler=New-Object -ComObject 'Schedule.Service'
$scheduler.Connect()
$folder=$scheduler.GetFolder('\')
$taskName=Get-SourceTaskName $configuration
$tasks=@($folder.GetTasks(1) | Where-Object Name -eq $taskName)
if ($tasks.Count -gt 1) { throw 'Ambiguous task ownership.' }
$task=if ($tasks.Count) { $tasks[0] } else { $null }

if ($Mode -eq 'Enroll') {
    if ($null -ne $task) { throw 'Task already exists; no password prompt or replacement attempted.' }
    if ([Diagnostics.Process]::GetCurrentProcess().SessionId -eq 0 -or
        [Security.Principal.WindowsIdentity]::GetCurrent().User.Value -cne $configuration.sid -or [Console]::IsInputRedirected) {
        throw 'Enroll in the existing VM user Administrator PowerShell session; password goes directly to Windows.'
    }
    $definition=New-SourceTaskDefinition $scheduler $configuration
    $xmlPath=Join-Path $readerRoot 'task.xml'
    if (Test-Path -LiteralPath $xmlPath) { throw 'Retained enrollment attempt exists; inspect before retrying.' }
    [IO.File]::WriteAllText($xmlPath,$definition.XmlText,[Text.Encoding]::Unicode)
    Set-Acl -LiteralPath $xmlPath -AclObject (New-PilotDescriptor $false)
    $account=([Security.Principal.SecurityIdentifier]::new($configuration.sid)).Translate([Security.Principal.NTAccount]).Value
    Write-Host ('Windows will ask for the password for '+$account+'. Type it only into that prompt. Input is hidden.')
    # schtasks owns the console prompt. No password is read by PowerShell, supplied
    # on its command line, serialized, returned over SSH, or captured in evidence.
    try {
        & "$env:windir\System32\schtasks.exe" /Create /XML $xmlPath /TN $taskName /RU $account /RP '*'
        if ($LASTEXITCODE -ne 0) { throw 'Windows did not enroll the task; retained XML permits diagnosis.' }
        $task=$folder.GetTask($taskName)
        Complete-SourceTaskEnrollment $task $configuration
    } catch {
        $enrollmentError=$_.Exception.Message
        $candidate=@($folder.GetTasks(1) | Where-Object Name -eq $taskName)
        if ($candidate.Count -eq 1) {
            # Exact new task, validated without relying on the failed ACL step.
            Assert-SourceTask $candidate[0] $configuration $false
            Stop-SourceTaskVerified $candidate[0]
        }
        throw ('Enrollment did not complete; task absent or disabled. '+$enrollmentError)
    }
    Write-Host 'Windows saved the reader sign-in. No capture has started. Tell Codex done.'
    exit
}
if ($null -eq $task) {
    if ($Mode -eq 'Status') { @{prepared=$true;taskRegistered=$false} | ConvertTo-Json; exit }
    throw 'The reader task is not enrolled.'
}
Assert-SourceTask $task $configuration ($Mode -ne 'Disable')
if ($Mode -eq 'Disable') {
    Stop-SourceTaskVerified $task
}
if ($Mode -eq 'Run') {
    if (-not $task.Enabled -or $task.GetInstances(0).Count -ne 0) { throw 'Reader is disabled or already running.' }
    $running=$task.Run($null)
    [ordered]@{started=$true;instanceId=$configuration.instanceId;runningInstance=$running.InstanceGuid;maximumSeconds=240} | ConvertTo-Json
    exit
}
[ordered]@{taskRegistered=$true;instanceId=$configuration.instanceId;enabled=$task.Enabled;state=$task.State;running=$task.GetInstances(0).Count;lastResult=$task.LastTaskResult;lastRunTime=$task.LastRunTime;passwordLogon=$true;limitedRunLevelConfigured=$true;automaticTriggers=0} | ConvertTo-Json
