# Windows PowerShell 5.1 / Pester 3+. OS mutations are mocked throughout.
$sourcePath = Join-Path $PSScriptRoot '..\Test-PilotFirewall.ps1'
$tokens = $null
$parseErrors = $null
$sourceAst = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path $sourcePath), [ref]$tokens, [ref]$parseErrors)
foreach ($function in $sourceAst.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]}, $true)) {
    . ([scriptblock]::Create($function.Extent.Text))
}
$profileNames = @('Domain','Private','Public')

Describe 'Firewall trial guards' {
    It 'parses in Windows PowerShell' { @($parseErrors).Count | Should Be 0 }
    It 'refuses real execution without local elevation before any changes' {
        $principal = [Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
        if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run the tests unelevated.' }
        # Keep the preflight path inside Pester's sandbox even in a minimal test environment.
        $previousProgramData = $env:ProgramData
        try {
            $env:ProgramData = $TestDrive
            { & $sourcePath -Mode Trial } | Should Throw 'as Administrator inside the VM'
            Test-Path (Join-Path $TestDrive 'PCMRPFirewallTrial') | Should Be $false
        } finally {
            $env:ProgramData = $previousProgramData
        }
    }
}

Describe 'VM preflight with no enabled block rules' {
    BeforeEach {
        $script:ExpectedAddress = [ipaddress]'192.0.2.98'
        $script:DatabaseRuleName = 'fixture-database-rule'
        $script:DatabaseRemoteScope = '192.0.2.0/24'
        $script:fixtureRules = @([pscustomobject]@{Enabled='True';Action='Allow'}, [pscustomobject]@{Enabled='False';Action='Block'})
        Mock Get-NetIPAddress { [pscustomobject]@{IPAddress='192.0.2.98';InterfaceIndex=10} }
        Mock Get-NetConnectionProfile { [pscustomobject]@{InterfaceIndex=10;NetworkCategory='Public'} }
        Mock Read-ProfileState { @('Domain','Private','Public') | ForEach-Object { [pscustomobject]@{
            Name=$_;Enabled='False';DefaultInboundAction='Block';DefaultOutboundAction='Allow';AllowInboundRules='True';AllowLocalFirewallRules='True'
        } } }
        Mock Get-Service { if ($Name -ne 'sshd') { [pscustomobject]@{Status='Running'} } }
        Mock Get-NetFirewallRule {
            if ($Enabled -and $Action) {
                $matched = @($script:fixtureRules | Where-Object { $_.Enabled -eq [string]$Enabled -and $_.Action -eq [string]$Action })
                if (-not $matched.Count) {
                    throw [Management.Automation.ErrorRecord]::new([Exception]::new('No matching MSFT_NetFirewallRule objects found by CIM query'), 'CmdletizationQuery_NotFound', [Management.Automation.ErrorCategory]::ObjectNotFound, $null)
                }
                return $matched
            }
            return $script:fixtureRules
        }
        Mock Get-ItemPropertyValue { 3389 }
        Mock Assert-AllowRule {}
    }
    It 'accepts the reported no-match state and continues checking all critical allow rules' {
        Assert-TrialPreconditions
        Assert-MockCalled Assert-AllowRule -Exactly -Times 6 -Scope It
    }
    It 'still refuses an actual enabled block rule' {
        $script:fixtureRules += [pscustomobject]@{Enabled='True';Action='Block'}
        { Assert-TrialPreconditions } | Should Throw 'Enabled block rules now exist'
        Assert-MockCalled Assert-AllowRule -Exactly -Times 0 -Scope It
    }
    It 'still stops on a firewall read failure' {
        Mock Get-NetFirewallRule { throw 'Firewall enumeration denied' }
        { Assert-TrialPreconditions } | Should Throw 'Firewall enumeration denied'
        Assert-MockCalled Assert-AllowRule -Exactly -Times 0 -Scope It
    }
}

Describe 'Restoration of every original profile' {
    BeforeEach {
        Mock Set-NetFirewallProfile {}
        Mock Set-NetFirewallProfile {} -ParameterFilter { $Name -eq 'Domain' }
        Mock Get-NetFirewallProfile { @('Domain','Private','Public') | ForEach-Object { [pscustomobject]@{Name=$_;Enabled='False'} } }
    }
    It 'restores each profile independently and verifies effective and persistent state' {
        Restore-Profiles
        Assert-MockCalled Set-NetFirewallProfile -Exactly -Times 3 -Scope It -ParameterFilter { $Enabled -eq 'False' -and $PolicyStore -eq 'PersistentStore' }
        Assert-MockCalled Get-NetFirewallProfile -Exactly -Times 1 -Scope It -ParameterFilter { $PolicyStore -eq 'ActiveStore' }
        Assert-MockCalled Get-NetFirewallProfile -Exactly -Times 1 -Scope It -ParameterFilter { $PolicyStore -eq 'PersistentStore' }
    }
    It 'continues restoration after a single profile fails' {
        Mock Set-NetFirewallProfile { throw 'Domain write failed' } -ParameterFilter { $Name -eq 'Domain' }
        { Restore-Profiles } | Should Throw 'Domain write failed'
        Assert-MockCalled Set-NetFirewallProfile -Exactly -Times 1 -Scope It -ParameterFilter { $Name -eq 'Private' }
        Assert-MockCalled Set-NetFirewallProfile -Exactly -Times 1 -Scope It -ParameterFilter { $Name -eq 'Public' }
    }
    It 'does not report successful restoration when policy remains enabled' {
        Mock Get-NetFirewallProfile { @('Domain','Private','Public') | ForEach-Object { [pscustomobject]@{Name=$_;Enabled='True'} } }
        { Restore-Profiles } | Should Throw 'does not show all three profiles disabled'
    }
    It 'rejects an incomplete profile inventory' {
        Mock Get-NetFirewallProfile { [pscustomobject]@{Name='Public';Enabled='False'} }
        { Read-ProfileState } | Should Throw 'all three'
    }
}

Describe 'Activation requires a live independent rollback' {
    BeforeEach {
        $script:state = [pscustomobject]@{token='test-token';taskName='test-task';deadlineUtc=[datetime]::UtcNow.AddMinutes(5).ToString('o')}
        $script:readyPath = Join-Path $TestDrive 'ready.json'
        $script:restoredPath = Join-Path $TestDrive 'restored.json'
        $script:cancelPath = Join-Path $TestDrive 'restore.requested'
        $script:lockPath = Join-Path $TestDrive 'activation.lock'
        [ordered]@{token='test-token';identitySid='S-1-5-18';result='SYSTEM restoration verified'} | ConvertTo-Json | Set-Content -LiteralPath $readyPath
        if (Test-Path -LiteralPath $restoredPath) { Remove-Item -LiteralPath $restoredPath }
        if (Test-Path -LiteralPath $cancelPath) { Remove-Item -LiteralPath $cancelPath }
        Mock Get-ScheduledTask { [pscustomobject]@{State='Running'} }
        Mock Assert-TrialPreconditions {}
        Mock Set-NetFirewallProfile {}
        Mock Read-ProfileState { @('Domain','Private','Public') | ForEach-Object { [pscustomobject]@{Name=$_;Enabled='True'} } }
    }
    It 'activates only after a matching SYSTEM receipt and running task' {
        Enable-VerifiedTrial
        Assert-MockCalled Set-NetFirewallProfile -Exactly -Times 1 -Scope It -ParameterFilter { $Enabled -eq 'True' }
    }
    It 'refuses an exited watchdog without enabling anything' {
        Mock Get-ScheduledTask { [pscustomobject]@{State='Ready'} }
        { Enable-VerifiedTrial } | Should Throw 'independent rollback'
        Assert-MockCalled Set-NetFirewallProfile -Exactly -Times 0 -Scope It
    }
    It 'rejects a receipt from a different task' {
        [ordered]@{token='other';identitySid='S-1-5-18';result='SYSTEM restoration verified'} | ConvertTo-Json | Set-Content -LiteralPath $readyPath
        { Enable-VerifiedTrial } | Should Throw 'independent rollback'
        Assert-MockCalled Set-NetFirewallProfile -Exactly -Times 0 -Scope It
    }
    It 'rejects a receipt from a non-SYSTEM account' {
        [ordered]@{token='test-token';identitySid='S-1-5-21-1-2-3-1001';result='SYSTEM restoration verified'} | ConvertTo-Json | Set-Content -LiteralPath $readyPath
        { Enable-VerifiedTrial } | Should Throw 'independent rollback'
        Assert-MockCalled Set-NetFirewallProfile -Exactly -Times 0 -Scope It
    }
    It 'refuses activation if rule inspection consumes the safe window' {
        Mock Assert-TrialPreconditions { $script:state.deadlineUtc=[datetime]::UtcNow.AddMinutes(3).ToString('o') }
        { Enable-VerifiedTrial } | Should Throw 'independent rollback'
        Assert-MockCalled Set-NetFirewallProfile -Exactly -Times 0 -Scope It
    }
    It 'refuses activation after a manual or automatic restoration' {
        'restored' | Set-Content -LiteralPath $restoredPath
        { Enable-VerifiedTrial } | Should Throw 'independent rollback'
        Assert-MockCalled Set-NetFirewallProfile -Exactly -Times 0 -Scope It
    }
    It 'reports incomplete activation rather than success' {
        Mock Read-ProfileState { @('Domain','Private','Public') | ForEach-Object { [pscustomobject]@{Name=$_;Enabled='False'} } }
        { Enable-VerifiedTrial } | Should Throw 'did not activate'
    }
    It 'keeps independent recovery active across a paused activation without controller cleanup' {
        $script:profileEnabled = $false
        $script:recoveryRetiredEarly = $null
        Mock Restore-Profiles { $script:profileEnabled = $false }
        Mock Write-TrialReceipt { 'restored' | Set-Content -LiteralPath $restoredPath }
        Mock Read-ProfileState { @('Domain','Private','Public') | ForEach-Object { [pscustomobject]@{Name=$_;Enabled=[string]$script:profileEnabled} } }
        Mock Set-NetFirewallProfile {
            # Pause the enabling write, run a concurrent restoration attempt, then release it.
            [IO.File]::WriteAllText($cancelPath, 'Restoration requested')
            $script:recoveryRetiredEarly = Try-CompleteRestoration
            $script:profileEnabled = $true
        }
        { Enable-VerifiedTrial } | Should Throw 'did not activate'
        # Deliberately omit the controller catch; only the independent recovery gets to run.
        $script:recoveryRetiredEarly | Should Be $false
        (Test-Path -LiteralPath $restoredPath) | Should Be $false
        $script:profileEnabled | Should Be $true
        (Try-CompleteRestoration) | Should Be $true
        $script:profileEnabled | Should Be $false
        (Test-Path -LiteralPath $restoredPath) | Should Be $true
        { Enable-VerifiedTrial } | Should Throw 'independent rollback'
        Assert-MockCalled Set-NetFirewallProfile -Exactly -Times 1 -Scope It
    }
}

Describe 'Existing rule verification' {
    # Pester 3 cannot bind a PSCustomObject fixture to the real CIM pipeline type.
    # These selector stubs preserve pipeline flow and keep all CIM reads mocked.
    foreach ($selector in @('Get-NetFirewallPortFilter','Get-NetFirewallAddressFilter','Get-NetFirewallApplicationFilter',
        'Get-NetFirewallServiceFilter','Get-NetFirewallInterfaceFilter','Get-NetFirewallInterfaceTypeFilter','Get-NetFirewallSecurityFilter')) {
        Set-Item -Path ('Function:' + $selector) -Value { [CmdletBinding()]param([Parameter(ValueFromPipeline)]$Rule) process {} }
    }
    BeforeEach {
        Mock Get-NetFirewallRule { [pscustomobject]@{Enabled='True';Direction='Inbound';Action='Allow';Profile='Domain, Private, Public'} }
        Mock Get-NetFirewallPortFilter { [pscustomobject]@{Protocol='TCP';LocalPort=@('3389');RemotePort=@('Any')} }
        Mock Get-NetFirewallAddressFilter { [pscustomobject]@{LocalAddress=@('Any');RemoteAddress=@('Any')} }
        Mock Get-NetFirewallApplicationFilter { [pscustomobject]@{Program='%WINDIR%\System32\svchost.exe';Package=$null} }
        Mock Get-NetFirewallServiceFilter { [pscustomobject]@{Service='termservice'} }
        Mock Get-NetFirewallInterfaceFilter { [pscustomobject]@{InterfaceAlias=@('Any')} }
        Mock Get-NetFirewallInterfaceTypeFilter { [pscustomobject]@{InterfaceType='Any'} }
        Mock Get-NetFirewallSecurityFilter { [pscustomobject]@{Authentication='NotRequired';Encryption='NotRequired';OverrideBlockRules=$false;LocalUser='Any';RemoteUser='Any';RemoteMachine='Any'} }
    }
    It 'accepts the complete existing RDP exception including a boolean override field' {
        Assert-AllowRule 'rdp' 3389 'TCP' (Join-Path $env:WINDIR 'System32\svchost.exe') 'termservice' 'Any'
    }
    It 'rejects rules that apply to Private only' {
        Mock Get-NetFirewallRule { [pscustomobject]@{Enabled='True';Direction='Inbound';Action='Allow';Profile='Private'} }
        { Assert-AllowRule 'rdp' 3389 'TCP' (Join-Path $env:WINDIR 'System32\svchost.exe') 'termservice' 'Any' } | Should Throw 'differs'
    }
    It 'rejects another executable with the same filename' {
        Mock Get-NetFirewallApplicationFilter { [pscustomobject]@{Program='C:\other\svchost.exe';Package=$null} }
        { Assert-AllowRule 'rdp' 3389 'TCP' (Join-Path $env:WINDIR 'System32\svchost.exe') 'termservice' 'Any' } | Should Throw 'differs'
    }
    It 'rejects a newly restricted remote address' {
        Mock Get-NetFirewallAddressFilter { [pscustomobject]@{LocalAddress=@('Any');RemoteAddress=@('192.0.2.1')} }
        { Assert-AllowRule 'rdp' 3389 'TCP' (Join-Path $env:WINDIR 'System32\svchost.exe') 'termservice' 'Any' } | Should Throw 'differs'
    }
}
