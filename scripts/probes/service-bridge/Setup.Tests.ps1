# Windows PowerShell/Pester: extract functions, never run the privileged preamble.
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Set-UpBridge.ps1'),[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Installer syntax failed.' }
foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) {
    . ([scriptblock]::Create($function.Extent.Text))
}
$launcherAst=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'PackageLauncher.ps1'),[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Launcher syntax failed.' }
foreach ($function in $launcherAst.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) {
    . ([scriptblock]::Create($function.Extent.Text))
}

Describe 'Pinned archive extraction boundaries' {
    BeforeEach {
        $entries=@([pscustomobject]@{FullName='Set-UpBridge.ps1'; Length=10}, [pscustomobject]@{FullName='payload-manifest.json'; Length=10}, [pscustomobject]@{FullName='payload/worker/worker.exe'; Length=10})
    }
    It 'accepts the bounded exact layout' { { Assert-ArchiveMembers ([pscustomobject]@{Entries=$entries}) } | Should Not Throw }
    It 'rejects traversal, absolute paths, alternate streams and duplicates' {
        foreach ($name in @('../escape','/payload/worker/x','payload/worker/../x','payload/worker/x:stream','SET-UPBRIDGE.PS1')) {
            $bad=@($entries)+@([pscustomobject]@{FullName=$name; Length=1})
            { Assert-ArchiveMembers ([pscustomobject]@{Entries=$bad}) } | Should Throw 'Invalid or duplicate'
        }
    }
    It 'rejects excessive expanded bytes and missing control files' {
        $entries[2].Length=134217728
        { Assert-ArchiveMembers ([pscustomobject]@{Entries=$entries}) } | Should Throw 'size exceeds'
        { Assert-ArchiveMembers ([pscustomobject]@{Entries=@()}) } | Should Throw 'control files are missing'
    }
}

Describe 'Package and installed payload admission' {
    BeforeEach {
        $bundle=Join-Path $TestDrive ([guid]::NewGuid().ToString('N')); $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $bundle,$root -Force | Out-Null
        $files=@(foreach ($name in @('worker/worker.exe','service/service.exe','site/bin/handler.dll')) {
            $path=Join-Path (Join-Path $bundle 'payload') $name
            New-Item -ItemType Directory -Path (Split-Path -Parent $path) -Force | Out-Null
            [IO.File]::WriteAllText($path,'synthetic executable bytes')
            [pscustomobject]@{path=$name; bytes=(Get-Item -LiteralPath $path).Length; sha256=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash}
        })
        $manifest=Join-Path $bundle 'payload-manifest.json'
        @{schema='bridge-package-1'; synthetic=$true; files=$files} | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifest
        $ExpectedManifestSha256=(Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash
    }
    It 'admits the pinned exact file closure' { (Read-Package $bundle).files.Count | Should Be 3 }
    It 'rejects changed manifest bytes' {
        Add-Content -LiteralPath $manifest -Value ' '
        { Read-Package $bundle } | Should Throw 'manifest differs'
    }
    It 'rejects changed payload bytes' {
        Add-Content -LiteralPath (Join-Path $bundle 'payload/worker/worker.exe') -Value 'extra'
        { Read-Package $bundle } | Should Throw 'file differs'
    }
    It 'rejects unlisted executable files' {
        Set-Content -LiteralPath (Join-Path $bundle 'payload/worker/extra.exe') -Value 'extra'
        { Read-Package $bundle } | Should Throw 'Unlisted'
    }
    It 'rejects traversal and case-insensitive duplicate members' {
        foreach ($name in @('worker/../escape','worker//x','worker/./x','WORKER/worker.exe')) {
            $bad=@{schema='bridge-package-1'; synthetic=$true; files=@($files)+@([pscustomobject]@{path=$name; bytes=1; sha256=('A'*64)})}
            $bad | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $manifest
            $ExpectedManifestSha256=(Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash
            { Read-Package $bundle } | Should Throw 'Invalid package member'
        }
    }
    It 'rejects changed installed bytes before executing helpers' {
        $package=Read-Package $bundle
        Copy-Item -Path (Join-Path $bundle 'payload/*') -Destination $root -Recurse
        Assert-InstalledPayload
        Add-Content -LiteralPath (Join-Path $root 'service/service.exe') -Value 'changed'
        { Assert-InstalledPayload } | Should Throw 'Installed payload differs'
    }
}

Describe 'Narrow runtime cleanup' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $runtime=Join-Path $root 'runtime'
        New-Item -ItemType Directory -Path (Join-Path $runtime 'temp') -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $runtime 'ready.json') -Value 'stale'
        Set-Content -LiteralPath (Join-Path $runtime 'supervisor.json.next') -Value 'incomplete owned receipt'
        Set-Content -LiteralPath (Join-Path $runtime 'supervisor.launch') -Value 'owned boot'
        Set-Content -LiteralPath (Join-Path $root 'unrelated.txt') -Value 'preserve'
    }
    It 'removes only known generated files and preserves siblings' {
        Clear-OwnedRuntime
        Test-Path -LiteralPath (Join-Path $runtime 'ready.json') | Should Be $false
        Test-Path -LiteralPath (Join-Path $root 'unrelated.txt') | Should Be $true
        Test-Path -LiteralPath (Join-Path $runtime 'temp') | Should Be $true
    }
    It 'rejects an unknown file before removing anything' {
        Set-Content -LiteralPath (Join-Path $runtime 'unknown.txt') -Value 'preserve'
        { Clear-OwnedRuntime } | Should Throw 'Unexpected runtime file'
        Test-Path -LiteralPath (Join-Path $runtime 'ready.json') | Should Be $true
    }
    It 'rejects nonempty temporary folders before removing anything' {
        Set-Content -LiteralPath (Join-Path $runtime 'temp/unknown.txt') -Value 'preserve'
        { Clear-OwnedRuntime } | Should Throw 'Unexpected runtime directory'
        Test-Path -LiteralPath (Join-Path $runtime 'ready.json') | Should Be $true
    }
}

