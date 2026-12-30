# Launcher routing only; all machine operations are substituted.
$sources=Split-Path $PSScriptRoot -Parent
$tokens=$null; $errors=$null
foreach ($relative in @('HostPackage.ps1','HostSecurity.ps1','PilotLauncher.ps1','update/PayloadUpdate.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $sources $relative),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Update launcher source syntax failed.' }
    foreach ($function in $ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]},$true)) {
        . ([scriptblock]::Create($function.Extent.Text))
    }
}
Describe 'Stopped-payload update launcher boundaries' {
    BeforeEach {
        $base=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $script:updateContent=Join-Path $base 'content'
        New-Item -ItemType Directory -Path $script:updateContent -Force | Out-Null
        foreach ($name in @('HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','Set-UpPilotHost.ps1')) {
            [IO.File]::WriteAllText((Join-Path $script:updateContent $name),'# inert fixture')
        }
        $pins=@{archiveSha256=('A'*64);archiveBytes=100;controls=@{}}
        foreach ($name in Get-PilotControlNames) { $pins.controls[$name]='B'*64 }
        $script:updateLocations=@{root=(Join-Path $base 'root');packages=(Join-Path $base 'packages')}
        $script:updateEvents=@(); $script:updateFailure=''
        $script:updateLock=[pscustomobject]@{}
        $script:updateLock | Add-Member ScriptMethod Dispose { $script:updateEvents+='dispose' }
        Mock Get-PilotHostLocations { $script:updateLocations }
        Mock Assert-PilotAdministrator { $script:updateEvents+='administrator'; if ($script:updateFailure -eq 'administrator') { throw 'administrator required' } }
        Mock Assert-PilotAssignedAddress { $script:updateEvents+='address' }
        Mock New-PilotStage { $script:updateEvents+='stage' }
        Mock Read-PilotStage { $script:updateEvents+=('read-'+$VerifyPayload); if ($script:updateFailure -eq 'stage') { throw 'stage invalid' }; return $script:updateContent }
        Mock Open-PilotOperationLock { $script:updateEvents+='lock'; return $script:updateLock }
        Mock Update-PilotPayload { $script:updateEvents+='apply'; if ($script:updateFailure -eq 'apply') { throw 'update failed' }; return @{operationSucceeded=$true} }
        Mock Restore-PilotUpdate { $script:updateEvents+='rollback'; return $true }
    }
    It 'verifies the full new package before taking the operation lock and applying' {
        (Invoke-PilotUpdateLauncher 'Apply' '192.0.2.10' 'fixture.zip' $pins ('C'*64)).operationSucceeded | Should Be $true
        ($script:updateEvents -join ',') | Should Be 'administrator,address,stage,read-True,lock,apply,dispose'
    }
    It 'keeps rollback independent of new payload health and current network assignment' {
        (Invoke-PilotUpdateLauncher 'Rollback' '192.0.2.10' 'fixture.zip' $pins ('C'*64)).rollbackVerified | Should Be $true
        ($script:updateEvents -join ',') | Should Be 'administrator,read-False,lock,rollback,dispose'
    }
    It 'does not stage or mutate without an administrator' {
        $script:updateFailure='administrator'
        { Invoke-PilotUpdateLauncher 'Apply' '192.0.2.10' 'fixture.zip' $pins ('C'*64) } | Should Throw 'administrator required'
        ($script:updateEvents -join ',') | Should Be 'administrator'
    }
    It 'does not enter the mutation boundary after stage verification fails' {
        $script:updateFailure='stage'
        { Invoke-PilotUpdateLauncher 'Apply' '192.0.2.10' 'fixture.zip' $pins ('C'*64) } | Should Throw 'stage invalid'
        ($script:updateEvents -join ',') | Should Be 'administrator,address,stage,read-True'
    }
    It 'releases the mutation lock when an update fails' {
        $script:updateFailure='apply'
        { Invoke-PilotUpdateLauncher 'Apply' '192.0.2.10' 'fixture.zip' $pins ('C'*64) } | Should Throw 'update failed'
        $script:updateEvents[-1] | Should Be 'dispose'
    }
}
