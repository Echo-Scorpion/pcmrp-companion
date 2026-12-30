# Real temporary files and atomic NTFS replacements; privileged host boundaries
# are substituted. No installed service, enrollment, SQL or IIS is modified.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}

Describe 'Worker update entry dispatch and gateway lock' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $service=Join-Path $fixture 'scripts/service'
        $shared=Join-Path $fixture 'scripts/probes/policy-service'
        $root=Join-Path $fixture 'host'
        foreach ($path in @($service,(Join-Path $shared 'update'),(Join-Path $root 'admin/gateway'))) {
            $null=New-Item -ItemType Directory -Path $path -Force
        }
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Update-CompanionWorker.ps1') -Destination $service
        foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')) {
            [IO.File]::WriteAllText((Join-Path $shared ($name+'.ps1')),'')
        }
        foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle')) {
            [IO.File]::WriteAllText((Join-Path $service ($name+'.ps1')),'')
        }
        $helpers=@'
function Assert-PilotAdministrator {}
function Assert-PilotAssignedAddress {}
function Assert-PilotPath {}
function Assert-PilotDescriptor {}
function Assert-PilotSingleFile {}
function Get-CompanionInstallationRoot { 'FIXTURE' }
function Read-PilotJson { @{packageIdentity='A'*64} }
function Read-CompanionInstalledIdentity { @{root='FIXTURE'} }
function Restore-CompanionWorkerUpdate {
    [IO.File]::WriteAllText((Join-Path (Get-CompanionInstallationRoot) 'operation'),'restore')
    return $true
}
function Update-CompanionWorker {
    [IO.File]::WriteAllText((Join-Path (Get-CompanionInstallationRoot) 'operation'),'apply')
    return @{operationSucceeded=$true}
}
'@.Replace('FIXTURE',$root.Replace("'","''"))
        [IO.File]::WriteAllText((Join-Path $service 'HostWorkerUpdate.ps1'),$helpers)
        $entry=Join-Path $service 'Update-CompanionWorker.ps1'
        $lockPath=Join-Path $root 'admin/gateway/operation.lock'
        $operationPath=Join-Path $root 'operation'
    }
    foreach ($mode in @('Apply','apply','Restore','restore')) {
        It "routes accepted $mode without confusing restoration with application" {
            $null=& $entry -Mode $mode -ExpectedAddress '192.0.2.98' -PreviousSha256 ('A'*64) -NextSha256 ('B'*64)
            [IO.File]::ReadAllText($operationPath) | Should Be $mode.ToLowerInvariant()
            $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
            $handle.Dispose()
        }
    }
    It 'refuses a competing gateway operation before executing any update' {
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try {
            { & $entry -Mode Apply -ExpectedAddress '192.0.2.98' -PreviousSha256 ('A'*64) -NextSha256 ('B'*64) } | Should Throw
            (Test-Path -LiteralPath $operationPath) | Should Be $false
        } finally { $handle.Dispose() }
    }
    It 'rejects an unselected package identity before creating the mutation lock' {
        { & $entry -Mode Apply -ExpectedAddress '192.0.2.98' -PreviousSha256 ('C'*64) -NextSha256 ('B'*64) } | Should Throw 'outside'
        (Test-Path -LiteralPath $lockPath) | Should Be $false
    }
}
. (Join-Path $PSScriptRoot '../probes/policy-service/update/PayloadUpdate.ps1')
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
    'HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
$script:workerReplace=(Get-Command Replace-PilotUpdateFile).ScriptBlock
$script:workerRestore=(Get-Command Restore-CompanionWorkerUpdate).ScriptBlock
$script:workerStatus=(Get-Command Read-CompanionGatewayStatus).ScriptBlock
$script:workerGateway=(Get-Command Read-CompanionGatewayEnrollment).ScriptBlock

function Add-CompanionSetupFixture($Next, [string]$Content, [string]$Member='enrollment/CompanionEnrollment.exe') {
    $member=$Member
    $path=Join-Path $Content ('payload/'+$member)
    [IO.File]::WriteAllText($path,('new '+$member))
    $row=@($Next.files | Where-Object { $_.path -ceq $member })[0]
    $row.sha256=(Get-FileHash -LiteralPath $path).Hash
    $row.bytes=(Get-Item -LiteralPath $path).Length
    $manifest=Join-Path $Content 'payload-manifest.json'
    [IO.File]::WriteAllText($manifest,($Next | ConvertTo-Json -Depth 8))
    return (Get-FileHash -LiteralPath $manifest).Hash
}

