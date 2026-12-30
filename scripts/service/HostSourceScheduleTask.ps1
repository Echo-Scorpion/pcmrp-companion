# Fixed controller task; the existing site reader task is separate.
function Get-CompanionSourceScheduleName([string]$Instance) {
    Assert-PilotUuid $Instance 'D'
    return 'PCMRP-Companion-Source-'+$Instance
}

function Get-CompanionSourceScheduler {
    $scheduler=New-Object -ComObject Schedule.Service
    $scheduler.Connect()
    return $scheduler
}

function Get-CompanionSourceScheduleRunningCount($Task) {
    # GetInstances(0) omitted this hidden SYSTEM task on the installed Windows
    # host. The service-wide enumeration explicitly includes hidden instances.
    $scheduler=Get-CompanionSourceScheduler
    return @($scheduler.GetRunningTasks(1) | Where-Object Path -CEQ $Task.Path).Count
}

function Get-CompanionSourceScheduleArguments([string]$Runner) {
    Assert-PilotLocalPath $Runner
    if ($Runner.IndexOfAny([char[]]@('"',"`r","`n")) -ge 0) { throw 'Invalid scheduled runner path.' }
    return ('-NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "'+$Runner+'" -Mode Tick')
}

function ConvertTo-CompanionScheduleComparisonXml([string]$Xml, [string]$ExpectedStart) {
    # Windows changes an explicit offset when daylight saving changes. Compare
    # only that one timestamp by instant; every other XML character stays exact.
    if ($Xml.Length -gt 65536) { throw 'Source schedule XML exceeds its bound.' }
    $boundaries=[regex]::Matches($Xml,'<StartBoundary>([^<]*)</StartBoundary>')
    if ($boundaries.Count -ne 1) { throw 'Source schedule XML requires one start boundary.' }
    $actual=$boundaries[0].Groups[1]
    $start=[DateTimeOffset]::MinValue;$expected=[DateTimeOffset]::MinValue
    $style=[Globalization.DateTimeStyles]::None;$culture=[Globalization.CultureInfo]::InvariantCulture
    if ($actual.Value -cnotmatch '(?:Z|[+-]\d{2}:\d{2})\z' -or $ExpectedStart -cnotmatch '(?:Z|[+-]\d{2}:\d{2})\z' -or
        -not [DateTimeOffset]::TryParse($actual.Value,$culture,$style,[ref]$start) -or
        -not [DateTimeOffset]::TryParse($ExpectedStart,$culture,$style,[ref]$expected) -or $start -ne $expected) {
        throw 'Source schedule XML start instant differs.'
    }
    return $Xml.Remove($actual.Index,$actual.Length).Insert($actual.Index,$expected.ToUniversalTime().ToString('o'))
}

function Get-CompanionSourceScheduleInterval($Record) {
    if ($Record.schema -ceq 'companion-source-schedule-1') { return 'PT1M' }
    if ($Record.schema -ceq 'companion-source-schedule-2') { return 'PT30M' }
    throw 'Unknown source schedule enrollment.'
}

function New-CompanionSourceScheduleDefinition($Scheduler, $Record) {
    $definition=$Scheduler.NewTask(0)
    $definition.RegistrationInfo.Description='PCMRP maintained source refresh; '+$Record.instanceId
    $definition.Principal.UserId='S-1-5-18'
    $definition.Principal.LogonType=5 # TASK_LOGON_SERVICE_ACCOUNT, no password.
    $definition.Principal.RunLevel=1
    $definition.Settings.Enabled=$false
    $definition.Settings.AllowDemandStart=$true
    $definition.Settings.MultipleInstances=2 # Ignore overlapping launches.
    $definition.Settings.ExecutionTimeLimit='PT15M'
    $definition.Settings.DisallowStartIfOnBatteries=$false
    $definition.Settings.StopIfGoingOnBatteries=$false
    $definition.Settings.StartWhenAvailable=$false
    $definition.Settings.RestartCount=0
    $definition.Settings.Hidden=$true
    $trigger=$definition.Triggers.Create(1) # Time trigger, indefinite repetition.
    $trigger.StartBoundary=$Record.startBoundary
    $trigger.Enabled=$true
    $trigger.Repetition.Interval=Get-CompanionSourceScheduleInterval $Record
    $trigger.Repetition.StopAtDurationEnd=$false
    $action=$definition.Actions.Create(0)
    $action.Path=Join-Path $env:windir 'System32/WindowsPowerShell/v1.0/powershell.exe'
    $action.WorkingDirectory=[IO.Path]::GetDirectoryName($Record.runner)
    $action.Arguments=Get-CompanionSourceScheduleArguments $Record.runner
    return $definition
}