Describe 'Independent containment after partial failure' {
    BeforeEach {
        $state=[pscustomobject]@{client='192.0.2.2'; phase='disabled'}
        $serviceName='synthetic'; $allowName='synthetic-rule'; $siteName='synthetic-site'
        $script:serviceStopped=$false; $script:siteStopped=$false
        $site=[pscustomobject]@{ServerAutoStart=$true; State='Started'}
        $site | Add-Member ScriptMethod Stop { $script:siteStopped=$true }
        $manager=[pscustomobject]@{Sites=@{$siteName=$site}; ApplicationPools=@{}}
        $manager | Add-Member ScriptMethod Dispose {}
        $manager | Add-Member ScriptMethod CommitChanges {}
        $control=[pscustomobject]@{Status='Running'}
        $control | Add-Member ScriptMethod Stop { $script:serviceStopped=$true }
        $control | Add-Member ScriptMethod WaitForStatus {}
        $script:fixtureManager=$manager
        Mock New-BridgeManager { $script:fixtureManager }
        Mock Assert-OwnedIis {}
        Mock Assert-OwnedRule { $true }
        Mock Disable-NetFirewallRule {}
        Mock Get-OwnedService { [pscustomobject]@{State='Running'} }
        Mock Get-Service { $control }
        Mock Set-Service {}
    }
    It 'contains all owned surfaces' {
        Disable-Bridge
        $script:siteStopped | Should Be $true
        $script:serviceStopped | Should Be $true
        Assert-MockCalled Disable-NetFirewallRule -Exactly 1
    }
    It 'still stops the service when IIS cannot be opened' {
        Mock New-BridgeManager { throw 'IIS unavailable' }
        { Disable-Bridge } | Should Throw 'IIS ownership/availability'
        $script:serviceStopped | Should Be $true
    }
    It 'still stops site and service if firewall containment fails' {
        Mock Disable-NetFirewallRule { throw 'firewall unavailable' }
        { Disable-Bridge } | Should Throw 'allow rule containment'
        $script:serviceStopped | Should Be $true
        $script:siteStopped | Should Be $true
    }
    It 'does not stop an unowned service' {
        Mock Get-OwnedService { throw 'foreign service' }
        { Disable-Bridge } | Should Throw 'service stop/disable'
        $script:serviceStopped | Should Be $false
        $script:siteStopped | Should Be $true
    }
    It 'still requests stop when changing service startup policy fails' {
        Mock Set-Service { throw 'fixture startup-policy failure' }
        { Disable-Bridge } | Should Throw 'service startup disable'
        $script:serviceStopped | Should Be $true
        $script:siteStopped | Should Be $true
    }
    It 'contains a failed activation and records failure' {
        Mock Assert-StartEnrollment {}
        Mock Prepare-OwnedBoot {}
        Mock Save-State {}
        Mock Disable-Bridge {}
        $control | Add-Member ScriptMethod Start { throw 'fixture startup error' }
        { Start-Bridge } | Should Throw 'fixture startup error'
        Assert-MockCalled Disable-Bridge -Exactly 1
        $state.phase | Should Be 'failed-inspect-before-retry'
    }
    It 'still attempts containment when saving failure evidence also fails' {
        Mock Disable-Bridge {}
        Mock Save-State { throw 'fixture disk unavailable' }
        { Fail-BridgeOperation ([Exception]::new('original operation failure')) } | Should Throw 'original operation failure'
        Assert-MockCalled Disable-Bridge -Exactly 1 -Scope It
    }
    It 'never mutates after rejected activation preflight' {
        Mock Assert-StartEnrollment { throw 'changed enrollment' }
        Mock Clear-OwnedRuntime {}
        { Start-Bridge } | Should Throw 'changed enrollment'
        Assert-MockCalled Clear-OwnedRuntime -Exactly 0 -Scope It
        Assert-MockCalled Set-Service -Exactly 0 -Scope It
    }
}

