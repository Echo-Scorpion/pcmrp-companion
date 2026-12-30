# Temporary metadata only. Service reads and the uptime clock are mocked.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostRuntime.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Deadline fixture syntax failed.' }
    foreach ($function in $ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]},$true)) {
        . ([scriptblock]::Create($function.Extent.Text))
    }
}

Describe 'Coordinated finite pilot deadline' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $instance=[guid]::NewGuid().ToString('D'); $boot=[guid]::NewGuid().ToString('N'); $dbBoot=[guid]::NewGuid().ToString('N')
        foreach ($name in @('runtime','database-runtime')) { New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null }
        [IO.File]::WriteAllText((Join-Path $root 'runtime/boot.id'),$boot)
        [IO.File]::WriteAllText((Join-Path $root 'database-runtime/boot.id'),$dbBoot)
        $script:deadlineReady=@{bootToken=$dbBoot;deadlineTick=2800000L}
        $script:deadlineNow=1000000L
        Mock Get-PilotUptime { $script:deadlineNow }
        Mock Read-PilotReady { $script:deadlineReady }
        $path=Join-Path $root 'runtime/deadline.txt'
    }
    It 'copies the current database deadline once and preserves the app drain reserve' {
        Write-PilotAppDeadline $root $instance
        (Read-PilotAppDeadline $root $instance $boot) | Should Be 2800000L
        $original=[IO.File]::ReadAllBytes($path)
        $script:deadlineNow=2709999L
        (Read-PilotAppDeadline $root $instance $boot) | Should Be 2800000L
        $script:deadlineNow=2710000L
        { Read-PilotAppDeadline $root $instance $boot } | Should Throw 'deadline'
        $script:deadlineNow=1000000L
        { Write-PilotAppDeadline $root $instance } | Should Throw
        [Convert]::ToBase64String([IO.File]::ReadAllBytes($path)) | Should Be ([Convert]::ToBase64String($original))
        Assert-MockCalled Read-PilotReady -Scope It -Exactly 2 -ParameterFilter { $Profile -eq 'database' -and $Instance -eq $instance }
    }
    It 'refuses insufficient startup and drain time before writing a deadline' {
        $script:deadlineNow=2690000L
        { Write-PilotAppDeadline $root $instance } | Should Throw 'deadline'
        Test-Path -LiteralPath $path | Should Be $false
    }
    It 'rejects missing metadata and every changed boot binding or malformed deadline' {
        { Read-PilotAppDeadline $root $instance $boot } | Should Throw
        Write-PilotAppDeadline $root $instance
        $original=[IO.File]::ReadAllText($path)
        foreach ($bad in @(
            $original.Replace('pilot-app-deadline-1','pilot-app-deadline-2'),
            $original.Replace($instance,[guid]::NewGuid().ToString('D')),
            $original.Replace($boot,[guid]::NewGuid().ToString('N')),
            $original.Replace($dbBoot,[guid]::NewGuid().ToString('N')),
            $original.Replace($dbBoot,('0'*32)),
            $original.Replace('2800000','02800000'),
            $original.Replace('2800000','2800000.0'),
            $original.Replace('2800000','+2800000'),
            $original.Replace('2800000','1000000'),
            $original.Replace('2800000','2800001'),
            $original.Replace('2800000','9223372036854775808'),
            ($original+"`n"),$original.Replace("`n","`r`n")
        )) {
            [IO.File]::WriteAllText($path,$bad)
            { Read-PilotAppDeadline $root $instance $boot } | Should Throw
        }
    }
    It 'rejects noninteger expired or implausible database readiness before publication' {
        foreach ($bad in @($null,$true,'2800000',2800000.5,1000000L,2800001L)) {
            $script:deadlineReady.deadlineTick=$bad
            { Write-PilotAppDeadline $root $instance } | Should Throw
            Test-Path -LiteralPath $path | Should Be $false
        }
    }
}

Describe 'Machine uptime source' {
    It 'reads a monotonic 64-bit clock from a fresh Windows PowerShell process' {
        $runtime=Join-Path $PSScriptRoot 'HostRuntime.ps1'
        $command=". '$runtime'; "+'$a=Get-PilotUptime; $b=Get-PilotUptime; if ($a -isnot [long] -or $a -lt 0 -or $b -lt $a) { exit 1 }; ''uptime-read'''
        $output=& powershell.exe -NoProfile -Command $command
        $LASTEXITCODE | Should Be 0
        $output | Should Be 'uptime-read'
    }
}
