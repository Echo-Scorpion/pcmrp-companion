# Installer/native command boundary. Processes and SCM are mocked; fixtures are
# confined to TestDrive and never register or control a Windows service.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostRuntime.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot command syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Owned installer command completion' {
    BeforeEach {
        $script:commandRoot=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $script:commandInstance=[guid]::NewGuid().ToString('D')
        foreach ($directory in @('admin','setup-host')) { New-Item -ItemType Directory -Path (Join-Path $script:commandRoot $directory) -Force | Out-Null }
        [IO.File]::WriteAllText((Join-Path $script:commandRoot 'admin/cluster.id'),$script:commandInstance)
        $executable=Join-Path $script:commandRoot 'setup-host/Pcmrp.PilotSetup.exe'
        [IO.File]::WriteAllBytes($executable,[byte[]]@(1,2,3))
        $setupHash=(Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash
        $script:commandResultChange=@{}
        $script:missingReceipt=$false
        $script:corruptOperation=$false
        $script:commandProcess=[pscustomobject]@{StartInfo=[Diagnostics.ProcessStartInfo]::new();ExitCode=0;Timeout=$false;UnverifiedExit=$false;Killed=$false;Disposed=$false;Started=$false}
        $script:commandProcess | Add-Member ScriptMethod Start {
            $this.Started=$true
            if ($script:missingReceipt) { return $true }
            $arguments=$this.StartInfo.Arguments
            $operation=[regex]::Match($arguments,'--operation ([A-Za-z]+)').Groups[1].Value
            $request=[regex]::Match($arguments,'--request ([a-f0-9]{32})').Groups[1].Value
            $prefix=if ($request) { Join-Path $script:commandRoot ('admin/operations/'+$request+'/setup') } else { Join-Path $script:commandRoot ('admin/'+$operation.ToLowerInvariant()) }
            New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($prefix)) -Force | Out-Null
            $claim=if ($operation -eq 'Prepare') { 'pilot-cluster-prepare-1' } else { $script:commandInstance }
            [IO.File]::WriteAllText(($prefix+'.launch'),$claim)
            $result=@{schema='pilot-setup-result-1';synthetic=$true;instanceId=$script:commandInstance;operation=$operation;exitCode=0;jobEmpty=$true;forcedStop=$false;observedAtUtc='2026-10-01T17:00:00.0000000Z'}
            if ($request) {
                $operationPath=Join-Path ([IO.Path]::GetDirectoryName($prefix)) 'operation.json'
                [IO.File]::WriteAllText($operationPath,'{"synthetic":true}')
                $result.schema='pilot-setup-result-2'; $result.requestId=$request
                $result.operationSha256=(Get-FileHash -LiteralPath $operationPath -Algorithm SHA256).Hash
                if ($script:corruptOperation) { [IO.File]::WriteAllText($operationPath,'changed') }
            }
            foreach ($key in $script:commandResultChange.Keys) { $result[$key]=$script:commandResultChange[$key] }
            Write-PilotNewJson ($prefix+'.result.json') $result
            return $true
        }
        $script:commandProcess | Add-Member ScriptMethod WaitForExit { param($milliseconds) return (-not $this.Timeout -or ($this.Killed -and -not $this.UnverifiedExit)) }
        $script:commandProcess | Add-Member ScriptMethod Kill { $this.Killed=$true }
        $script:commandProcess | Add-Member ScriptMethod Dispose { $this.Disposed=$true }
        Mock New-PilotSetupProcess { $script:commandProcess }
        Mock Get-PilotOwnedService { [pscustomobject]@{State='Stopped';StartMode='Disabled'} }
        Mock Read-PilotReady { @{port=18447} }
        Mock Read-PilotCleanup { @{jobEmpty=$true} }
        Mock Read-PilotBoot { 'd'*32 }
        Mock Read-PilotAppDeadline { 1000000L }
    }
    It 'launches only the pinned setup entry with fixed arguments and a hidden window' {
        (Invoke-PilotSetup $script:commandRoot 'Initialize' $script:commandInstance $setupHash '').operation | Should Be 'Initialize'
        $script:commandProcess.StartInfo.Arguments | Should Be ('--root "'+$script:commandRoot+'" --operation Initialize')
        $script:commandProcess.StartInfo.UseShellExecute | Should Be $false
        $script:commandProcess.StartInfo.CreateNoWindow | Should Be $true
        $script:commandProcess.Disposed | Should Be $true
    }
    It 'corroborates a new request result and the prepared instance' {
        $result=Invoke-PilotSetup $script:commandRoot 'Prepare' '' $setupHash 'S-1-5-21-1-2-3-1001'
        $result.instanceId | Should Be $script:commandInstance
        $result.requestId.Length | Should Be 32
        $result.operationSha256.Length | Should Be 64
    }
    It 'forwards a second fixed Windows person only to the initial preparation' {
        $admin='S-1-5-21-1-2-3-1001'; $stockroom='S-1-5-21-1-2-3-1002'
        $result=Invoke-PilotSetup $script:commandRoot 'Prepare' '' $setupHash $admin -StockroomSid $stockroom
        $script:commandProcess.StartInfo.Arguments | Should Be ('--root "'+$script:commandRoot+'" --operation Prepare --request '+$result.requestId+' --allowed-sid '+$admin+' --stockroom-sid '+$stockroom)
    }
    It 'rejects invalid, identical or late stockroom selection before native setup' {
        $admin='S-1-5-21-1-2-3-1001'
        foreach ($sid in @($admin,'S-1-5-18','S-1-5-21-1-2-3-01002','S-1-5-21-1-2-3-1002 --role Operator')) {
            { Invoke-PilotSetup $script:commandRoot 'Prepare' '' $setupHash $admin -StockroomSid $sid } | Should Throw
        }
        { Invoke-PilotSetup $script:commandRoot 'Initialize' $script:commandInstance $setupHash '' -StockroomSid $admin } | Should Throw
        $script:commandProcess.Started | Should Be $false
    }
    It 'rejects changed executable bytes before starting' {
        { Invoke-PilotSetup $script:commandRoot 'Initialize' $script:commandInstance ('A'*64) '' } | Should Throw 'reviewed package'
        $script:commandProcess.Started | Should Be $false
    }
    It 'launches an explicit principal CAS under the same bounded native owner' {
        $result=Invoke-PilotSetup $script:commandRoot 'ChangePrincipal' $script:commandInstance $setupHash '' '5' 'Operator' 'false' ('B'*64)
        $result.operation | Should Be 'ChangePrincipal'
        $script:commandProcess.StartInfo.Arguments | Should Match '--operation ChangePrincipal --request [a-f0-9]{32} --expected-revision 5 --role Operator --enabled false$'
        Assert-MockCalled Read-PilotReady -Scope It -Exactly 1 -ParameterFilter { $Profile -ceq 'app' -and $CertificateSha256 -ceq ('B'*64) }
    }
    It 'rejects change values before launching any process and identifies uncertain requests' {
        { Invoke-PilotSetup $script:commandRoot 'ChangePrincipal' $script:commandInstance $setupHash '' '01' 'Operator' 'true' ('B'*64) } | Should Throw 'exact revision'
        $script:commandProcess.Started | Should Be $false
        $script:commandProcess.Timeout=$true
        { Invoke-PilotSetup $script:commandRoot 'ReadPrincipal' $script:commandInstance $setupHash '' '' '' '' ('B'*64) } | Should Throw 'read the current principal'
        $script:commandProcess.Killed | Should Be $true
    }
    It 'retains the exact request identity when native success lacks valid completion evidence' {
        foreach ($fault in @('missing','mismatched','altered')) {
            $script:missingReceipt=$fault -eq 'missing'
            $script:commandResultChange=if ($fault -eq 'mismatched') { @{instanceId=([guid]::NewGuid().ToString('D'))} } else { @{} }
            $script:corruptOperation=$fault -eq 'altered'
            $message=''
            try { $null=Invoke-PilotSetup $script:commandRoot 'ChangePrincipal' $script:commandInstance $setupHash '' '1' 'Operator' 'true' ('B'*64) }
            catch { $message=$_.Exception.Message }
            $request=[regex]::Match($script:commandProcess.StartInfo.Arguments,'--request ([a-f0-9]{32})').Groups[1].Value
            $request.Length | Should Be 32
            $message | Should Match $request
            $message | Should Match 'read the current principal before any new change'
        }
    }
    It 'does not repeat a one-time initialization claim' {
        [IO.File]::WriteAllText((Join-Path $script:commandRoot 'admin/initialize.launch'),$script:commandInstance)
        { Invoke-PilotSetup $script:commandRoot 'Initialize' $script:commandInstance $setupHash '' } | Should Throw 'already attempted'
        $script:commandProcess.Started | Should Be $false
    }
    It 'requires stopped services and a ready owned database only for the selected operations' {
        Mock Get-PilotOwnedService { [pscustomobject]@{State='Running';StartMode='Manual'} }
        { Invoke-PilotSetup $script:commandRoot 'PrepareDatabaseBoot' $script:commandInstance $setupHash '' } | Should Throw 'stopped and disabled'
        $script:commandProcess.Started | Should Be $false
    }
    It 'requires application cleanup before explicit Report recovery' {
        Mock Read-PilotCleanup { throw 'missing terminal evidence' }
        { Invoke-PilotSetup $script:commandRoot 'RecoverReport' $script:commandInstance $setupHash '' } | Should Throw 'terminal evidence'
        $script:commandProcess.Started | Should Be $false
        Assert-MockCalled Read-PilotReady -Scope It -Exactly 1 -ParameterFilter { $Profile -eq 'database' }
    }
    It 'rejects successful process exit without completion evidence' {
        $script:missingReceipt=$true
        { Invoke-PilotSetup $script:commandRoot 'Initialize' $script:commandInstance $setupHash '' } | Should Throw
    }
    It 'rejects a receipt for another instance or an unverified Job' {
        $script:commandResultChange=@{instanceId=[guid]::NewGuid().ToString('D');jobEmpty=$false}
        { Invoke-PilotSetup $script:commandRoot 'PrepareAppBoot' $script:commandInstance $setupHash '' } | Should Throw 'owned invocation'
    }
    It 'rejects an altered child result even when the native process exits successfully' {
        $script:corruptOperation=$true
        { Invoke-PilotSetup $script:commandRoot 'PrepareDatabaseBoot' $script:commandInstance $setupHash '' } | Should Throw 'native receipt'
    }
    It 'kills only the held preparation owner on timeout without accepting a receipt' {
        $script:commandProcess.Timeout=$true
        { Invoke-PilotSetup $script:commandRoot 'Initialize' $script:commandInstance $setupHash '' } | Should Throw 'timed out'
        $script:commandProcess.Killed | Should Be $true
        $script:commandProcess.Disposed | Should Be $true
    }
    It 'retains unverified exit as a failure and disposes its process handle' {
        $script:commandProcess.Timeout=$true; $script:commandProcess.UnverifiedExit=$true
        { Invoke-PilotSetup $script:commandRoot 'Initialize' $script:commandInstance $setupHash '' } | Should Throw 'exit remains unverified'
        $script:commandProcess.Disposed | Should Be $true
    }
}