function Assert-CompanionSourceScheduleAcl($Task) {
    $descriptor=[Security.AccessControl.RawSecurityDescriptor]::new($Task.GetSecurityDescriptor(7))
    if ($descriptor.Owner.Value -cne 'S-1-5-32-544' -or $descriptor.Group.Value -cne 'S-1-5-18' -or
        -not ($descriptor.ControlFlags -band [Security.AccessControl.ControlFlags]::DiscretionaryAclProtected) -or
        $null -eq $descriptor.DiscretionaryAcl -or $descriptor.DiscretionaryAcl.Count -ne 2) { throw 'Source schedule permissions differ.' }
    $seen=@{}
    foreach ($ace in $descriptor.DiscretionaryAcl) {
        if ($ace -isnot [Security.AccessControl.CommonAce] -or $ace.AceQualifier -ne 'AccessAllowed' -or
            $ace.AceFlags -ne 'None' -or $ace.IsCallback -or $ace.AccessMask -notin @(268435456,2032127) -or
            $ace.SecurityIdentifier.Value -notin @('S-1-5-18','S-1-5-32-544') -or $seen.ContainsKey($ace.SecurityIdentifier.Value)) {
            throw 'Source schedule contains unexpected permissions.'
        }
        $seen[$ace.SecurityIdentifier.Value]=$true
    }
}

function Assert-CompanionSourceScheduleTask($Task, $Record) {
    $definition=$Task.Definition
    $sid=if ($definition.Principal.UserId -match '^S-1-') { $definition.Principal.UserId } else {
        ([Security.Principal.NTAccount]::new($definition.Principal.UserId)).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    $settings=$definition.Settings
    if ($Task.Path -cne ('\'+(Get-CompanionSourceScheduleName $Record.instanceId)) -or
        $definition.RegistrationInfo.Description -cne ('PCMRP maintained source refresh; '+$Record.instanceId) -or
        $sid -cne 'S-1-5-18' -or $definition.Principal.LogonType -ne 5 -or $definition.Principal.RunLevel -ne 1 -or
        $definition.Actions.Count -ne 1 -or $definition.Triggers.Count -ne 1 -or
        $settings.MultipleInstances -ne 2 -or $settings.ExecutionTimeLimit -cne 'PT15M' -or
        $settings.RestartCount -ne 0 -or $settings.StartWhenAvailable -or -not $settings.AllowDemandStart -or
        -not $settings.AllowHardTerminate -or $settings.RunOnlyIfIdle -or $settings.IdleSettings.RestartOnIdle -or
        $settings.DisallowStartIfOnBatteries -or $settings.StopIfGoingOnBatteries -or -not $settings.Hidden) {
        throw 'Source schedule definition differs.'
    }
    $action=$definition.Actions.Item(1);$trigger=$definition.Triggers.Item(1)
    # Task Scheduler may serialize the UTC start in the host's explicit offset.
    # Compare instants, while refusing timezone-free or unparseable boundaries.
    $actualStart=[DateTimeOffset]::MinValue;$expectedStart=[DateTimeOffset]::MinValue
    $dateStyle=[Globalization.DateTimeStyles]::None;$culture=[Globalization.CultureInfo]::InvariantCulture
    if ($trigger.StartBoundary -cnotmatch '(?:Z|[+-]\d{2}:\d{2})\z' -or $Record.startBoundary -cnotmatch '(?:Z|[+-]\d{2}:\d{2})\z' -or
        -not [DateTimeOffset]::TryParse($trigger.StartBoundary,$culture,$dateStyle,[ref]$actualStart) -or
        -not [DateTimeOffset]::TryParse($Record.startBoundary,$culture,$dateStyle,[ref]$expectedStart) -or
        $actualStart -ne $expectedStart) { throw 'Source schedule start instant differs.' }
    if ($action.Type -ne 0 -or $action.Path -cne (Join-Path $env:windir 'System32/WindowsPowerShell/v1.0/powershell.exe') -or
        $action.WorkingDirectory -cne [IO.Path]::GetDirectoryName($Record.runner) -or
        $action.Arguments -cne (Get-CompanionSourceScheduleArguments $Record.runner) -or
        $trigger.Type -ne 1 -or -not $trigger.Enabled -or
        -not [string]::IsNullOrEmpty($trigger.EndBoundary) -or $trigger.Repetition.Interval -cne (Get-CompanionSourceScheduleInterval $Record) -or
        -not [string]::IsNullOrEmpty($trigger.Repetition.Duration) -or $trigger.Repetition.StopAtDurationEnd) {
        throw 'Source schedule action or trigger differs.'
    }
    Assert-CompanionSourceScheduleAcl $Task
    # This detached definition is never registered: normalize only the expected
    # enabled toggle before comparing the entire retained Windows XML.
    $definition.Settings.Enabled=$false
    return $definition.XmlText
}
