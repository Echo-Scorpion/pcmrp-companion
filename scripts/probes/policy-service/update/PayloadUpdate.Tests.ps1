# Real temporary NTFS file replacement; host/service/administrator boundaries
# are mocked. No installed payload, SQL data, IIS or account is changed.
$source=Split-Path $PSScriptRoot -Parent
$tokens=$null; $errors=$null
foreach ($path in @((Join-Path $source 'HostPackage.ps1'),(Join-Path $source 'HostSecurity.ps1'),
    (Join-Path $source 'HostRuntime.ps1'),(Join-Path $source 'Set-UpPilotHost.ps1'),(Join-Path $source 'Build-PilotPackage.ps1'),(Join-Path $PSScriptRoot 'PayloadUpdate.ps1'))) {
    $ast=[Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Update source syntax failed.' }
    foreach ($function in $ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]},$true)) {
        . ([scriptblock]::Create($function.Extent.Text))
    }
}
$script:actualReplace=(Get-Command Replace-PilotUpdateFile).ScriptBlock
$script:actualRestore=(Get-Command Restore-PilotUpdate).ScriptBlock
$script:actualWriteJson=(Get-Command Write-PilotNewJson).ScriptBlock

Describe 'Pinned payload update transaction' {
    BeforeEach {
        Mock Restore-PilotUpdate { & $script:actualRestore $Root $Journal $Address $PreviousSha256 $NextSha256 }
        Mock Write-PilotNewJson { & $script:actualWriteJson $Path $Value }
        $base=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $root=Join-Path $base 'installed'; $content=Join-Path $base 'content'; $journal=Join-Path $base 'journal'
        $address='192.0.2.10'; $instance=[guid]::NewGuid().ToString('D')
        $paths=@('worker/PilotServiceWorker.exe','report-worker/PilotReportWorker.exe','enrollment/PilotBackendEnrollment.exe',
            'service/Pcmrp.PilotService.exe','database-service/Pcmrp.PilotDatabase.exe','report-host/Pcmrp.ReportHost.exe',
            'setup-host/Pcmrp.PilotSetup.exe','site/bin/Pcmrp.BridgeProof.dll','postgres/bin/pg_ctl.exe','postgres/bin/initdb.exe',
            'postgres/bin/postgres.exe','enrollment/_internal/base_library.zip')
        $allowed=@('database-service/Pcmrp.PilotDatabase.exe','service/Pcmrp.PilotService.exe','setup-host/Pcmrp.PilotSetup.exe',
            'enrollment/PilotBackendEnrollment.exe','enrollment/_internal/base_library.zip')
        $oldFiles=@(); $newFiles=@()
        foreach ($path in $paths) {
            $before=Join-Path $root $path; $after=Join-Path $content ('payload/'+$path)
            foreach ($file in @($before,$after)) { New-Item -ItemType Directory -Path (Split-Path $file -Parent) -Force | Out-Null }
            [IO.File]::WriteAllText($before,('old fixture '+$path))
            [IO.File]::WriteAllText($after,($(if ($path -in $allowed) { 'new fixture ' } else { 'old fixture ' })+$path))
            $oldFiles+=@{path=$path;bytes=(Get-Item $before).Length;sha256=(Get-FileHash $before).Hash}
            $newFiles+=@{path=$path;bytes=(Get-Item $after).Length;sha256=(Get-FileHash $after).Hash}
        }
        $prior=@{schema='pilot-payload-1';synthetic=$true;stage='inputs-only';python=@{version='synthetic'};postgresql=@{version='synthetic'};runtimeLockSha256=('A'*64);buildLockSha256=('B'*64);files=$oldFiles}
        $next=@{}; foreach ($key in $prior.Keys) { $next[$key]=$prior[$key] }; $next.files=$newFiles
        Write-PilotNewJson (Join-Path $root 'payload-manifest.json') $prior
        Write-PilotNewJson (Join-Path $content 'payload-manifest.json') $next
        $oldSha=(Get-FileHash (Join-Path $root 'payload-manifest.json')).Hash
        $newSha=(Get-FileHash (Join-Path $content 'payload-manifest.json')).Hash
        Write-PilotNewJson (Join-Path $root 'ownership.json') @{
            phase='disabled';instanceId=$instance;root=$root;address=$address;packageIdentity=$oldSha;observedAtUtc='2026-10-02T00:00:00Z'
        }
        $oldOwner=[IO.File]::ReadAllBytes((Join-Path $root 'ownership.json'))
        foreach ($name in @('database/data/retained','runtime/reports/captured.pdf','backend/backend.json')) {
            $path=Join-Path $root $name
            New-Item -ItemType Directory -Path (Split-Path $path -Parent) -Force | Out-Null
            [IO.File]::WriteAllText($path,'retain exact fixture bytes')
        }
        Mock Assert-PilotUpdateDisabled {}
        Mock Assert-PilotStagePermissions {}
        Mock Assert-PilotDescriptor {}
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path -ErrorAction Stop | Out-Null }
        Mock Read-PilotHostState {
            $value=Read-PilotJson (Join-Path $Root 'ownership.json')
            if ($value.packageIdentity -cne $ManifestSha256 -or $value.root -cne $Root -or $value.address -cne $Address) { throw 'Fixture ownership differs.' }
            return $value
        }
        $script:replacementCalls=0; $script:failReplacement=0; $script:failedOnce=$false
        Mock Replace-PilotUpdateFile {
            $script:replacementCalls++
            if (-not $script:failedOnce -and $script:replacementCalls -eq $script:failReplacement) {
                $script:failedOnce=$true; throw 'Injected replacement failure'
            }
            & $script:actualReplace $Source $Target $Before $After
        }
    }
    It 'updates only reviewed files and preserves the old payload and ownership snapshots' {
        $result=Update-PilotPayload $root $content $journal $address $oldSha $newSha
        $result.operationSucceeded | Should Be $true
        $result.disabledVerified | Should Be $true
        $result.changedPayloadFiles | Should Be 5
        (Read-PilotPayload $root (Join-Path $root 'payload-manifest.json') $newSha).files.Count | Should Be 12
        (Read-PilotJson (Join-Path $root 'ownership.json')).instanceId | Should Be $instance
        [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $journal 'ownership.old'))) | Should Be ([Convert]::ToBase64String($oldOwner))
        foreach ($name in @('database/data/retained','runtime/reports/captured.pdf','backend/backend.json')) {
            [IO.File]::ReadAllText((Join-Path $root $name)) | Should Be 'retain exact fixture bytes'
        }
        { Restore-PilotUpdate $root $journal $address $oldSha $newSha } | Should Throw 'Completed updates'
        { Update-PilotPayload $root $content $journal $address $oldSha $newSha } | Should Throw
    }
    It 'restores every earlier replacement when write <position> fails' -TestCases @(1..7 | ForEach-Object { @{position=$_} }) {
        param($position)
        $script:failReplacement=$position
        $result=Update-PilotPayload $root $content $journal $address $oldSha $newSha
        $result.operationSucceeded | Should Be $false
        $result.error | Should Be 'Injected replacement failure'
        $result.rollbackVerified | Should Be $true
        $null=Read-PilotPayload $root (Join-Path $root 'payload-manifest.json') $oldSha
        [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $root 'ownership.json'))) | Should Be ([Convert]::ToBase64String($oldOwner))
        { Update-PilotPayload $root $content $journal $address $oldSha $newSha } | Should Throw 'Retained update'
    }
    It 'can repair an interrupted partial replacement using only its retained snapshots' {
        $script:failReplacement=3
        Mock Restore-PilotUpdate { throw 'Simulated process interruption before rollback' }
        $result=Update-PilotPayload $root $content $journal $address $oldSha $newSha
        $result.operationSucceeded | Should Be $false
        $result.rollbackVerified | Should Be $false
        $result.rollbackError | Should Be 'Simulated process interruption before rollback'
        (& $script:actualRestore $root $journal $address $oldSha $newSha) | Should Be $true
        $null=Read-PilotPayload $root (Join-Path $root 'payload-manifest.json') $oldSha
    }
    It 'restores original ownership after all replacements succeed but final verification fails' {
        $script:finalCheckFailed=$false
        Mock Assert-PilotUpdateDisabled {
            if ($script:replacementCalls -eq 7 -and -not $script:finalCheckFailed) {
                $script:finalCheckFailed=$true
                throw 'Injected final verification failure'
            }
        }
        $result=Update-PilotPayload $root $content $journal $address $oldSha $newSha
        $result.operationSucceeded | Should Be $false
        $result.error | Should Be 'Injected final verification failure'
        $result.rollbackError | Should BeNullOrEmpty
        $result.rollbackVerified | Should Be $true
        $script:replacementCalls | Should Be 14
        $null=Read-PilotPayload $root (Join-Path $root 'payload-manifest.json') $oldSha
        [Convert]::ToBase64String([IO.File]::ReadAllBytes((Join-Path $root 'ownership.json'))) | Should Be ([Convert]::ToBase64String($oldOwner))
    }
    It 'retains the verified new payload and permits explicit repair if completion receipt creation fails' {
        Mock Write-PilotNewJson {
            if ([IO.Path]::GetFileName($Path) -clike 'completion-*.pending.json') {
                [IO.File]::WriteAllText($Path,'{"schema":')
                throw 'Injected receipt storage failure'
            }
            & $script:actualWriteJson $Path $Value
        }
        { Update-PilotPayload $root $content $journal $address $oldSha $newSha } | Should Throw 'receipt storage failure'
        $null=Read-PilotPayload $root (Join-Path $root 'payload-manifest.json') $newSha
        Test-Path -LiteralPath (Join-Path $journal 'prepared.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $journal 'complete.json') | Should Be $false
        @(Get-ChildItem -LiteralPath $journal -Filter 'completion-*.pending.json').Count | Should Be 1
        (Restore-PilotUpdate $root $journal $address $oldSha $newSha) | Should Be $true
        $null=Read-PilotPayload $root (Join-Path $root 'payload-manifest.json') $oldSha
    }
    It 'refuses unknown intervening bytes without replacing any rollback target' {
        $script:failReplacement=3
        Mock Restore-PilotUpdate { throw 'hold for inspection' }
        $null=Update-PilotPayload $root $content $journal $address $oldSha $newSha
        $target=Join-Path $root 'service/Pcmrp.PilotService.exe'
        [IO.File]::WriteAllText($target,'unexpected intervening change')
        $beforeCalls=$script:replacementCalls
        { & $script:actualRestore $root $journal $address $oldSha $newSha } | Should Throw 'Unexpected installed bytes'
        $script:replacementCalls | Should Be $beforeCalls
        [IO.File]::ReadAllText($target) | Should Be 'unexpected intervening change'
    }
    It 'makes no update directory when the host is not safely disabled' {
        Mock Assert-PilotUpdateDisabled { throw 'Host is active' }
        { Update-PilotPayload $root $content $journal $address $oldSha $newSha } | Should Throw 'Host is active'
        Test-Path -LiteralPath $journal | Should Be $false
    }
    It 'rejects corrupt installed payload before snapshot or replacement' {
        [IO.File]::WriteAllText((Join-Path $root 'worker/PilotServiceWorker.exe'),'unexpected')
        { Update-PilotPayload $root $content $journal $address $oldSha $newSha } | Should Throw 'payload file differs'
        Test-Path -LiteralPath $journal | Should Be $false
    }
    It 'rejects dependency changes and any unapproved added removed or changed member' {
        $changed=($next | ConvertTo-Json -Depth 8 | ConvertFrom-Json)
        $changed.python.version='other'
        { Get-PilotUpdateFiles $prior $changed } | Should Throw 'dependencies'
        $changed=($next | ConvertTo-Json -Depth 8 | ConvertFrom-Json)
        $changed.files=$changed.files[0..10]
        { Get-PilotUpdateFiles $prior $changed } | Should Throw 'add or remove'
        $changed=($next | ConvertTo-Json -Depth 8 | ConvertFrom-Json)
        $changed.files[0].sha256='C'*64
        { Get-PilotUpdateFiles $prior $changed } | Should Throw 'unapproved'
        $changed.files[0].path='worker/other.exe'
        { Get-PilotUpdateFiles $prior $changed } | Should Throw 'inventory'
    }
    It 'builds a separately pinned updater without invoking host operations' {
        $delivery=Join-Path $base 'delivery'
        $null=New-PilotHostPackage $content $newSha $delivery $source
        $builder=Join-Path $PSScriptRoot 'Build-PilotUpdate.ps1'
        $output=& powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File $builder -PackageDirectory $delivery -PreviousManifestSha256 $oldSha -NextManifestSha256 $newSha
        $LASTEXITCODE | Should Be 0
        $receipt=($output -join "`n") | ConvertFrom-Json
        $path=Join-Path $delivery 'UpdatePolicyPilot.ps1'
        (Get-FileHash -LiteralPath $path).Hash | Should Be $receipt.launcherSha256
        $text=[IO.File]::ReadAllText($path)
        $text.Contains($oldSha) | Should Be $true
        $text.Contains($newSha) | Should Be $true
        $parseErrors=$null; $parseTokens=$null
        $null=[Management.Automation.Language.Parser]::ParseFile($path,[ref]$parseTokens,[ref]$parseErrors)
        $parseErrors.Count | Should Be 0
        Test-Path -LiteralPath $journal | Should Be $false
        (Get-FileHash -LiteralPath (Join-Path $root 'payload-manifest.json')).Hash | Should Be $oldSha
    }
}
