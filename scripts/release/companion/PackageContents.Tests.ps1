#requires -Version 5.1
# Inert packaging checks. Parse the installers without running them. Only the
# registration predicate and digest reader run, with a local task double.
$ErrorActionPreference = 'Stop'

function Read-SetupTree([string]$Name) {
    $tokens = $null
    $errors = $null
    $file = Join-Path $PSScriptRoot $Name
    $tree = [Management.Automation.Language.Parser]::ParseFile($file,[ref]$tokens,[ref]$errors)
    if ($errors) { throw $errors[0] }
    return $tree
}

function Get-SetupList($Tree, [string]$Name) {
    $nodes = @($Tree.FindAll({
        param($n)
        ($n -is [Management.Automation.Language.ForEachStatementAst] -and
            $n.Variable.VariablePath.UserPath -eq $Name) -or
        ($n -is [Management.Automation.Language.AssignmentStatementAst] -and
            $n.Left.Extent.Text -eq ('$'+$Name) -and $n.Operator -eq 'Equals')
    },$true))
    if ($nodes.Count -ne 1) { throw "Expected one $Name list" }
    $node = $nodes[0]
    if ($node -is [Management.Automation.Language.ForEachStatementAst]) { $list = $node.Condition }
    else { $list = $node.Right }
    $array = @($list.FindAll({ param($n) $n -is [Management.Automation.Language.ArrayLiteralAst] },$true))
    if ($array.Count -ne 1) { throw "Expected one $Name array" }
    return $array[0].SafeGetValue()
}

