# Per-user enrollment for the Purchasing trial's read-only supplier catalog.
[CmdletBinding(DefaultParameterSetName='Refresh')]
param(
    [Parameter(Mandatory=$true,ParameterSetName='Install')][switch]$Install,
    [Parameter(Mandatory=$true,ParameterSetName='Refresh')][switch]$Refresh,
    [Parameter(Mandatory=$true,ParameterSetName='Remove')][switch]$Remove,
    [Parameter(Mandatory=$true,ParameterSetName='Install')][string]$SourceDirectory,
    [Parameter(Mandatory=$true,ParameterSetName='Install')][string]$ReaderArchive,
    [Parameter(Mandatory=$true,ParameterSetName='Install')][string]$PythonExecutable,
    [Parameter(Mandatory=$true,ParameterSetName='Install')][string]$ActorSid
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$root=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'PCMRPCompanion\PurchasingTrial'
$configPath=Join-Path $root 'refresh.json'
$catalog=Join-Path $root 'suppliers.json'
$taskName='PCMRP Companion supplier trial '+$identity.User.Value

function Assert-PlainPath([string]$Path) {
    if ([IO.File]::GetAttributes($Path) -band [IO.FileAttributes]::ReparsePoint) {
        throw 'A trial catalog path is redirected.'
    }
}

function Write-TrialFile([string]$Path,[byte[]]$Bytes) {
    $temp=$Path+'.'+[guid]::NewGuid().ToString('N')+'.partial'
    try {
        [IO.File]::WriteAllBytes($temp,$Bytes)
        if ([IO.File]::Exists($Path)) {
            Assert-PlainPath $Path
            [IO.File]::Replace($temp,$Path,[NullString]::Value)
        } else { [IO.File]::Move($temp,$Path) }
    } finally { [IO.File]::Delete($temp) }
}

function Get-EnrolledInstance {
    $path=Join-Path ([Environment]::GetFolderPath('ApplicationData')) 'com.compass.pcmrp-companion-preview\service\enrollment.json'
    $enrolled=Get-Content -LiteralPath $path -Raw|ConvertFrom-Json
    return [guid]::ParseExact($enrolled.instanceId,'D').ToString('D')
}

if ($Remove) {
    $task=Get-ScheduledTask -TaskName $taskName -ErrorAction SilentlyContinue
    if ($task) {
        Stop-ScheduledTask -InputObject $task
        Unregister-ScheduledTask -TaskName $taskName -Confirm:$false
    }
    if ([IO.Directory]::Exists($root)) {
        Assert-PlainPath $root
        # Withdraw the enrollment first so a previously started task cannot republish normally.
        foreach ($name in 'refresh.json','suppliers.json','reader.pyz','refresh.ps1') {
            $item=Join-Path $root $name
            if ([IO.File]::Exists($item)) { Assert-PlainPath $item; [IO.File]::Delete($item) }
        }
    }
    return
}

$channel=Get-ItemPropertyValue -LiteralPath 'HKCU:\Software\PCMRPCompanion\Updates' -Name Channel -ErrorAction SilentlyContinue
if ($channel -cne 'candidate') { throw 'This catalog requires an enrolled trial-channel workstation.' }
$instance=Get-EnrolledInstance
if ($Install) {
    $sid=[Security.Principal.SecurityIdentifier]::new($ActorSid)
    if ($SourceDirectory -notmatch '^\\\\[^\\]+\\[^\\]+' -or $sid.Value -cne $ActorSid) {
        throw 'Use the enrolled UNC source and the actor SID returned by the authenticated service.'
    }
    $python=(Get-Item -LiteralPath $PythonExecutable).FullName
    if ([IO.Path]::GetFileName($python) -ine 'python.exe') { throw 'Expected a local Python executable.' }
    $null=[IO.Directory]::CreateDirectory($root)
    Assert-PlainPath (Split-Path -Parent $root)
    Assert-PlainPath $root
    $acl=[Security.AccessControl.DirectorySecurity]::new()
    $acl.SetOwner($identity.User)
    $acl.SetAccessRuleProtection($true,$false)
    foreach ($id in @($identity.User,[Security.Principal.SecurityIdentifier]::new('S-1-5-18'))) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($id,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    }
    $access=[Security.AccessControl.AccessControlSections]::Access
    $current=Get-Acl -LiteralPath $root
    if ($current.GetOwner([Security.Principal.SecurityIdentifier]).Value -cne $identity.User.Value -or
        $current.GetSecurityDescriptorSddlForm($access) -cne $acl.GetSecurityDescriptorSddlForm($access)) {
        if ($PSVersionTable.PSEdition -eq 'Desktop') { [IO.Directory]::SetAccessControl($root,$acl) }
        else { [IO.FileSystemAclExtensions]::SetAccessControl([IO.DirectoryInfo]::new($root),$acl) }
    }
    $reader=Join-Path $root 'reader.pyz'
    $runner=Join-Path $root 'refresh.ps1'
    Write-TrialFile $reader ([IO.File]::ReadAllBytes((Get-Item -LiteralPath $ReaderArchive).FullName))
    Write-TrialFile $runner ([IO.File]::ReadAllBytes($PSCommandPath))
    $config=[ordered]@{schema=1;source=$SourceDirectory;serviceInstance=$instance;actorSid=$sid.Value;localSid=$identity.User.Value;
        python=$python;readerSha256=(Get-FileHash -LiteralPath $reader -Algorithm SHA256).Hash}
    Write-TrialFile $configPath ([Text.UTF8Encoding]::new($false).GetBytes(($config|ConvertTo-Json)))
    . (Join-Path $PSScriptRoot 'Get-CompanionScheduledTaskEngine.ps1')
    $engine=Get-CompanionScheduledTaskEngine
    $arguments='-NoProfile -NonInteractive -WindowStyle Hidden -File "'+$runner+'" -Refresh'
    $action=New-ScheduledTaskAction -Execute $engine -Argument $arguments
    $logon=New-ScheduledTaskTrigger -AtLogOn -User $identity.Name
    $periodic=New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(30) -RepetitionInterval (New-TimeSpan -Minutes 30)
    $principal=New-ScheduledTaskPrincipal -UserId $identity.Name -LogonType Interactive -RunLevel Limited
    $settings=New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -MultipleInstances IgnoreNew -ExecutionTimeLimit (New-TimeSpan -Minutes 10)
    $null=Register-ScheduledTask -TaskName $taskName -Force -Action $action -Trigger @($logon,$periodic) -Principal $principal -Settings $settings -Description 'Refreshes private read-only supplier terms for this Companion trial workstation.'
}
Assert-PlainPath $root
Assert-PlainPath $configPath
$config=Get-Content -LiteralPath $configPath -Raw | ConvertFrom-Json
$reader=Join-Path $root 'reader.pyz'
Assert-PlainPath $reader
if ($config.schema -ne 1 -or $config.localSid -cne $identity.User.Value -or $config.serviceInstance -cne $instance -or
    (Get-FileHash -LiteralPath $reader -Algorithm SHA256).Hash -cne $config.readerSha256) {
    throw 'The current workstation enrollment or supplier reader differs.'
}
if ([IO.File]::Exists($catalog)) { Assert-PlainPath $catalog }
& $config.python -I $reader --source $config.source --service-instance $instance --actor-sid $config.actorSid --output $catalog
if ($LASTEXITCODE -ne 0) { throw 'The supplier refresh failed. The last successful catalog is retained.' }
