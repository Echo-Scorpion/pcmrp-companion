# New synthetic roots; service and permission mutation boundaries substituted.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
. (Join-Path $PSScriptRoot 'HostRuntime.ps1')
. (Join-Path $PSScriptRoot 'HostSetup.ps1')

Describe 'Companion initialization permission handback' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path (Join-Path $root 'admin') -Force | Out-Null
        $enrollment=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}
        $script:events=@(); $script:failure=''
        Mock Assert-CompanionSetupState { $script:events+='admit'; if ($script:failure -eq 'admit') { throw 'Service unavailable' } }
        Mock Get-PilotSetupUserSid { 'S-1-5-21-1-2-3-1001' }
        Mock Set-PilotTreeAccess { $script:events+='grant'; if ($script:failure -eq 'grant') { throw 'Partial permissions' } }
        Mock Invoke-CompanionSetup {
            $script:events+='initialize'
            if ($script:failure -eq 'initialize') { throw 'Unverified native cleanup' }
            return @{requestId='a'*32}
        }
        Mock Restore-PilotInitializationAccess { $script:events+='restore'; if ($script:failure -eq 'restore') { throw 'Unverified permission handback' } }
    }
    It 'binds all selected identities and returns native completion only after handback' {
        $result=Initialize-CompanionDatabase $root $enrollment ('A'*64)
        $result.requestId | Should Be ('a'*32)
        $script:events | Should Be @('admit','grant','initialize','restore')
        $record=Read-PilotJson (Join-Path $root 'admin/initialization-access.complete.json')
        $record.schema | Should Be 'companion-initialization-access-1'
        $record.instanceId | Should Be $enrollment.app
        $record.clusterId | Should Be $enrollment.database
        $record.sourceInstanceId | Should Be $enrollment.source
        $record.sid | Should Be 'S-1-5-21-1-2-3-1001'
        $record.restored | Should Be $true
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 1 -ParameterFilter { $Operation -ceq 'Initialize' -and $SetupSha256 -ceq ('A'*64) }
    }
    It 'retains a failed <stage> attempt and never silently retries it' -TestCases @(
        @{stage='grant'},@{stage='initialize'},@{stage='restore'}
    ) {
        param($stage)
        $script:failure=$stage
        { Initialize-CompanionDatabase $root $enrollment ('A'*64) } | Should Throw
        $script:events[-1] | Should Be 'restore'
        Test-Path -LiteralPath (Join-Path $root 'admin/initialization-access.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $root 'admin/initialization-access.complete.json') | Should Be $false
        $before=$script:events.Count
        $script:failure=''
        { Initialize-CompanionDatabase $root $enrollment ('A'*64) } | Should Throw
        $script:events.Count | Should Be ($before+1) # Admission only; retained claim blocks mutation.
    }
    It 'refuses unavailable services before granting any access' {
        $script:failure='admit'
        { Initialize-CompanionDatabase $root $enrollment ('A'*64) } | Should Throw
        $script:events | Should Be @('admit')
        Test-Path -LiteralPath (Join-Path $root 'admin/initialization-access.json') | Should Be $false
    }
}