Describe 'Fresh process-tree cleanup evidence' {
    BeforeEach { $state=[pscustomobject]@{bootToken=('a'*32)} }
    It 'accepts only this boot with stopped empty Job evidence' {
        Test-ProcessCleanup @{bootToken=$state.bootToken; phase='stopped'; jobEmpty=$true} | Should Be $true
        Test-ProcessCleanup @{bootToken=$state.bootToken; phase='startup_failed'; jobEmpty=$true} | Should Be $true
    }
    It 'rejects stale, unreadable, missing and unverified reports' {
        foreach ($report in @($null, @{phase='unreadable'; jobEmpty=$false}, @{bootToken=('b'*32); phase='stopped'; jobEmpty=$true}, @{bootToken=$state.bootToken; phase='running'; jobEmpty=$false}, @{bootToken=$state.bootToken; phase='stopped'; jobEmpty=$false})) {
            Test-ProcessCleanup $report | Should Be $false
        }
    }
    It 'permits the never-started installation without inventing a stop receipt' {
        $state.bootToken=''
        Test-ProcessCleanup $null | Should Be $true
    }
}

Describe 'IIS generated configuration and network boundary' {
    It 'uses explicit assembly versions from the built closure' {
        $root='C:\Synthetic & fixture'
        $state=[pscustomobject]@{address='192.0.2.1'; backendCertificate=('A'*64); signingCertificate=('B'*40)}
        [xml]$config=Get-WebConfig
        $config.configuration.appSettings.add | Where-Object key -eq ProofBootAudiencePath | ForEach-Object { $_.value | Should Be (Join-Path $root 'runtime\audience.txt') }
        $bindings=$config.configuration.runtime.assemblyBinding.dependentAssembly
        foreach ($binding in $bindings) {
            $path=Join-Path $PSScriptRoot ('iis/bin/Release/net481/' + $binding.assemblyIdentity.name + '.dll')
            [Reflection.AssemblyName]::GetAssemblyName($path).Version.ToString() | Should Be $binding.bindingRedirect.newVersion
        }
        $config.configuration.'system.web'.identity.impersonate | Should Be 'false'
        $config.configuration.'system.webServer'.security.requestFiltering.requestLimits.maxAllowedContentLength | Should Be '1024'
    }
    It 'blocks the exact IPv4 complement including boundary addresses' {
        (@(Get-OtherAddresses ([ipaddress]'192.0.2.2')) -join ',') | Should Be '0.0.0.0-192.0.2.1,192.0.2.3-255.255.255.255'
        (@(Get-OtherAddresses ([ipaddress]'0.0.0.0')) -join ',') | Should Be '0.0.0.1-255.255.255.255'
        (@(Get-OtherAddresses ([ipaddress]'255.255.255.255')) -join ',') | Should Be '0.0.0.0-255.255.255.254'
    }
}
