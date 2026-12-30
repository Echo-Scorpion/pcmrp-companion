# Compile function definitions without running enrollment or touching any task.
foreach ($script in @('../policy-service/HostPackage.ps1','../policy-service/HostSecurity.ps1','Set-UpSourceReader.ps1')) {
    $tokens=$null; $errors=$null
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Source reader PowerShell syntax failed.' }
    foreach ($function in $ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]},$true)) {
        . ([scriptblock]::Create($function.Extent.Text))
    }
}

Describe 'Fixed background reader task' {
    BeforeEach {
        $readerRoot='C:\ProgramData\PCMRPSourceReader'
        $taskSddl='O:BAG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)'
        $configuration=[pscustomobject]@{instanceId='aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee';sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value}
        $scheduler=New-Object -ComObject Schedule.Service
        $scheduler.Connect()
        $definition=New-SourceTaskDefinition $scheduler $configuration
        $task=[pscustomobject]@{Path=('\'+(Get-SourceTaskName $configuration));Definition=$definition}
        $task | Add-Member ScriptMethod GetSecurityDescriptor {param($flags) return 'O:BAG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)'}
    }
    It 'admits a password-backed limited task with no automatic execution or arguments' {
        Assert-SourceTask $task $configuration
        $definition.Principal.LogonType | Should Be 1
        $definition.Principal.RunLevel | Should Be 0
        $definition.Triggers.Count | Should Be 0
        $definition.Actions.Count | Should Be 1
        $definition.Settings.ExecutionTimeLimit | Should Be 'PT4M'
        $definition.Settings.Enabled | Should Be $false
    }
    It 'rejects an interactive token or network-incapable S4U task' {
        foreach ($type in @(2,3,6)) {
            $definition.Principal.LogonType=$type
            {Assert-SourceTask $task $configuration} | Should Throw 'differs from enrollment'
        }
    }
    It 'rejects elevated execution' {
        $definition.Principal.RunLevel=1
        {Assert-SourceTask $task $configuration} | Should Throw 'differs from enrollment'
    }
    It 'rejects another action or caller arguments' {
        $definition.Actions.Item(1).Arguments='unreviewed-path'
        {Assert-SourceTask $task $configuration} | Should Throw 'differs from enrollment'
        $definition.Actions.Item(1).Arguments=''
        $null=$definition.Actions.Create(0)
        {Assert-SourceTask $task $configuration} | Should Throw 'differs from enrollment'
    }
    It 'rejects another executable or working directory' {
        $definition.Actions.Item(1).Path='C:\Windows\System32\cmd.exe'
        {Assert-SourceTask $task $configuration} | Should Throw 'differs from enrollment'
        $definition.Actions.Item(1).Path=Join-Path $readerRoot 'Reader.exe'
        $definition.Actions.Item(1).WorkingDirectory='C:\Windows'
        {Assert-SourceTask $task $configuration} | Should Throw 'differs from enrollment'
    }
    It 'rejects timer changes, parallel runs and automatic retries' {
        $definition.Settings.ExecutionTimeLimit='PT0S'
        {Assert-SourceTask $task $configuration} | Should Throw 'differs from enrollment'
        $definition.Settings.ExecutionTimeLimit='PT4M'
        $definition.Settings.MultipleInstances=0
        {Assert-SourceTask $task $configuration} | Should Throw 'differs from enrollment'
        $definition.Settings.MultipleInstances=2
        $definition.Settings.RestartCount=1
        {Assert-SourceTask $task $configuration} | Should Throw 'differs from enrollment'
    }
    It 'rejects an added startup trigger' {
        $null=$definition.Triggers.Create(8)
        {Assert-SourceTask $task $configuration} | Should Throw 'differs from enrollment'
    }
    It 'rejects another task identity' {
        $task.Path='\unrelated-task'
        {Assert-SourceTask $task $configuration} | Should Throw 'differs from enrollment'
    }
    It 'rejects additional task permissions' {
        $task | Add-Member ScriptMethod GetSecurityDescriptor {param($flags) return 'O:BAG:SYD:P(A;;GA;;;SY)(A;;GA;;;BA)(A;;GA;;;BU)'} -Force
        {Assert-SourceTask $task $configuration} | Should Throw 'permissions differ'
    }
    It 'accepts Windows generic-rights mapping but rejects missing protection and partial grants' {
        $task | Add-Member ScriptMethod GetSecurityDescriptor {param($flags) return 'O:BAG:SYD:PAI(A;;FA;;;SY)(A;;FA;;;BA)'} -Force
        Assert-SourceTask $task $configuration
        $task | Add-Member ScriptMethod GetSecurityDescriptor {param($flags) return 'O:BAG:SYD:(A;;FA;;;SY)(A;;FA;;;BA)'} -Force
        {Assert-SourceTask $task $configuration} | Should Throw 'permissions differ'
        $task | Add-Member ScriptMethod GetSecurityDescriptor {param($flags) return 'O:BAG:SYD:P(A;;FA;;;SY)(A;;FR;;;BA)'} -Force
        {Assert-SourceTask $task $configuration} | Should Throw 'permissions differ'
    }
    It 'contains a post-registration ACL application failure' {
        $task | Add-Member NoteProperty Enabled $false
        $task | Add-Member NoteProperty Stopped $false
        $task | Add-Member ScriptMethod GetInstances {param($flags) return @()}
        $task | Add-Member ScriptMethod Stop {param($flags) $this.Stopped=$true}
        $task | Add-Member ScriptMethod SetSecurityDescriptor {param($descriptor,$flags) throw 'Injected ACL failure'}
        {Complete-SourceTaskEnrollment $task $configuration} | Should Throw 'Injected ACL failure'
        $task.Enabled | Should Be $false
        $task.Stopped | Should Be $true
    }
    It 'contains ACL readback failure and does not need that ACL to disable' {
        $task | Add-Member NoteProperty Enabled $false
        $task | Add-Member NoteProperty Stopped $false
        $task | Add-Member ScriptMethod GetInstances {param($flags) return @()}
        $task | Add-Member ScriptMethod Stop {param($flags) $this.Stopped=$true}
        $task | Add-Member ScriptMethod SetSecurityDescriptor {param($descriptor,$flags)}
        $task | Add-Member ScriptMethod GetSecurityDescriptor {param($flags) return 'O:BAG:SYD:P(A;;FA;;;SY)(A;;FR;;;BA)'} -Force
        {Complete-SourceTaskEnrollment $task $configuration} | Should Throw 'permissions differ'
        $task.Enabled | Should Be $false
        $task.Stopped | Should Be $true
        Assert-SourceTask $task $configuration $false
        Stop-SourceTaskVerified $task
    }
    $administrator=([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    It 'roundtrips real scheduler ACLs without a credential, trigger or process launch' -Skip:(-not $administrator) {
        $configuration.instanceId=[Guid]::NewGuid().ToString('D')
        $definition=New-SourceTaskDefinition $scheduler $configuration
        $definition.Principal.LogonType=3 # Temporary metadata-only interactive task.
        $name=Get-SourceTaskName $configuration
        $folder=$scheduler.GetFolder('\')
        $registered=$false
        try {
            $actual=$folder.RegisterTaskDefinition($name,$definition,18,$configuration.sid,$null,3,$taskSddl)
            $registered=$true
            $actual.SetSecurityDescriptor($taskSddl,16)
            $actual.GetInstances(0).Count | Should Be 0
            $roundtrip=$actual.Definition
            $roundtrip.Principal.LogonType=1 # Change the detached definition only.
            $admitted=[pscustomobject]@{Path=$actual.Path;Definition=$roundtrip;Sddl=$actual.GetSecurityDescriptor(7)}
            $admitted | Add-Member ScriptMethod GetSecurityDescriptor {param($flags) return $this.Sddl}
            Assert-SourceTask $admitted $configuration
        } finally {
            if ($registered) { $folder.DeleteTask($name,0) }
        }
        @($folder.GetTasks(1) | Where-Object Name -eq $name).Count | Should Be 0
    }
}
