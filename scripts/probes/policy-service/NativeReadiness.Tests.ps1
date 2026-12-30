# Actual native supervisor/child, with SCM identity supplied by a fixture.
# No Windows service, IIS endpoint, database or firewall is installed or changed.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostRuntime.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Native readiness fixture syntax failed.' }
    foreach ($function in $ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]},$true)) {
        . ([scriptblock]::Create($function.Extent.Text))
    }
}
$nativeFixture=Join-Path $PSScriptRoot 'service-tests/bin/Release/net481/Pcmrp.PilotServiceTests.exe'

Describe 'Installer admission of actual native supervisor readiness' {
    It 'admits the live app record and rejects its terminal record after verified native cleanup' -Skip:(-not (Test-Path -LiteralPath $nativeFixture)) {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $instance=[guid]::NewGuid().ToString('D'); $boot=[guid]::NewGuid().ToString('N')
        foreach ($name in @('runtime/temp','database-runtime','admin','backend','site')) { New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null }
        foreach ($name in @('admin/cluster.id','backend/instance.id')) { [IO.File]::WriteAllText((Join-Path $root $name),$instance) }
        [IO.File]::WriteAllText((Join-Path $root 'synthetic.marker'),'owned fixture')
        [IO.File]::WriteAllText((Join-Path $root 'runtime/boot.id'),$boot)
        $dbBoot=[guid]::NewGuid().ToString('N')
        [IO.File]::WriteAllText((Join-Path $root 'database-runtime/boot.id'),$dbBoot)
        [IO.File]::WriteAllText((Join-Path $root 'runtime/deadline.txt'),(@('pilot-app-deadline-1',$instance,$boot,$dbBoot,((Get-PilotUptime)+1800000).ToString([Globalization.CultureInfo]::InvariantCulture)) -join "`n"))
        [IO.File]::WriteAllText((Join-Path $root 'site/audience.txt'),('urn:pcmrp:policy:'+$instance.Replace('-','')))
        $script:nativeServiceRoot=$root
        Mock Get-CimInstance {
            @{Name='PCMRPPolicyPilot';PathName=('"'+(Join-Path $script:nativeServiceRoot 'service/Pcmrp.PilotService.exe')+'"');StartName='NT SERVICE\PCMRPPolicyPilot';State='Running';StartMode='Manual'}
        }
        $process=[Diagnostics.Process]::new()
        $process.StartInfo.FileName=$nativeFixture
        # Each path is an ordinary generated directory, with no quotes or final
        # separator. The child argument is one quoted argument to the owner.
        $process.StartInfo.Arguments='runtime "'+$root+'" "'+$nativeFixture+'" "child \"'+$root+'\""'
        $process.StartInfo.WorkingDirectory=$root
        $process.StartInfo.UseShellExecute=$false
        $process.StartInfo.CreateNoWindow=$true
        $process.StartInfo.RedirectStandardError=$true
        $receipt=Join-Path $root 'runtime/supervisor.json'
        $started=$false
        try {
            $started=$process.Start()
            $started | Should Be $true
            $watch=[Diagnostics.Stopwatch]::StartNew()
            while (-not (Test-Path -LiteralPath $receipt) -and -not $process.HasExited -and $watch.Elapsed.TotalSeconds -lt 10) { Start-Sleep -Milliseconds 20 }
            if ($process.HasExited) { throw ('Native fixture exited: '+$process.StandardError.ReadToEnd()) }
            (Read-PilotRuntimeJson $receipt).phase | Should Be 'running'
            (Read-PilotReady $root 'app' $instance ('A'*64)).boot_id | Should Be ([guid]$boot).ToString('D')
        } finally {
            try {
                if ($started) {
                    [IO.File]::WriteAllText((Join-Path $root 'runtime/stop.request'),'stop')
                    if (-not $process.WaitForExit(5000)) {
                        # Killing this fixture owner closes its retained kill-on-close
                        # Job. No machine-wide process search or termination occurs.
                        $process.Kill(); $null=$process.WaitForExit(5000)
                        throw 'Native fixture failed its bounded graceful cleanup.'
                    }
                    $process.ExitCode | Should Be 0
                    $terminal=Read-PilotRuntimeJson $receipt
                    $terminal.phase | Should Be 'stopped'
                    $terminal.jobEmpty | Should Be $true
                    $terminal.forcedStop | Should Be $false
                }
            } finally { $process.Dispose() }
        }
        { Read-PilotReady $root 'app' $instance ('A'*64) } | Should Throw
    }
}
