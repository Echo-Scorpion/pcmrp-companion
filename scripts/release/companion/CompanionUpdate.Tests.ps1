#requires -Version 5.1
# Test the install gates with real local files and locks. Never load the
# registration block, touch a live task/registry, or run a downloaded program.
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
$source = Join-Path $PSScriptRoot 'CompanionUpdate.ps1'
$tokens = $null
$errors = $null
$tree = [Management.Automation.Language.Parser]::ParseFile($source,[ref]$tokens,[ref]$errors)
if ($errors) { throw $errors[0] }
$functions = $tree.EndBlock.Statements | Where-Object { $_ -is [Management.Automation.Language.FunctionDefinitionAst] }
$definitions = ($functions | ForEach-Object { $_.Extent.Text }) -join [Environment]::NewLine

Describe 'Companion automatic updates on a detached workstation' {
    BeforeEach {
        $path = Join-Path (Get-Item TestDrive:\).FullName ([guid]::NewGuid().ToString('N'))
        $root = [IO.Directory]::CreateDirectory($path).FullName
        $cache = [IO.Directory]::CreateDirectory((Join-Path $root 'Updates')).FullName
        $worker = Join-Path $root 'fixture.ps1'
        [IO.File]::WriteAllText($worker,$definitions)
        . $worker
        $generationFile = Join-Path $cache 'installation.id'
        $generation = 'a'*32
        [IO.File]::WriteAllText($generationFile,$generation)
        $channel = 'candidate'
        $feedBase = 'https://fixture.invalid'
        $publisher = 'C'*64
        $statusFile = Join-Path $cache 'status.json'
        $binary = Join-Path $root 'PCMRP-Companion.exe'
        [IO.File]::WriteAllText($binary,'app')
        $setup = Join-Path $root 'fixture-installer'
        [IO.File]::WriteAllText($setup,'image')
        $manifest = [pscustomobject]@{
            version='1.2.4'; installerBytes=5; installerSha256=(Get-FileHash -LiteralPath $setup).Hash
            executableSha256=(Get-FileHash -LiteralPath $binary).Hash
        }
        $target = Join-Path $cache ($manifest.installerSha256+'.exe')
        $fixture = @{
            channel='candidate'; downloads=0; signatures=0; runs=0; exitCode=0
            registered=[pscustomobject]@{ DisplayVersion='1.2.3'; InstallLocation=$root }
        }
        # The signed envelope and thumbprint verifier have their own cryptographic tests.
        function Read-CompanionSignedRelease($Text,$Pin,$Stream) {
            if ($Text -cne 'fixture' -or $Pin -cne $publisher -or $Stream -cne $channel) { throw 'Unexpected manifest' }
            return $manifest
        }
        function Receive-CompanionFile($Uri,$To,$Limit,[switch]$AllowUnpublished) {
            if ($Uri.Host -ne 'fixture.invalid') { throw 'Unexpected host' }
            if ($AllowUnpublished) {
                if ($fixture.offline) { throw 'Private: path or account details' }
                if ($fixture.empty) { return $false }
                [IO.File]::WriteAllText($To,'fixture')
                return $true
            }
            $fixture.downloads++
            [IO.File]::Copy($setup,$To)
            if ($fixture.switch) { $fixture.channel = 'stable' }
            if ($fixture.withdraw) { [IO.File]::WriteAllText($generationFile,'removed') }
        }
        function Assert-CompanionAuthenticode($Image,$Pin) {
            if ($Image -ine $target -or $Pin -cne $publisher -or $fixture.untrusted) { throw 'Publisher refused' }
            $fixture.signatures++
        }
        function Get-ItemProperty($LiteralPath,$Name,$ErrorAction) {
            if ($LiteralPath -eq 'HKCU:\Software\PCMRPCompanion\Updates') {
                return [pscustomobject]@{ Channel=$fixture.channel }
            }
            if ($LiteralPath -ne 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCMRP Companion') {
                throw 'Unexpected registry lookup'
            }
            return $fixture.registered
        }
        function Get-Process($Name,$ErrorAction) {
            if ($fixture.running) { [pscustomobject]@{ Path=$binary } }
        }
        function Start-Process($FilePath,$ArgumentList,$WindowStyle,[switch]$Wait,[switch]$PassThru) {
            if ($FilePath -ine $target -or ($ArgumentList -join ' ') -cne '/S /UPDATE' -or
                !$Wait -or !$PassThru -or $WindowStyle -cne 'Hidden' -or !$fixture.signatures) {
                throw 'Unverified or visible setup'
            }
            if (Open-CompanionExclusiveFile (Join-Path $cache 'activity.lock')) { throw 'Missing activity guard' }
            $fixture.runs++
            $fixture.registered.DisplayVersion = $manifest.version
            [pscustomobject]@{ ExitCode=$fixture.exitCode }
        }
        function Read-Result { [IO.File]::ReadAllText($statusFile) | ConvertFrom-Json }
    }

    It 'keeps both windows open, verifies a cached download again and installs once on the final close' {
        $guard = Join-Path $cache 'activity.lock'
        $one = [IO.File]::Open($guard,'OpenOrCreate','ReadWrite','ReadWrite')
        $two = [IO.File]::Open($guard,'Open','ReadWrite','ReadWrite')
        try {
            Invoke-CompanionUpdate
            $fixture.runs | Should Be 0
            (Read-Result).state | Should BeExactly 'Downloaded; waiting for Companion to close'
            (Read-Result).installationId | Should BeExactly $generation
            (Read-Result).channel | Should BeExactly 'candidate'
            $one.Dispose()
            Invoke-CompanionUpdate
            $fixture.runs | Should Be 0
        } finally { $one.Dispose(); $two.Dispose() }
        Invoke-CompanionUpdate
        (Read-Result).state | Should BeExactly 'Installed'
        (Read-Result).version | Should BeExactly '1.2.4'
        (Read-Result).observedUtc | Should Match 'Z$'
        $fixture.signatures | Should Be 3
        $fixture.downloads | Should Be 1
        $fixture.runs | Should Be 1
        [IO.File]::Exists($target) | Should Be $false
        Invoke-CompanionUpdate
        (Read-Result).state | Should BeExactly 'Current'
        $fixture.runs | Should Be 1
    }
    It 'defaults a missing preference to stable without accepting an unknown channel' {
        $fixture.channel = $null
        Get-CompanionUpdateChannel | Should BeExactly 'stable'
        $fixture.channel = 'candidate'
        Get-CompanionUpdateChannel | Should BeExactly 'candidate'
        $fixture.channel = 'unknown'
        { Get-CompanionUpdateChannel } | Should Throw
    }
    It 'ignores a download when the operator switches channels in flight' {
        $fixture.switch = $true
        Invoke-CompanionUpdate
        $fixture.runs | Should Be 0
        [IO.File]::Exists($statusFile) | Should Be $false
    }
    It 'ignores a withdrawn installation even when another window is open' {
        $fixture.withdraw = $true
        $guard = [IO.File]::Open((Join-Path $cache 'activity.lock'),'OpenOrCreate','ReadWrite','ReadWrite')
        try { Invoke-CompanionUpdate } finally { $guard.Dispose() }
        $fixture.runs | Should Be 0
        [IO.File]::Exists($statusFile) | Should Be $false
    }
    It 'waits for the last process and rejects a substituted installer' {
        $fixture.running = $true
        Invoke-CompanionUpdate
        (Read-Result).state | Should BeExactly 'Downloaded; waiting for Companion to close'
        [IO.File]::WriteAllText($target,'wrong')
        $fixture.running = $false
        $fixture.untrusted = $true
        { Invoke-CompanionUpdate } | Should Throw
        $fixture.downloads | Should Be 2
        $fixture.runs | Should Be 0
        (Read-Result).state | Should BeExactly 'Update check failed'
    }
    It 'retries a partially registered same-version setup only with a verified intent' {
        $fixture.exitCode = 41
        { Invoke-CompanionUpdate } | Should Throw
        $intent = Join-Path $cache 'installing.sha256'
        [IO.File]::ReadAllText($intent) | Should BeExactly $manifest.installerSha256
        $fixture.exitCode = 0
        Invoke-CompanionUpdate
        $fixture.runs | Should Be 2
        [IO.File]::Exists($intent) | Should Be $false
        (Read-Result).state | Should BeExactly 'Installed'
    }
    It 'never downgrades and keeps channel-specific failure details out of status' {
        $fixture.registered.DisplayVersion = '1.2.5'
        Invoke-CompanionUpdate
        (Read-Result).state | Should BeExactly 'Newer version already installed'
        $fixture.empty = $true
        Invoke-CompanionUpdate
        (Read-Result).state | Should BeExactly 'No published release'
        $fixture.offline = $true
        { Invoke-CompanionUpdate } | Should Throw
        (Read-Result).state | Should BeExactly 'Update check failed'
        $fixture.runs | Should Be 0
    }
}