Describe 'Stopped Companion worker replacement' {
    BeforeEach {
        $base=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $script:workerRoot=Join-Path $base 'installed'
        $root=$script:workerRoot;$content=Join-Path $base 'content';$journal=Join-Path $base 'journal'
        $address='192.0.2.98';$instance=[guid]::NewGuid().ToString('D');$source=[guid]::NewGuid().ToString('D')
        $token=[guid]::NewGuid().ToString('N')
        $profile=Get-ServicePayloadProfile 'companion'
        $paths=$profile.entries+@(($profile.optionalCapabilities | Where-Object name -eq 'document execution').entries)
        $oldFiles=@();$newFiles=@()
        # These fixtures contain only a short text marker. Read the written bytes back
        # to keep length and digest independent of how the payload is validated.
        $digest=[Security.Cryptography.SHA256]::Create()
        try {
            foreach ($path in $paths) {
                $before=[IO.Path]::Combine($root,$path)
                $after=[IO.Path]::Combine($content,'payload',$path)
                foreach ($file in @($before,$after)) {
                    $null=[IO.Directory]::CreateDirectory([IO.Path]::GetDirectoryName($file))
                }
                [IO.File]::WriteAllText($before,('old '+$path))
                [IO.File]::WriteAllText($after,($(if ($path -ceq 'worker/InventoryServiceWorker.exe') {'new '} else {'old '})+$path))
                foreach ($file in @($before,$after)) {
                    $bytes=[IO.File]::ReadAllBytes($file)
                    $hash=[BitConverter]::ToString($digest.ComputeHash($bytes)).Replace('-','')
                    $row=@{path=$path;bytes=$bytes.LongLength;sha256=$hash}
                    if ($file -ceq $before) { $oldFiles+=$row } else { $newFiles+=$row }
                }
            }
        } finally { $digest.Dispose() }
        $previous=@{schema='companion-payload-1';stage='inputs-only';python=@{version='fixture'};
            postgresql=@{version='fixture'};runtimeLockSha256='A'*64;buildLockSha256='B'*64;files=$oldFiles}
        $next=@{};foreach ($key in $previous.Keys) { $next[$key]=$previous[$key] };$next.files=$newFiles
        Write-PilotNewJson (Join-Path $root 'payload-manifest.json') $previous
        Write-PilotNewJson (Join-Path $content 'payload-manifest.json') $next
        $oldSha=(Get-FileHash -LiteralPath (Join-Path $root 'payload-manifest.json')).Hash
        $newSha=(Get-FileHash -LiteralPath (Join-Path $content 'payload-manifest.json')).Hash
        $null=New-Item -ItemType Directory -Path (Join-Path $root 'admin/gateway') -Force
        Write-PilotNewJson (Join-Path $root 'ownership.json') @{
            root=$root;address=$address;token=$token;packageIdentity=$oldSha;enrollment=@{app=$instance;source=$source};
            existingLayoutSha256='C'*64;preparations=@{};identities=@{pool='S-1-5-82-1-2-3-4-5'};
            signingCertificate='E'*40;signingKeyPath='fixture-signing-key'
        }
        Write-PilotNewJson (Join-Path $root 'admin/gateway/ownership.json') @{
            schema='companion-gateway-install-1';root=$root;address=$address;client='192.0.2.11';token=$token;
            phase='disabled';packageIdentity=$oldSha;instanceId=$instance;sourceInstanceId=$source;preparations=@{};
            signingCertificate='E'*40;signingKeyPath='fixture-signing-key';poolSid='S-1-5-82-1-2-3-4-5';
            publicCertificate='F'*40;publicSha256='A'*64;backendCertificate='D'*64
        }
        foreach ($name in @('database/data/history','backend/backend.json','generations/retained','server.cer')) {
            $path=Join-Path $root $name
            $null=New-Item -ItemType Directory -Path (Split-Path $path -Parent) -Force
            [IO.File]::WriteAllText($path,'retained unchanged fixture')
        }
        Mock Get-CompanionInstallationRoot { $script:workerRoot }
        Mock Assert-PilotDescriptor {}
        Mock Assert-PilotStagePermissions {}
        Mock Assert-PilotTreeAccess {}
        Mock Read-PilotBackendEnrollment { 'D'*64 }
        Mock New-PilotDirectory { $null=New-Item -ItemType Directory -Path $Path -ErrorAction Stop }
        Mock Read-CompanionInstalledIdentity {
            $state=Read-PilotJson (Join-Path $script:workerRoot 'ownership.json')
            if ($state.packageIdentity -cne $ManifestSha256) { throw 'Fixture ownership differs.' }
            @{root=$script:workerRoot;state=$state;ids=@{app=$state.enrollment.app;source=$state.enrollment.source};plan=@{}}
        }
        Mock Read-CompanionInstalledOwner {
            $owner=Read-CompanionInstalledIdentity $ExpectedAddress $ManifestSha256
            $owner.manifest=Read-CompanionPayload $owner.root (Join-Path $owner.root 'payload-manifest.json') $ManifestSha256
            $owner
        }
        Mock Read-CompanionGatewayEnrollment { & $script:workerGateway $Owner }
        Mock Read-CompanionGatewayStatus { @{disabledVerified=$true} }
        $script:updateFailure=0;$script:updateCalls=0;$script:updateFailed=$false
        Mock Replace-PilotUpdateFile {
            $script:updateCalls++
            if (-not $script:updateFailed -and $script:updateCalls -eq $script:updateFailure) {
                $script:updateFailed=$true;throw 'Injected replacement failure'
            }
            & $script:workerReplace $Source $Target $Before $After
        }
        Mock Restore-CompanionWorkerUpdate { & $script:workerRestore $Journal $Address $PreviousSha256 $NextSha256 }
    }
    It 'updates only the worker and both package pins while retaining complete prior bytes' {
        $result=Update-CompanionWorker $content $journal $address $oldSha $newSha
        $result.operationSucceeded | Should Be $true
        $result.disabledVerified | Should Be $true
        (Read-CompanionWorkerUpdateHost $address $newSha).owner.ids.app | Should Be $instance
        foreach ($name in @('database/data/history','backend/backend.json','generations/retained','server.cer')) {
            [IO.File]::ReadAllText((Join-Path $root $name)) | Should Be 'retained unchanged fixture'
        }
        foreach ($name in @('worker','manifest','owner','gateway')) {
            (Test-Path -LiteralPath (Join-Path $journal ($name+'.old'))) | Should Be $true
            (Test-Path -LiteralPath (Join-Path $journal ($name+'.new'))) | Should Be $true
        }
        { Restore-CompanionWorkerUpdate $journal $address $oldSha $newSha } | Should Throw 'Completed'
    }
    It 'journals and rebinds the matched Document executables and returns the exact package with bridge=<bridge>' -TestCases @(
        @{bridge=$false},@{bridge=$true}
    ) {
        param($bridge)
        $returnContent=Join-Path $base 'previous-content'
        foreach ($path in $paths) {
            $target=Join-Path $returnContent ('payload/'+$path)
            $null=New-Item -ItemType Directory -Path (Split-Path $target -Parent) -Force
            Copy-Item -LiteralPath (Join-Path $root $path) -Destination $target
        }
        Copy-Item -LiteralPath (Join-Path $root 'payload-manifest.json') -Destination $returnContent
        if ($bridge) { $newSha=Add-CompanionSetupFixture $next $content 'site/bin/Pcmrp.BridgeProof.dll' }
        foreach ($member in @('enrollment/CompanionEnrollment.exe','view-worker/InventoryViewWorker.exe',
            'document-worker/DocumentWorker.exe','document-host/Pcmrp.DocumentWorkerHost.exe')) {
            $newSha=Add-CompanionSetupFixture $next $content $member
        }
        (Update-CompanionWorker $content $journal $address $oldSha $newSha).operationSucceeded | Should Be $true
        $current=Read-CompanionInstalledOwner $address $newSha
        (Read-CompanionScheduleUpdateChain $current $oldSha @($journal)).journals.Count | Should Be 1
        $returnJournal=Join-Path $base 'return-journal'
        (Update-CompanionWorker $returnContent $returnJournal $address $newSha $oldSha).operationSucceeded | Should Be $true
        $restored=Read-CompanionInstalledOwner $address $oldSha
        (Read-CompanionScheduleUpdateChain $restored $newSha @($returnJournal)).journals.Count | Should Be 1
        if ($bridge) {
            (Get-FileHash -LiteralPath (Join-Path $journal 'bridge.new')).Hash |
                Should Be (Get-FileHash -LiteralPath (Join-Path $returnJournal 'bridge.old')).Hash
            [IO.File]::ReadAllText((Join-Path $root 'site/bin/Pcmrp.BridgeProof.dll')) | Should Be 'old site/bin/Pcmrp.BridgeProof.dll'
        }
        [IO.File]::AppendAllText((Join-Path $returnJournal 'document-host.old'),'damaged')
        { Read-CompanionScheduleUpdateChain $restored $newSha @($returnJournal) } | Should Throw 'identity'
    }
    It 'restores every installed pair on failure at step <step> with bridge=<bridge>' -TestCases @(
        @{bridge=$false;step=6},@{bridge=$true;step=6},@{bridge=$true;step=7},@{bridge=$true;step=9}
    ) {
        param($bridge,$step)
        foreach ($member in @('enrollment/CompanionEnrollment.exe','view-worker/InventoryViewWorker.exe',
            'document-worker/DocumentWorker.exe','document-host/Pcmrp.DocumentWorkerHost.exe')) {
            $newSha=Add-CompanionSetupFixture $next $content $member
        }
        if ($bridge) { $newSha=Add-CompanionSetupFixture $next $content 'site/bin/Pcmrp.BridgeProof.dll' }
        # Fail at the bridge or while replacing the manifest or gateway ownership pin.
        $script:updateFailure=$step
        $result=Update-CompanionWorker $content $journal $address $oldSha $newSha
        $result.operationSucceeded | Should Be $false
        $result.restoredVerified | Should Be $true
        (Read-CompanionInstalledOwner $address $oldSha).ids.app | Should Be $instance
    }
    It 'rejects a partial Document host change or an additional payload change before journaling: <member>' -TestCases @(
        @{member='incomplete'},@{member='document-host/Pcmrp.DocumentWorkerHost.exe.config'},
        @{member='view-host/Pcmrp.InventoryViewHost.exe'},@{member='setup-host/Pcmrp.CompanionSetup.exe'}
    ) {
        param($member)
        $newSha=Add-CompanionSetupFixture $next $content 'document-host/Pcmrp.DocumentWorkerHost.exe'
        if ($member -cne 'incomplete') {
            foreach ($name in @('enrollment/CompanionEnrollment.exe','view-worker/InventoryViewWorker.exe',
                'document-worker/DocumentWorker.exe',$member)) {
                $newSha=Add-CompanionSetupFixture $next $content $name
            }
        }
        { Update-CompanionWorker $content $journal $address $oldSha $newSha } | Should Throw
        (Test-Path -LiteralPath $journal) | Should Be $false
        Assert-MockCalled Replace-PilotUpdateFile -Scope It -Exactly 0
    }
    It 'rejects a gateway paired with an incomplete Document group or extra changes: <fault>' -TestCases @(
        @{fault='missing-view'},@{fault='with-setup'},@{fault='with-libraries'}
    ) {
        param($fault)
        $members=@('worker/InventoryServiceWorker.exe','enrollment/CompanionEnrollment.exe',
            'document-worker/DocumentWorker.exe','document-host/Pcmrp.DocumentWorkerHost.exe','site/bin/Pcmrp.BridgeProof.dll')
        if ($fault -ne 'missing-view') { $members+='view-worker/InventoryViewWorker.exe' }
        if ($fault -eq 'with-setup') { $members+='setup-host/Pcmrp.CompanionSetup.exe' }
        if ($fault -eq 'with-libraries') { $members+=@('site/bin/Microsoft.Bcl.Cryptography.dll','site/bin/System.Formats.Asn1.dll') }
        $changes=@($members | ForEach-Object { @{path=$_;before=@{sha256='A'*64};after=@{sha256='B'*64}} })
        { Get-CompanionWorkerReplacements $changes } | Should Throw 'Document host'
    }
    It 'updates the app and setup together and retains all originals with native=<native>' -TestCases @(
        @{native=$false},@{native=$true}
    ) {
        param($native)
        $newSha=Add-CompanionSetupFixture $next $content
        if ($native) { $newSha=Add-CompanionSetupFixture $next $content 'setup-host/Pcmrp.CompanionSetup.exe' }
        $result=Update-CompanionWorker $content $journal $address $oldSha $newSha
        $result.operationSucceeded | Should Be $true
        (Read-CompanionWorkerUpdateHost $address $newSha).owner.ids.app | Should Be $instance
        foreach ($name in @('worker','enrollment','manifest','owner','gateway')) {
            (Test-Path -LiteralPath (Join-Path $journal ($name+'.old'))) | Should Be $true
            (Test-Path -LiteralPath (Join-Path $journal ($name+'.new'))) | Should Be $true
        }
        [IO.File]::ReadAllText((Join-Path $root 'enrollment/CompanionEnrollment.exe')) | Should Be 'new enrollment/CompanionEnrollment.exe'
        if ($native) {
            [IO.File]::ReadAllText((Join-Path $root 'setup-host/Pcmrp.CompanionSetup.exe')) | Should Be 'new setup-host/Pcmrp.CompanionSetup.exe'
            (Test-Path -LiteralPath (Join-Path $journal 'setup.old')) | Should Be $true
            (Test-Path -LiteralPath (Join-Path $journal 'setup.new')) | Should Be $true
        }
        [IO.File]::ReadAllText((Join-Path $root 'database/data/history')) | Should Be 'retained unchanged fixture'
    }
    It 'restores prior bytes after replacement <position> fails with components=<components>' -TestCases @(
        1..4 | ForEach-Object { @{position=$_;components=1} }
        1..5 | ForEach-Object { @{position=$_;components=2} }
        1..6 | ForEach-Object { @{position=$_;components=3} }
        1..7 | ForEach-Object { @{position=$_;components=4} }
        1..8 | ForEach-Object { @{position=$_;components=5} }
        1..9 | ForEach-Object { @{position=$_;components=6} }
    ) {
        param($position,$components)
        if ($components -ge 2) { $newSha=Add-CompanionSetupFixture $next $content }
        if ($components -ge 3) { $newSha=Add-CompanionSetupFixture $next $content 'setup-host/Pcmrp.CompanionSetup.exe' }
        if ($components -ge 4) { $newSha=Add-CompanionSetupFixture $next $content 'view-worker/InventoryViewWorker.exe' }
        if ($components -ge 5) { $newSha=Add-CompanionSetupFixture $next $content 'site/bin/Pcmrp.BridgeProof.dll' }
        if ($components -ge 6) { $newSha=Add-CompanionSetupFixture $next $content 'document-worker/DocumentWorker.exe' }
        $script:updateFailure=$position
        $result=Update-CompanionWorker $content $journal $address $oldSha $newSha
        $result.operationSucceeded | Should Be $false
        $result.restoredVerified | Should Be $true
        (Read-CompanionWorkerUpdateHost $address $oldSha).owner.ids.app | Should Be $instance
        { Update-CompanionWorker $content $journal $address $oldSha $newSha } | Should Throw 'Retained'
    }
    It 'restores a retained pair when only the application replacement completed before interruption' {
        $newSha=Add-CompanionSetupFixture $next $content
        $script:updateFailure=2
        Mock Restore-CompanionWorkerUpdate { throw 'Simulated interruption before setup replacement' }
        $result=Update-CompanionWorker $content $journal $address $oldSha $newSha
        $result.restoredVerified | Should Be $false
        [IO.File]::ReadAllText((Join-Path $root 'worker/InventoryServiceWorker.exe')) | Should Be 'new worker/InventoryServiceWorker.exe'
        [IO.File]::ReadAllText((Join-Path $root 'enrollment/CompanionEnrollment.exe')) | Should Be 'old enrollment/CompanionEnrollment.exe'
        (& $script:workerRestore $journal $address $oldSha $newSha) | Should Be $true
        $null=Read-CompanionWorkerUpdateHost $address $oldSha
    }
    It 'refuses <member> replacement without app changes before writing update history' -TestCases @(
        @{member='enrollment/CompanionEnrollment.exe'},@{member='setup-host/Pcmrp.CompanionSetup.exe'},
        @{member='view-worker/InventoryViewWorker.exe'},@{member='site/bin/Pcmrp.BridgeProof.dll'},
        @{member='document-worker/DocumentWorker.exe'}
    ) {
        param($member)
        $newSha=Add-CompanionSetupFixture $next $content $member
        $oldWorker=@($previous.files | Where-Object { $_.path -ceq 'worker/InventoryServiceWorker.exe' })[0]
        $newWorker=@($next.files | Where-Object { $_.path -ceq 'worker/InventoryServiceWorker.exe' })[0]
        $newWorker.sha256=$oldWorker.sha256;$newWorker.bytes=$oldWorker.bytes
        Copy-Item -LiteralPath (Join-Path $root $oldWorker.path) -Destination (Join-Path $content ('payload/'+$oldWorker.path)) -Force
        [IO.File]::WriteAllText((Join-Path $content 'payload-manifest.json'),($next | ConvertTo-Json -Depth 8))
        $newSha=(Get-FileHash -LiteralPath (Join-Path $content 'payload-manifest.json')).Hash
        { Update-CompanionWorker $content $journal $address $oldSha $newSha } | Should Throw
        (Test-Path -LiteralPath $journal) | Should Be $false
        Assert-MockCalled Replace-PilotUpdateFile -Scope It -Exactly 0
    }
    It 'preserves unknown setup bytes before any pair restoration write' {
        $newSha=Add-CompanionSetupFixture $next $content
        $script:updateFailure=3
        Mock Restore-CompanionWorkerUpdate { throw 'Simulated interruption' }
        $null=Update-CompanionWorker $content $journal $address $oldSha $newSha
        [IO.File]::WriteAllText((Join-Path $root 'enrollment/CompanionEnrollment.exe'),'unrelated setup change')
        $calls=$script:updateCalls
        { & $script:workerRestore $journal $address $oldSha $newSha } | Should Throw 'Unexpected installed bytes'
        $script:updateCalls | Should Be $calls
        [IO.File]::ReadAllText((Join-Path $root 'enrollment/CompanionEnrollment.exe')) | Should Be 'unrelated setup change'
    }
    It 'preserves unknown native setup bytes before restoring any component' {
        $newSha=Add-CompanionSetupFixture $next $content
        $newSha=Add-CompanionSetupFixture $next $content 'setup-host/Pcmrp.CompanionSetup.exe'
        $script:updateFailure=4
        Mock Restore-CompanionWorkerUpdate { throw 'Simulated interruption' }
        $null=Update-CompanionWorker $content $journal $address $oldSha $newSha
        [IO.File]::WriteAllText((Join-Path $root 'setup-host/Pcmrp.CompanionSetup.exe'),'unrelated native change')
        $calls=$script:updateCalls
        { & $script:workerRestore $journal $address $oldSha $newSha } | Should Throw 'Unexpected installed bytes'
        $script:updateCalls | Should Be $calls
        [IO.File]::ReadAllText((Join-Path $root 'setup-host/Pcmrp.CompanionSetup.exe')) | Should Be 'unrelated native change'
    }
    It 'updates <member> with the app and retains the pair' -TestCases @(
        @{member='view-worker/InventoryViewWorker.exe';journalName='view'},
        @{member='document-worker/DocumentWorker.exe';journalName='document'}
    ) {
        param($member,$journalName)
        $newSha=Add-CompanionSetupFixture $next $content $member
        $result=Update-CompanionWorker $content $journal $address $oldSha $newSha
        $result.operationSucceeded | Should Be $true
        $result.disabledVerified | Should Be $true
        foreach ($name in @('worker',$journalName,'manifest','owner','gateway')) {
            foreach ($side in @('old','new')) {
                (Test-Path -LiteralPath (Join-Path $journal ($name+'.'+$side))) | Should Be $true
            }
        }
        [IO.File]::ReadAllText((Join-Path $root $member)) | Should Be ('new '+$member)
        [IO.File]::ReadAllText((Join-Path $root 'enrollment/CompanionEnrollment.exe')) | Should Be 'old enrollment/CompanionEnrollment.exe'
        [IO.File]::ReadAllText((Join-Path $root 'database/data/history')) | Should Be 'retained unchanged fixture'
        { Restore-CompanionWorkerUpdate $journal $address $oldSha $newSha } | Should Throw 'Completed'
    }
    It 'preserves unrelated calculation-worker bytes before any interrupted restoration write' {
        $newSha=Add-CompanionSetupFixture $next $content 'view-worker/InventoryViewWorker.exe'
        $script:updateFailure=3
        Mock Restore-CompanionWorkerUpdate { throw 'Simulated interruption' }
        $result=Update-CompanionWorker $content $journal $address $oldSha $newSha
        $result.restoredVerified | Should Be $false
        [IO.File]::WriteAllText((Join-Path $root 'view-worker/InventoryViewWorker.exe'),'unrelated view change')
        $calls=$script:updateCalls
        { & $script:workerRestore $journal $address $oldSha $newSha } | Should Throw 'Unexpected installed bytes'
        $script:updateCalls | Should Be $calls
        [IO.File]::ReadAllText((Join-Path $root 'view-worker/InventoryViewWorker.exe')) | Should Be 'unrelated view change'
    }
    It 'can restore an interrupted attempt with the new root pin and old gateway pin' {
        $script:updateFailure=4
        Mock Restore-CompanionWorkerUpdate { throw 'Simulated process interruption before repair' }
        $result=Update-CompanionWorker $content $journal $address $oldSha $newSha
        $result.restoredVerified | Should Be $false
        (Read-PilotJson (Join-Path $root 'ownership.json')).packageIdentity | Should Be $newSha
        (Read-PilotJson (Join-Path $root 'admin/gateway/ownership.json')).packageIdentity | Should Be $oldSha
        (& $script:workerRestore $journal $address $oldSha $newSha) | Should Be $true
        $null=Read-CompanionWorkerUpdateHost $address $oldSha
    }
    It 'preserves prepared-unused requests through real status inspection during interrupted restoration' {
        $path=Join-Path $root 'admin/gateway/ownership.json'
        $gateway=Read-PilotJson $path
        $gateway.preparations=@{app='a'*32;database='b'*32}
        [IO.File]::WriteAllText($path,($gateway | ConvertTo-Json -Depth 8))
        Mock Assert-CompanionGatewayConfiguration {}
        Mock Read-PilotIisState { @{stopped=$true;publicWithdrawn=$true;blockEffective=$true} }
        Mock Get-CompanionOwnedService { @{State='Stopped'} }
        Mock Read-CompanionStoppedState {
            $expected=if ($Profile -ceq 'app') { 'a'*32 } else { 'b'*32 }
            if ($PreparationRequest -cne $expected) { throw 'Lost prepared-unused request' }
            @{kind='prepared-unused';preparationRequest=$PreparationRequest}
        }
        Mock Read-CompanionGatewayStatus { & $script:workerStatus $Owner $Gateway }
        $script:updateFailure=4
        $result=Update-CompanionWorker $content $journal $address $oldSha $newSha
        $result.restoredVerified | Should Be $true
    }
    It 'refuses unknown installed bytes before making any restoration write' {
        $script:updateFailure=4
        Mock Restore-CompanionWorkerUpdate { throw 'Simulated interruption' }
        $null=Update-CompanionWorker $content $journal $address $oldSha $newSha
        [IO.File]::WriteAllText((Join-Path $root 'worker/InventoryServiceWorker.exe'),'unrelated administrator change')
        $calls=$script:updateCalls
        { & $script:workerRestore $journal $address $oldSha $newSha } | Should Throw 'Unexpected installed bytes'
        $script:updateCalls | Should Be $calls
        [IO.File]::ReadAllText((Join-Path $root 'worker/InventoryServiceWorker.exe')) | Should Be 'unrelated administrator change'
    }
    It 'requires verified containment before creating update history' {
        Mock Read-CompanionGatewayStatus { @{disabledVerified=$false} }
        { Update-CompanionWorker $content $journal $address $oldSha $newSha } | Should Throw 'verified stopped'
        (Test-Path -LiteralPath $journal) | Should Be $false
        Assert-MockCalled Replace-PilotUpdateFile -Scope It -Exactly 0
    }
    It 'rejects a running phase even if a stale status appears disabled' {
        Mock Read-CompanionGatewayEnrollment { @{phase='ready'} }
        { Update-CompanionWorker $content $journal $address $oldSha $newSha } | Should Throw 'explicit Disable'
        Assert-MockCalled Replace-PilotUpdateFile -Scope It -Exactly 0
    }
    It 'rejects dependency changes and any other payload member' {
        $next.python=@{version='changed'}
        { Get-ServiceUpdateFiles $previous $next 'companion' } | Should Throw 'dependencies'
        $next.python=$previous.python
        $next.files[1]=@{path=$next.files[1].path;bytes=123;sha256='F'*64}
        { Get-ServiceUpdateFiles $previous $next 'companion' } | Should Throw 'unapproved'
    }
    It 'admits matched gateway crypto updates through both manifest gates, in either direction' {
        $nextBridge=@($next.files | Where-Object path -ceq 'site/bin/Pcmrp.BridgeProof.dll')[0]
        $nextBridge.sha256='C'*64
        foreach ($dependency in @('Microsoft.Bcl.Cryptography.dll','System.Formats.Asn1.dll')) {
            $path='site/bin/'+$dependency
            $previous.files+=@{path=$path;bytes=10;sha256='A'*64}
            $next.files+=@{path=$path;bytes=12;sha256='B'*64}
        }
        foreach ($direction in @(@{old=$previous;new=$next},@{old=$next;new=$previous})) {
            $changes=@(Get-ServiceUpdateFiles $direction.old $direction.new 'companion')
            $matched=@(Get-CompanionWorkerReplacements $changes)
            ($matched.name -join ',') | Should Be 'worker,bridge,bridge-crypto,bridge-asn'
        }
        $changed=@(Get-ServiceUpdateFiles $previous $next 'companion')
        { Get-CompanionWorkerReplacements @($changed | Where-Object path -cne 'site/bin/System.Formats.Asn1.dll') } | Should Throw 'matching gateway'
    }
    It 'proves the complete ordered package chain without changing installed state with bridge=<bridge>' -TestCases @(@{bridge=$false},@{bridge=$true}) {
        param($bridge)
        if ($bridge) { $newSha=Add-CompanionSetupFixture $next $content 'site/bin/Pcmrp.BridgeProof.dll' }
        (Update-CompanionWorker $content $journal $address $oldSha $newSha).operationSucceeded | Should Be $true
        $middle=$newSha
        $workerPath=Join-Path $content 'payload/worker/InventoryServiceWorker.exe'
        [IO.File]::WriteAllText($workerPath,'third worker revision')
        $row=@($next.files | Where-Object path -CEQ 'worker/InventoryServiceWorker.exe')[0]
        $row.sha256=(Get-FileHash -LiteralPath $workerPath).Hash;$row.bytes=(Get-Item -LiteralPath $workerPath).Length
        [IO.File]::WriteAllText((Join-Path $content 'payload-manifest.json'),($next | ConvertTo-Json -Depth 8))
        $last=(Get-FileHash -LiteralPath (Join-Path $content 'payload-manifest.json')).Hash
        $second=Join-Path $base 'second-journal'
        (Update-CompanionWorker $content $second $address $middle $last).operationSucceeded | Should Be $true
        $current=Read-CompanionInstalledOwner $address $last
        $calls=$script:updateCalls
        $chain=Read-CompanionScheduleUpdateChain $current $oldSha @($journal,$second)
        $chain.previousOwner.state.packageIdentity | Should Be $oldSha
        $chain.journals.Count | Should Be 2
        if ($bridge) {
            foreach ($side in @('old','new')) { (Test-Path -LiteralPath (Join-Path $journal ('bridge.'+$side))) | Should Be $true }
            [IO.File]::ReadAllText((Join-Path $root 'site/bin/Pcmrp.BridgeProof.dll')) | Should Be 'new site/bin/Pcmrp.BridgeProof.dll'
        }
        { Read-CompanionScheduleUpdateChain $current $oldSha @($second,$journal) } | Should Throw 'chain'
        { Read-CompanionScheduleUpdateChain $current $oldSha @($journal) } | Should Throw 'end'
        { Read-CompanionScheduleUpdateChain $current $oldSha @($journal,$journal) } | Should Throw 'chain'
        $script:updateCalls | Should Be $calls
    }
    It 'refuses damaged or unrelated completed update evidence: <fault>' -TestCases @(
        @{fault='completion'},@{fault='archive'},@{fault='source'},@{fault='owner'},@{fault='gateway'},@{fault='permissions'}
    ) {
        param($fault)
        $null=Update-CompanionWorker $content $journal $address $oldSha $newSha
        $current=Read-CompanionInstalledOwner $address $newSha
        switch ($fault) {
            'completion' { [IO.File]::WriteAllText((Join-Path $journal 'complete.json'),'{}') }
            'archive' { [IO.File]::AppendAllText((Join-Path $journal 'worker.old'),'changed') }
            'source' { $current.state.enrollment.source=[guid]::NewGuid().ToString('D') }
            'owner' { $current.state.token=[guid]::NewGuid().ToString('N') }
            'gateway' {
                $path=Join-Path $root 'admin/gateway/ownership.json';$value=Read-PilotJson $path
                $value.client='192.0.2.12';[IO.File]::WriteAllText($path,($value | ConvertTo-Json -Depth 8))
            }
            'permissions' { Mock Assert-PilotStagePermissions { throw 'Changed journal permissions' } }
        }
        $calls=$script:updateCalls
        { Read-CompanionScheduleUpdateChain $current $oldSha @($journal) } | Should Throw
        $script:updateCalls | Should Be $calls
    }
    It 'retains evidence when rollback cannot verify stopped resources' {
        $script:updateFailure=2
        Mock Read-CompanionGatewayStatus {
            @{disabledVerified=(-not $script:updateFailed)}
        }
        $result=Update-CompanionWorker $content $journal $address $oldSha $newSha
        $result.operationSucceeded | Should Be $false
        $result.restoredVerified | Should Be $false
        $result.restoreError | Should Match 'verified stopped'
        (Test-Path -LiteralPath (Join-Path $journal 'prepared.json')) | Should Be $true
        (Test-Path -LiteralPath (Join-Path $journal 'complete.json')) | Should Be $false
    }
}
