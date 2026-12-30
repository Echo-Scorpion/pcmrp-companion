# Descriptor and tree-transition checks against only new fixture metadata.
# The production transition's Get/Set-Acl boundaries are substituted; its path
# traversal, file/link checks and descriptor comparison execute unchanged.
. (Join-Path $PSScriptRoot '../probes/policy-service/HostPackage.ps1')
. (Join-Path $PSScriptRoot '../probes/policy-service/HostSecurity.ps1')
. (Join-Path $PSScriptRoot 'HostSecurity.ps1')

Describe 'Companion installation access separation' {
    BeforeEach {
        $identities=@{app='S-1-5-80-1-2-3-4-5';database='S-1-5-80-1-2-3-4-6';pool='S-1-5-82-1-2-3-4-7'}
        $plan=Get-CompanionAccessPlan $identities
    }
    It 'keeps <path> private to administrators' -TestCases @(
        @{path='admin/inputs/selection.json'},@{path='admin/bootstrap.json'},@{path='admin/initial-password'},
        @{path='setup-host/Pcmrp.CompanionSetup.exe'},@{path='enrollment/CompanionEnrollment.exe'},@{path='ownership.json'}
    ) {
        param($path)
        (Get-PilotPathAccess $path $plan).grants.Count | Should Be 0
    }
    It 'gives the app read-only <path>' -TestCases @(
        @{path='worker/InventoryServiceWorker.exe'},@{path='view-worker/InventoryViewWorker.exe'},
        @{path='view-host/Pcmrp.InventoryViewHost.exe'},@{path='backend/backend.json'},
        @{path='generations/example/snapshot.sqlite'},@{path='backend/tls-private.pem'},
        @{path='library-host/Pcmrp.LibraryWorkerHost.exe'},@{path='library-worker/_internal/python.dll'},
        @{path='document-host/Pcmrp.DocumentWorkerHost.exe'},@{path='document-worker/_internal/python.dll'},
        @{path='library/generations/example/original.pdf'},@{path='backend/library-worker.json'},@{path='backend/library-acquisition.json'}
    ) {
        param($path)
        $access=Get-PilotPathAccess $path $plan
        $access.grants.Count | Should Be 1
        $access.grants[$identities.app] | Should Be 'ReadAndExecute'
    }
    It 'keeps mutable app/database areas separate from IIS and from each other' {
        foreach ($path in @('runtime','runtime/views/result.json','runtime/temp/new','runtime/library/attempts/example/request.json','runtime/documents/attempt/request.json')) {
            $access=Get-PilotPathAccess $path $plan
            $access.grants.Count | Should Be 1
            $access.grants[$identities.app] | Should Be 'Modify'
        }
        foreach ($path in @('database/data/relation','database/logs/log','database-runtime/ready.json')) {
            $access=Get-PilotPathAccess $path $plan
            $access.grants.Count | Should Be 1
            $access.grants[$identities.database] | Should Be 'Modify'
        }
        $plan.site.grants.Count | Should Be 1
        $plan.site.grants[$identities.pool] | Should Be 'ReadAndExecute'
        $plan['site/audience.txt'].grants[$identities.pool] | Should Be 'Read'
        $plan['runtime/boot.id'].grants[$identities.app] | Should Be 'Read'
        $plan['database-runtime/boot.id'].grants[$identities.database] | Should Be 'Read'
        $plan[''].inherit | Should Be $false
    }
    It 'does not import pilot Report or deadline grants' {
        foreach ($name in @('report-worker','report-host','runtime/reports','runtime/deadline.txt')) { $plan.Contains($name) | Should Be $false }
        $pilot=Get-PilotAccessPlan $identities
        foreach ($name in @('view-worker','view-host','generations','runtime/views','library-worker','library-host','library','runtime/library')) { $pilot.Contains($name) | Should Be $false }
        $pilot['runtime/deadline.txt'].grants[$identities.app] | Should Be 'Read'
        $pilot['runtime/reports'].grants[$identities.app] | Should Be 'Modify'
    }
    It 'rejects reused, noncanonical and broad runtime identities' {
        $identities.database=$identities.app
        { Get-CompanionAccessPlan $identities } | Should Throw
        $identities.database='S-1-5-80-01-2-3-4-6'
        { Get-CompanionAccessPlan $identities } | Should Throw
        $identities.database='S-1-5-32-544'
        { Get-CompanionAccessPlan $identities } | Should Throw
    }
    It 'validates all existing access before a transition and protects generation inputs' {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        foreach ($name in @('admin','generations/example','runtime/views','runtime/temp','view-host','site')) {
            New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null
        }
        foreach ($name in @('admin/secret','generations/example/snapshot.sqlite','runtime/views/result.json','runtime/boot.id','site/audience.txt')) {
            [IO.File]::WriteAllText((Join-Path $root $name),'fixture')
        }
        $script:access=@{}
        foreach ($item in @((Get-Item -LiteralPath $root)) + @(Get-ChildItem -LiteralPath $root -Recurse -Force)) {
            $script:access[$item.FullName]=New-PilotDescriptor $item.PSIsContainer
        }
        $script:writes=0
        Mock Get-Acl { $script:access[@($LiteralPath)[0]] }
        Mock Set-Acl { $script:access[@($LiteralPath)[0]]=$AclObject; $script:writes++ }
        $path=Join-Path $root 'generations/example/snapshot.sqlite'
        $script:access[$path].AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-32-545'),'Read','Allow'))
        { Set-PilotTreeAccess $root '' $plan } | Should Throw
        $script:writes | Should Be 0
        $script:access[$path]=New-PilotDescriptor $false
        Set-PilotTreeAccess $root '' $plan
        Assert-PilotTreeAccess $root '' $plan
        $script:writes | Should Be $script:access.Count
        Assert-PilotDescriptor $script:access[$path] $false @{$identities.app='ReadAndExecute'} $true $true
        $script:access[$path].SetOwner([Security.Principal.SecurityIdentifier]::new($identities.app))
        { Set-PilotTreeAccess $root '' $plan } | Should Throw
        $script:writes | Should Be $script:access.Count
    }
}