function Get-SetupFunction($Tree, [string]$Name) {
    $items = @($Tree.EndBlock.Statements | Where-Object {
        $_ -is [Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -eq $Name
    })
    if ($items.Count -ne 1) { throw "Expected one $Name function" }
    return $items[0].Extent.Text
}

$setup = Read-SetupTree 'Setup-Companion.template.ps1'
$pack = Read-SetupTree 'Build-CompanionRelease.ps1'
$update = Read-SetupTree 'CompanionUpdate.ps1'
$confirm = Read-SetupTree 'Confirm-CompanionInstaller.ps1'

Describe 'Offline workstation package boundaries' {
    It 'embeds the same setup libraries on the normal and recovery paths including the Windows account prompt' {
        $libraries = @(Get-SetupList (Read-SetupTree 'New-CompanionSetup.ps1') 'library')
        $recovery = @(Get-SetupList (Read-SetupTree 'Register-CompanionSetupRecovery.ps1') 'files')
        $includes = [regex]::Matches($setup.Extent.Text, '(?m)^# @include-(\w+)\r?$')
        $names = @($includes | ForEach-Object { $_.Groups[1].Value })
        (($libraries | Sort-Object) -join ',') | Should BeExactly (($names | Sort-Object) -join ',')
        ($names -contains 'SetupWindowsSignIn') | Should Be $true
        foreach ($name in $names) {
            ($recovery -ccontains ($name+'.ps1')) | Should Be $true
            [IO.File]::Exists((Join-Path $PSScriptRoot ($name+'.ps1'))) | Should Be $true
        }
        $definition = Get-SetupFunction (Read-SetupTree 'SetupWindowsSignIn.ps1') 'Save-SetupWindowsSignIn'
        $definition | Should Match '\[CompanionSetup.WindowsSignIn\]::Prompt\('
        $call = @($setup.FindAll({
            param($n)
            $n -is [Management.Automation.Language.CommandAst] -and
                $n.GetCommandName() -eq 'Save-SetupWindowsSignIn'
        },$true))
        $call.Count | Should Be 1
        $call[0].Extent.Text | Should Match '-Server \$server\.IPAddressToString -Account \$account'
    }

    It 'ships and checks all four enrollment members under the installed workstation folder' {
        $members = @(Get-SetupList $pack 'member')
        $checked = @(Get-SetupList $confirm 'enrollmentFiles')
        $expected = 'Open-Companion.ps1','Start-Desktop.ps1','ReleaseManifest.ps1','ReleaseAuthenticode.ps1'
        (($members | Sort-Object) -join ',') | Should BeExactly (($expected | Sort-Object) -join ',')
        (($checked | Sort-Object) -join ',') | Should BeExactly (($expected | Sort-Object) -join ',')
        $resources = Read-SetupTree 'New-CompanionEnrollmentResources.ps1'
        foreach ($file in $expected) {
            $resources.Extent.Text.Contains("'"+$file+"'") | Should Be $true
        }
        $pack.Extent.Text.Contains('resources["release-build/workstation/$member"]="workstation/$member"') | Should Be $true
    }
}

function Get-SetupByteExpression($Tree, [string]$Method) {
    $calls = @($Tree.FindAll({
        param($n)
        $n -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
            $n.Expression.Extent.Text -eq '[Convert]' -and $n.Member.Value -eq $Method
    },$true))
    if ($calls.Count -ne 1) { throw "Expected one $Method expression" }
    return $calls[0].Extent.Text
}

Describe 'Bytes in an offline automatic update' {
    It 'retains all byte values at both padding boundaries between the builder and the task' {
        $pack.Extent.Text.Contains("resources['release-build/CompanionTask.b64']='CompanionTask.b64'") | Should Be $true
        $encode = Get-SetupByteExpression $pack 'ToBase64String'
        $decode = Get-SetupByteExpression $update 'FromBase64String'
        $encode | Should BeExactly '[Convert]::ToBase64String([IO.File]::ReadAllBytes($taskHost))'
        $decode | Should BeExactly '[Convert]::FromBase64String($encoded)'
        $taskHost = Join-Path (Get-Item TestDrive:\).FullName 'inert sample.dat'
        foreach ($n in 1,2,3,255,256,257,258,4097) {
            $bytes = [byte[]](1..$n | ForEach-Object { $_ % 256 })
            [IO.File]::WriteAllBytes($taskHost,$bytes)
            $encoded = & ([scriptblock]::Create($encode))
            $actual = [byte[]](& ([scriptblock]::Create($decode)))
            [BitConverter]::ToString($actual) | Should BeExactly ([BitConverter]::ToString($bytes))
        }
    }
}

$manifest = Read-SetupTree 'ReleaseManifest.ps1'
$predicate = Get-SetupFunction $setup 'Test-SetupUpdateRegistration'
$reader = Get-SetupFunction $manifest 'Get-CompanionTaskHostDigest'

Describe 'Recognizing a completed setup with an inert task double' {
    BeforeEach {
        . ([scriptblock]::Create($reader))
        . ([scriptblock]::Create($predicate))
        $root = (Get-Item TestDrive:\).FullName
        $marker = Join-Path $root 'generation'
        $updater = Join-Path $root 'CompanionUpdate.ps1'
        $package = Join-Path $root 'CompanionTask.b64'
        $bytes = [byte[]](0,255,2,15,47,128,0)
        [IO.File]::WriteAllText($marker,('a' * 32))
        [IO.File]::WriteAllText($package,[Convert]::ToBase64String($bytes))
        $data = Join-Path $root 'data.dat'
        [IO.File]::WriteAllBytes($data,$bytes)
        $hash = (Get-FileHash -LiteralPath $data).Hash
        $program = Join-Path $root ('TaskHost-'+$hash+'.exe')
        [IO.File]::WriteAllBytes($program,$bytes)
        [IO.File]::WriteAllText($updater,('$taskHostHash = '''+$hash+''''))
        $expected = '-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "'+$updater+'" -Mode Check'
        $registration = @{
            Settings = @{Enabled=$true}
            Actions = @(@{Execute=$program; Arguments=$expected})
            Triggers = @(
                @{Enabled=$true; CimClass=@{CimClassName='MSFT_TaskLogonTrigger'}}
                @{Enabled=$true; CimClass=@{CimClassName='MSFT_TaskTimeTrigger'}; Repetition=@{Interval='PT15M'}}
            )
        }
        function Get-ScheduledTask($TaskName,$ErrorAction) {
            if ($TaskName -ne 'fixture') { throw 'Unknown task' }
            return $registration
        }
        function Test-CompleteFixture { Test-SetupUpdateRegistration $root 'fixture' $marker }
    }

    It 'requires a valid completion marker, both enabled triggers and the exact action' {
        Test-CompleteFixture | Should Be $true
        $registration.Settings.Enabled = $false
        Test-CompleteFixture | Should Be $false
        $registration.Settings.Enabled = $true
        foreach ($trigger in $registration.Triggers) {
            $trigger.Enabled = $false
            Test-CompleteFixture | Should Be $false
            $trigger.Enabled = $true
        }
        $registration.Triggers[1].Repetition.Interval = 'PT30M'
        Test-CompleteFixture | Should Be $false
        $registration.Triggers[1].Repetition.Interval = 'PT15M'
        $registration.Actions[0].Arguments += ' extra'
        Test-CompleteFixture | Should Be $false
        $registration.Actions[0].Arguments = $expected
        Test-CompleteFixture | Should Be $true
        foreach ($text in '',('g' * 32),('a' * 31),('a' * 33)) {
            [IO.File]::WriteAllText($marker,$text)
            Test-CompleteFixture | Should Be $false
        }
    }

    It 'refuses an old or damaged task even with a valid registration marker' {
        Test-CompleteFixture | Should Be $true
        $registration.Actions[0].Execute = $data
        Test-CompleteFixture | Should Be $false
        $registration.Actions[0].Execute = $program
        [IO.File]::WriteAllBytes($program,[byte[]](0,255,2,15,47,127,0))
        Test-CompleteFixture | Should Be $false
        [IO.File]::WriteAllBytes($program,$bytes)
        Test-CompleteFixture | Should Be $true
    }
}
