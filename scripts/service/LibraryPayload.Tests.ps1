# Real closed payloads, immutable publication receipts and NTFS replacements.
# Only SCM/IIS and privileged ACL policy writes are substituted.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
    'HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostLibraryPayload','HostLibraryPayloadRecovery','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
$script:payloadReplace=(Get-Command Replace-PilotUpdateFile).ScriptBlock
$script:payloadCopy=(Get-Command Copy-PilotUpdateFile).ScriptBlock
$script:payloadHost=(Get-Command Read-CompanionWorkerUpdateHost).ScriptBlock

Describe 'Additive library payload transition and completed lineage' {
    BeforeEach {
        $base=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $root=Join-Path $base 'installed';$content=Join-Path $base 'stage';$journal=Join-Path $base 'journal'
        foreach ($directory in @($root,(Join-Path $content 'payload'),(Join-Path $root 'admin/gateway'),
            (Join-Path $root 'admin/library'),(Join-Path $root 'backend'),(Join-Path $root 'library'))) {
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
        }
        $instance=[guid]::NewGuid().ToString('D');$address='192.0.2.98'
        $state=@{instanceId=$instance;packageIdentity='';address=$address;identities=@{app='S-1-5-80-1-2-3-4-5'};token='unchanged'}
        $gateway=@{phase='disabled';packageIdentity='';client='192.0.2.12'}
        $old=[ordered]@{schema='companion-payload-1';stage='inputs-only';python='3.13.16';postgresql='17';
            runtimeLockSha256=('A'*64);buildLockSha256=('B'*64);files=@()}
        $names=@((Get-ServicePayloadProfile 'companion').entries)
        foreach ($name in $names) {
            foreach ($directory in @($root,(Join-Path $content 'payload'))) {
                $path=Join-Path $directory $name
                New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($path)) -Force | Out-Null
                [IO.File]::WriteAllText($path,('unchanged '+$name))
            }
            $path=Join-Path $root $name
            $old.files+=@{path=$name;bytes=(Get-Item -LiteralPath $path).Length;sha256=(Get-FileHash -LiteralPath $path).Hash}
        }
        Write-PilotNewJson (Join-Path $root 'payload-manifest.json') $old
        $oldSha=(Get-FileHash -LiteralPath (Join-Path $root 'payload-manifest.json')).Hash
        $state.packageIdentity=$oldSha;$gateway.packageIdentity=$oldSha
        Write-PilotNewJson (Join-Path $root 'ownership.json') $state
        Write-PilotNewJson (Join-Path $root 'admin/gateway/ownership.json') $gateway
        $next=($old | ConvertTo-Json -Depth 8 | ConvertFrom-Json)
        foreach ($name in @('library-host/Pcmrp.LibraryWorkerHost.exe','library-host/Pcmrp.LibraryWorkerHost.exe.config',
            'library-worker/LibraryWorker.exe','library-worker/_internal/inert.dll')) {
            $path=Join-Path $content ('payload/'+$name)
            New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($path)) -Force | Out-Null
            [IO.File]::WriteAllText($path,('added inert '+$name))
            $next.files+=@{path=$name;bytes=(Get-Item -LiteralPath $path).Length;sha256=(Get-FileHash -LiteralPath $path).Hash}
        }
        Write-PilotNewJson (Join-Path $content 'payload-manifest.json') $next
        $newSha=(Get-FileHash -LiteralPath (Join-Path $content 'payload-manifest.json')).Hash
        foreach ($name in @('admin/library/complete.json','backend/library.json','library/active.json','admin/source-cycle-state.json')) {
            Write-PilotNewJson (Join-Path $root $name) @{original=$name;manifestSha256=$oldSha}
        }
        $originalReceipt=(Get-FileHash -LiteralPath (Join-Path $root 'admin/library/complete.json')).Hash
        $script:payloadRoot=$root;$script:payloadReplacements=0;$script:payloadFail=0
        $script:payloadFailCopy=$false
        Mock Read-CompanionWorkerUpdateHost { & $script:payloadHost $Address $ManifestSha256 }
        Mock Read-CompanionInstalledIdentity {
            $state=Read-PilotJson (Join-Path $script:payloadRoot 'ownership.json')
            if($state.packageIdentity -cne $ManifestSha256){throw 'Selected installed identity differs.'}
            return @{root=$script:payloadRoot;state=$state;ids=@{app=$state.instanceId};plan=@{}}
        }
        Mock Read-CompanionInstalledOwner {
            $state=Read-PilotJson (Join-Path $script:payloadRoot 'ownership.json')
            if ($state.packageIdentity -cne $ManifestSha256) { throw 'Selected installed package differs.' }
            $manifest=Read-CompanionPayload $script:payloadRoot (Join-Path $script:payloadRoot 'payload-manifest.json') $ManifestSha256
            return @{root=$script:payloadRoot;state=$state;ids=@{app=$state.instanceId};manifest=$manifest;plan=@{};backendCertificate=('E'*64)}
        }
        Mock Read-PilotBackendEnrollment { 'E'*64 }
        Mock Read-CompanionGatewayEnrollment { Read-PilotJson (Join-Path $script:payloadRoot 'admin/gateway/ownership.json') }
        Mock Read-CompanionGatewayStatus { @{disabledVerified=$true} }
        Mock ConvertTo-CompanionGatewayEnrollment { $args[1] }
        Mock Assert-PilotStagePermissions {}
        Mock Get-Acl { New-PilotDescriptor (Get-Item -LiteralPath $LiteralPath).PSIsContainer }
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path | Out-Null }
        Mock Set-PilotTreeAccess {}
        Mock Assert-PilotTreeAccess {}
        Mock Copy-PilotUpdateFile {
            if($script:payloadFailCopy -and $Target -like '*additions*inert.dll'){throw 'Simulated partial copy'}
            & $script:payloadCopy $Source $Target $Sha256
        }
        Mock Replace-PilotUpdateFile {
            $script:payloadReplacements++
            if ($script:payloadReplacements -eq $script:payloadFail) { throw 'Simulated uncertain replacement' }
            & $script:payloadReplace $Source $Target $Before $After
        }
    }
    It 'adds only the complete pair and verifies lineage without changing the original receipt' {
        $result=Install-CompanionLibraryPayload $content $journal $address $oldSha $newSha
        $result.operationSucceeded | Should Be $true
        $current=Read-CompanionInstalledOwner $address $newSha
        $chain=Read-CompanionScheduleUpdateChain $current $oldSha @($journal)
        $chain.previousOwner.state.packageIdentity | Should Be $oldSha
        @($chain.journals).Count | Should Be 1
        (Get-FileHash -LiteralPath (Join-Path $root 'admin/library/complete.json')).Hash | Should Be $originalReceipt
        (Read-PilotJson (Join-Path $root 'admin/library/complete.json')).manifestSha256 | Should Be $oldSha
        @($current.manifest.files).Count | Should Be ($old.files.Count+4)
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-worker.json')) | Should Be $false
        Assert-MockCalled Set-PilotTreeAccess -Scope It -Exactly 2
    }
    It 'keeps the generic updater strict against the same additions' {
        { Get-ServiceUpdateFiles $old $next 'companion' } | Should Throw 'add or remove'
    }
    It 'refuses an oversized retained path before creating installation intent' {
        $padding=210-$base.Length-1
        if($padding -lt 1){throw 'Fixture parent exceeds its explicit path budget'}
        $journal=Join-Path $base ('j'*$padding)
        { Install-CompanionLibraryPayload $content $journal $address $oldSha $newSha } | Should Throw 'path budget'
        (Test-Path -LiteralPath $journal) | Should Be $false
        (Test-Path -LiteralPath (Join-Path $root 'library-host')) | Should Be $false
        Assert-MockCalled Replace-PilotUpdateFile -Scope It -Exactly 0
    }
    It 'rejects a directory above its creation bound even when its file is below 260' {
        $prefix=Join-Path $journal 'additions/library-worker'
        $relative='library-worker/'+('d'*(249-$prefix.Length-1))+'/x'
        (Join-Path $journal ('additions/'+$relative)).Length | Should BeLessThan 260
        { Assert-CompanionLibraryPayloadPathBudget $root $journal @(@{path=$relative}) } | Should Throw 'directory path budget'
    }
    It 'rejects altered prior members, removals, dependencies and incomplete pairs: <fault>' -TestCases @(
        @{fault='changed'},@{fault='removed'},@{fault='runtime'},@{fault='host'},@{fault='config'},@{fault='worker'},@{fault='extra'},@{fault='duplicate'}
    ) {
        param($fault)
        switch ($fault) {
            'changed' { $next.files[0].sha256='F'*64 }
            'removed' { $next.files=@($next.files | Select-Object -Skip 1) }
            'runtime' { $next.python='4.0' }
            'host' { $next.files=@($next.files | Where-Object path -CNE 'library-host/Pcmrp.LibraryWorkerHost.exe') }
            'config' { $next.files=@($next.files | Where-Object path -CNE 'library-host/Pcmrp.LibraryWorkerHost.exe.config') }
            'worker' { $next.files=@($next.files | Where-Object path -CNE 'library-worker/LibraryWorker.exe') }
            'extra' { $next.files+=@{path='worker/unapproved.dll';bytes=1;sha256=('F'*64)} }
            'duplicate' { $next.files+=@($next.files[-1]) }
        }
        { Get-CompanionLibraryPayloadAdditions $old $next } | Should Throw
        (Test-Path -LiteralPath $journal) | Should Be $false
    }
    It 'requires explicit verified shutdown before retaining intent' {
        Mock Read-CompanionGatewayStatus { @{disabledVerified=$false} }
        { Install-CompanionLibraryPayload $content $journal $address $oldSha $newSha } | Should Throw 'verified stopped'
        (Test-Path -LiteralPath $journal) | Should Be $false
    }
    It 'preserves an uncertain transition and refuses another installation' {
        $script:payloadFail=2
        { Install-CompanionLibraryPayload $content $journal $address $oldSha $newSha } | Should Throw 'uncertain replacement'
        (Test-Path -LiteralPath (Join-Path $journal 'prepared.json')) | Should Be $true
        (Test-Path -LiteralPath (Join-Path $journal 'complete.json')) | Should Be $false
        { Install-CompanionLibraryPayload $content $journal $address $oldSha $newSha } | Should Throw
    }
    It 'preserves exact partial additions and verifies the unchanged old package without deleting history' {
        $script:payloadFailCopy=$true
        { Install-CompanionLibraryPayload $content $journal $address $oldSha $newSha } | Should Throw 'partial copy'
        $preparedBefore=(Get-FileHash -LiteralPath (Join-Path $journal 'prepared.json')).Hash
        $recovery=Join-Path $base 'preserved'
        $result=Preserve-CompanionLibraryPayload $journal $recovery $address $oldSha $newSha
        $result.preservedFiles | Should Be 3
        $result.disabledVerified | Should Be $true
        (Read-CompanionInstalledOwner $address $oldSha).state.packageIdentity | Should Be $oldSha
        (Get-FileHash -LiteralPath (Join-Path $journal 'prepared.json')).Hash | Should Be $preparedBefore
        (Test-Path -LiteralPath (Join-Path $journal 'complete.json')) | Should Be $false
        (Test-Path -LiteralPath (Join-Path $recovery 'library-worker/LibraryWorker.exe')) | Should Be $true
        (Get-FileHash -LiteralPath (Join-Path $root 'admin/library/complete.json')).Hash | Should Be $originalReceipt
    }
    It 'retains preservation intent if final old-package verification is uncertain' {
        $script:payloadFailCopy=$true
        { Install-CompanionLibraryPayload $content $journal $address $oldSha $newSha } | Should Throw 'partial copy'
        Mock Read-CompanionWorkerUpdateHost {throw 'Unconfirmed old-package readback'}
        $recovery=Join-Path $base 'preserved'
        { Preserve-CompanionLibraryPayload $journal $recovery $address $oldSha $newSha } | Should Throw 'Unconfirmed'
        (Test-Path -LiteralPath (Join-Path $recovery 'intent.json')) | Should Be $true
        (Test-Path -LiteralPath (Join-Path $recovery 'complete.json')) | Should Be $false
        (Test-Path -LiteralPath (Join-Path $recovery 'library-worker/LibraryWorker.exe')) | Should Be $true
        { Preserve-CompanionLibraryPayload $journal $recovery $address $oldSha $newSha } | Should Throw 'retains work'
    }
    It 'reconstructs the enrolled backend certificate before validating the stopped gateway' {
        $script:payloadFailCopy=$true
        { Install-CompanionLibraryPayload $content $journal $address $oldSha $newSha } | Should Throw 'partial copy'
        Mock Read-CompanionGatewayStatus { @{disabledVerified=($Owner.backendCertificate -ceq ('E'*64))} }
        $result=Preserve-CompanionLibraryPayload $journal (Join-Path $base 'preserved') $address $oldSha $newSha
        $result.disabledVerified | Should Be $true
        Assert-MockCalled Read-PilotBackendEnrollment -Scope It -Exactly 1
    }
    It 'refuses unsafe partial preservation before moving files: <fault>' -TestCases @(
        @{fault='foreign'},@{fault='changed'},@{fault='metadata'},@{fault='source'},@{fault='configured'},@{fault='running'},@{fault='permissions'}
    ) {
        param($fault)
        $script:payloadFailCopy=$true
        { Install-CompanionLibraryPayload $content $journal $address $oldSha $newSha } | Should Throw 'partial copy'
        switch($fault){
            'foreign' {[IO.File]::WriteAllText((Join-Path $root 'library-worker/unrelated.txt'),'unrelated')}
            'changed' {[IO.File]::AppendAllText((Join-Path $root 'library-worker/LibraryWorker.exe'),'changed')}
            'metadata' {[IO.File]::AppendAllText((Join-Path $root 'ownership.json'),' ')}
            'source' {[IO.File]::AppendAllText((Join-Path $root 'admin/source-cycle-state.json'),' ')}
            'configured' {[IO.File]::WriteAllText((Join-Path $root 'backend/library-worker.json'),'{}')}
            'running' {Mock Read-CompanionGatewayStatus {@{disabledVerified=$false}}}
            'permissions' {Mock Assert-PilotTreeAccess {throw 'Changed partial permissions'}}
        }
        $recovery=Join-Path $base 'preserved'
        { Preserve-CompanionLibraryPayload $journal $recovery $address $oldSha $newSha } | Should Throw
        (Test-Path -LiteralPath $recovery) | Should Be $false
        (Test-Path -LiteralPath (Join-Path $root 'library-worker/LibraryWorker.exe')) | Should Be $true
    }
    It 'refuses changed or incomplete lineage: <fault>' -TestCases @(
        @{fault='completion'},@{fault='addition'},@{fault='receipt'},@{fault='owner'},@{fault='gateway'},@{fault='preserved'}
    ) {
        param($fault)
        $null=Install-CompanionLibraryPayload $content $journal $address $oldSha $newSha
        $current=Read-CompanionInstalledOwner $address $newSha
        switch ($fault) {
            'completion' { [IO.File]::WriteAllText((Join-Path $journal 'complete.json'),'{}') }
            'addition' { [IO.File]::AppendAllText((Join-Path $journal 'additions/library-worker/LibraryWorker.exe'),'changed') }
            'receipt' { [IO.File]::AppendAllText((Join-Path $root 'admin/library/complete.json'),'changed') }
            'owner' { $current.state.token='changed' }
            'gateway' { $path=Join-Path $root 'admin/gateway/ownership.json';$value=Read-PilotJson $path;$value.client='changed';[IO.File]::WriteAllText($path,($value|ConvertTo-Json)) }
            'preserved' { [IO.File]::AppendAllText((Join-Path $journal 'preserved.json'),'changed') }
        }
        { Read-CompanionScheduleUpdateChain $current $oldSha @($journal) } | Should Throw
    }
}
