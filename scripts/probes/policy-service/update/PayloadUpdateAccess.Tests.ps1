foreach($name in @('HostPackage','HostSecurity')) { . (Join-Path $PSScriptRoot ('../'+$name+'.ps1')) }
. (Join-Path $PSScriptRoot 'PayloadUpdate.ps1')

Describe 'Atomic payload replacement access preservation' {
    BeforeEach {
        $script:accessTarget=Join-Path $TestDrive ([guid]::NewGuid().ToString('N')+'.target')
        $source=Join-Path $TestDrive ([guid]::NewGuid().ToString('N')+'.source')
        [IO.File]::WriteAllText($script:accessTarget,'before');[IO.File]::WriteAllText($source,'after')
        $beforeHash=(Get-FileHash -LiteralPath $script:accessTarget).Hash;$afterHash=(Get-FileHash -LiteralPath $source).Hash
        $script:accessBefore=[Security.AccessControl.FileSecurity]::new()
        $script:accessBefore.SetSecurityDescriptorSddlForm('O:BAG:SYD:(A;ID;FA;;;SY)(A;ID;FA;;;BA)')
        $script:accessAfter=[Security.AccessControl.FileSecurity]::new()
        $script:accessAfter.SetSecurityDescriptorSddlForm('O:BAG:SYD:AI(A;;FA;;;SY)(A;;FA;;;BA)(A;ID;FA;;;SY)(A;ID;FA;;;BA)')
        Mock Get-Acl {
            if([IO.File]::ReadAllText($LiteralPath) -ceq 'before') {return $script:accessBefore}
            return $script:accessAfter
        }
    }
    It 'accepts duplicated equivalent explicit and inherited grants after replacement' {
        Replace-PilotUpdateFile $source $script:accessTarget $beforeHash $afterHash
        [IO.File]::ReadAllText($script:accessTarget) | Should Be 'after'
        (Get-PilotRuleSignature $script:accessAfter) | Should Be (Get-PilotRuleSignature $script:accessBefore)
    }
    It 'rejects actual access changes after replacement: <sddl>' -TestCases @(
        @{sddl='O:SYG:SYD:(A;ID;FA;;;SY)(A;ID;FA;;;BA)'},
        @{sddl='O:BAG:BAD:(A;ID;FA;;;SY)(A;ID;FA;;;BA)'},
        @{sddl='O:BAG:SYD:P(A;;FA;;;SY)(A;;FA;;;BA)'},
        @{sddl='O:BAG:SYD:(A;ID;FA;;;SY)(A;ID;FA;;;BA)(A;ID;FR;;;WD)'},
        @{sddl='O:BAG:SYD:(A;ID;FR;;;SY)(A;ID;FA;;;BA)'},
        @{sddl='O:BAG:SYD:(D;;FR;;;WD)(A;ID;FA;;;SY)(A;ID;FA;;;BA)'}
    ) {
        param($sddl)
        $script:accessAfter.SetSecurityDescriptorSddlForm($sddl)
        { Replace-PilotUpdateFile $source $script:accessTarget $beforeHash $afterHash } | Should Throw 'access descriptor'
        # The atomic replacement already happened. The caller must inspect it,
        # not assume a failed check means no effect or retry the operation.
        [IO.File]::ReadAllText($script:accessTarget) | Should Be 'after'
    }
    It 'refuses an unenrolled deny before replacing bytes rather than normalizing its precedence' {
        $script:accessBefore.SetSecurityDescriptorSddlForm('O:BAG:SYD:(D;;FR;;;WD)(A;ID;FA;;;SY)(A;ID;FA;;;BA)')
        { Replace-PilotUpdateFile $source $script:accessTarget $beforeHash $afterHash } | Should Throw 'unenrolled deny'
        [IO.File]::ReadAllText($script:accessTarget) | Should Be 'before'
    }
}