Describe 'Recheck from the last Companion window' {
    BeforeAll {
        # Load just the function. The real process wait, profile and task are never accessed.
        $native = Join-Path $PSScriptRoot '../../../apps/aerial-book-builder/src-tauri/src/request-after-exit.ps1'
        $handoff = [Management.Automation.Language.Parser]::ParseFile($native,[ref]$tokens,[ref]$errors)
        if ($errors) { throw $errors[0] }
        $body = $handoff.EndBlock.Statements | Where-Object { $_.Name -eq 'Request-CompanionTask' }
        . ([scriptblock]::Create($body.Extent.Text))
        # Use registration's actual action, so changes on either side break this test.
        $argumentsFunction = $functions | Where-Object { $_.Name -eq 'Get-CompanionCheckArguments' }
        . ([scriptblock]::Create($argumentsFunction.Extent.Text))
    }
    BeforeEach {
        $root = (Get-Item TestDrive:\).FullName
        $cache = [IO.Directory]::CreateDirectory((Join-Path $root 'Updates')).FullName
        $installation = 'b'*32
        $employee = 'S-1-5-21-1-2-3-2222'
        $exe = Join-Path $root 'PCMRP-Companion.exe'
        $worker = Join-Path $root 'CompanionUpdate.ps1'
        $taskName = 'PCMRP Companion updates '+$employee
        $guard = Join-Path $cache 'activity.lock'
        $marker = Join-Path $cache 'installation.id'
        [IO.File]::WriteAllText($guard,'')
        [IO.File]::WriteAllText($marker,$installation)
        $placeholder = Join-Path $cache 'worker.txt'
        [IO.File]::WriteAllText($placeholder,'inert fixture')
        $hostHash = (Get-FileHash -LiteralPath $placeholder).Hash
        $image = Join-Path $cache ('TaskHost-'+$hostHash+'.exe')
        [IO.File]::Copy($placeholder,$image,$true)
        [IO.File]::WriteAllText($worker,'# inert scheduled worker')
        $scriptHash = (Get-FileHash -LiteralPath $worker).Hash
        $fixture = @{
            starts=0
            registered=[pscustomobject]@{ InstallLocation=$root }
            task=[pscustomobject]@{
                TaskName=$taskName; TaskPath='\'; State='Ready'
                Settings=[pscustomobject]@{Enabled=$true;MultipleInstances=2}
                Principal=[pscustomobject]@{UserId=$employee;RunLevel=0;LogonType=3}
                Actions=@([pscustomobject]@{
                    Execute=$image
                    Arguments=(Get-CompanionCheckArguments $worker)
                })
            }
        }
        function Get-ItemProperty($LiteralPath,$ErrorAction) { return $fixture.registered }
        function Get-ScheduledTask($TaskName,$TaskPath,$ErrorAction) {
            if ($TaskPath -cne '\' -or $TaskName -cne $fixture.task.TaskName) { throw 'Unexpected task' }
            return $fixture.task
        }
        function Start-ScheduledTask($InputObject) {
            if ($InputObject -ne $fixture.task) { throw 'Wrong task' }
            $fixture.starts++
        }
        function Start-Process { throw 'The handoff must never launch a file' }
        function Request-FixtureTask { Request-CompanionTask $cache $exe $installation $employee $hostHash $scriptHash }
    }

    It 'requests the existing user task only after both shared handles close' {
        $one = [IO.File]::Open($guard,'Open','ReadWrite','ReadWrite')
        $two = [IO.File]::Open($guard,'Open','ReadWrite','ReadWrite')
        try {
            Request-FixtureTask
            $one.Dispose()
            Request-FixtureTask
            $fixture.starts | Should Be 0
        } finally { $one.Dispose(); $two.Dispose() }
        Request-FixtureTask
        $fixture.starts | Should Be 1
    }
    It 'leaves other enrollments, moved installations and pending setup alone' {
        [IO.File]::WriteAllText($marker,'removed')
        Request-FixtureTask
        [IO.File]::WriteAllText($marker,$installation)
        $fixture.registered.InstallLocation = Join-Path $root 'another'
        Request-FixtureTask
        $fixture.registered.InstallLocation = $root
        $lock = [IO.File]::Open($guard,'Open','ReadWrite','None')
        try { Request-FixtureTask } finally { $lock.Dispose() }
        $fixture.starts | Should Be 0
    }
    It 'does not start a foreign, elevated, disabled or changed action' {
        $fixture.task.Principal.UserId = 'S-1-5-21-1-2-3-4444'
        Request-FixtureTask
        $fixture.task.Principal.UserId = $employee
        $fixture.task.Principal.RunLevel = 1
        Request-FixtureTask
        $fixture.task.Principal.RunLevel = 0
        $fixture.task.Settings.Enabled = $false
        Request-FixtureTask
        $fixture.task.Settings.Enabled = $true
        $original = $fixture.task.Actions[0].Execute
        $fixture.task.Actions[0].Execute = Join-Path $root 'different.exe'
        Request-FixtureTask
        $fixture.task.Actions[0].Execute = $original
        $fixture.task.Actions[0].Arguments += ' extra'
        Request-FixtureTask
        $fixture.starts | Should Be 0
    }
    It 'does not request the task when the cached task host is damaged or missing' {
        [IO.File]::WriteAllText($image,'damaged')
        Request-FixtureTask
        $fixture.task.Actions[0].Execute = Join-Path $cache ('TaskHost-'+('A'*64)+'.exe')
        Request-FixtureTask
        $fixture.starts | Should Be 0
    }
    It 'requires both files from the closing release, even when another host matches its own name' {
        [IO.File]::WriteAllText($placeholder,'an older build')
        $other = Join-Path $cache ('TaskHost-'+(Get-FileHash -LiteralPath $placeholder).Hash+'.exe')
        [IO.File]::Copy($placeholder,$other,$true)
        $fixture.task.Actions[0].Execute = $other
        Request-FixtureTask
        $fixture.task.Actions[0].Execute = $image
        [IO.File]::WriteAllText($worker,'# stale worker')
        Request-FixtureTask
        $fixture.starts | Should Be 0
    }
}
