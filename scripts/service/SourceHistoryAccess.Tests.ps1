# Mature publication histories are larger than the original setup transaction limit.
# The filesystem and directory iterators here are real. Small access fixtures
# separately cover actual reparse, hard-link and descriptor validation.
$shared=Join-Path $PSScriptRoot '../probes/policy-service'
. (Join-Path $shared 'HostPackage.ps1')
. (Join-Path $shared 'HostSecurity.ps1')
Describe 'Permission inspection of a mature generation history' {
    It 'verifies every member beyond the setup transaction bound' {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null=New-Item -ItemType Directory -Path $root
        $empty=[byte[]]::new(0)
        for ($i=0;$i -lt 25001;$i++) {
            [IO.File]::WriteAllBytes((Join-Path $root ([string]$i)),$empty)
        }
        & {
            # Avoid collecting tens of thousands of mock calls in Pester.
            function Assert-PilotPath($Path) {}
            function Assert-PilotSingleFile($Path) {}
            function Get-Acl($LiteralPath) { return $LiteralPath }
            function Assert-PilotDescriptor($Acl) {
                if (-not [IO.File]::Exists($Acl) -and -not [IO.Directory]::Exists($Acl)) { throw 'Unvisited member' }
            }
            function Get-PilotPathAccess($Relative,$Plan) { return @{kind=$null;grants=@{};inherit=$true} }
            (Assert-PilotTreeAccess $root '' @{} -CountEntries) | Should Be 25002
        }
        # Pester removes TestDrive, including the last member, after the test.
    }
}
