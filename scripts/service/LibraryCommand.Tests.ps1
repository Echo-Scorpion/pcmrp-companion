# Real create-only request/history files; OS readiness, ACL transitions and SCM
# are substituted. No installed service, credential, source or cloud is accessed.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
. (Join-Path $PSScriptRoot '../probes/policy-service/update/PayloadUpdate.ps1')
$script:libraryCommandCopy=(Get-Command Copy-PilotUpdateFile).ScriptBlock
foreach ($name in @('HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostLibraryCredential','HostLibraryAcquisition','HostLibraryCommand')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
if (-not (Get-Command Read-CompanionLibraryCommandReady -ErrorAction SilentlyContinue)) {
    function Read-CompanionLibraryCommandReady { throw 'Verified gateway readiness required' }
}
if (-not (Get-Command Read-CompanionGatewayEnrollment -ErrorAction SilentlyContinue)) {
    function Read-CompanionGatewayEnrollment { throw 'Verified gateway ownership required' }
}
if (-not (Get-Command Assert-CompanionWorkerUpdateStopped -ErrorAction SilentlyContinue)) {
    function Assert-CompanionWorkerUpdateStopped { throw 'Verified stopped gateway required' }
}

function Complete-LibraryCommandFixture($Owner, $Worker, [string]$Attempt, [switch]$Failed) {
    $record=Read-CompanionLibraryCommandRecord $Owner $Worker $Attempt
    $directory=Join-Path $Owner.root ('runtime/library/attempts/'+$Attempt)
    New-Item -ItemType Directory -Path $directory | Out-Null
    $request=[ordered]@{schema='companion-library-request-1';attempt_id=$Attempt}
    foreach ($name in $Worker.template.Keys) { if ($name -cne 'schema') { $request[$name]=$Worker.template[$name] } }
    Write-PilotNewJson (Join-Path $directory 'request.json') $request
    $digest=(Get-FileHash -LiteralPath (Join-Path $directory 'request.json')).Hash.ToLowerInvariant()
    $exit=if ($Failed) { 7 } else { 0 }
    Write-PilotNewJson (Join-Path $directory 'process.json') @{
        schema='companion-library-process-1';attempt_id=$Attempt;configuration_sha256=$digest;
        deadline_seconds=900;maximum_memory_bytes=2147483648;worker_started=$true;job_empty=$true;
        forced_stop=$false;exit_code=$exit;deadline_expired=$false;cancelled=$false
    }
    Write-PilotNewJson (Join-Path $directory 'owner-started.json') @{schema='companion-library-owner-1';configuration_sha256=$digest}
    Write-PilotNewJson (Join-Path $directory 'owner-finished.json') @{
        schema='companion-library-owner-finished-1';configuration_sha256=$digest;
        process_sha256=(Get-FileHash -LiteralPath (Join-Path $directory 'process.json')).Hash.ToLowerInvariant()
    }
    Write-PilotNewJson (Join-Path $Owner.root ('runtime/library/commands/'+$Attempt+'.json')) @{
        schema='companion-library-command-result-1';instance_id=$record.command.instance_id;resource_id=$record.command.resource_id;
        boot_id=$record.command.boot_id;worker_configuration_sha256=$record.command.worker_configuration_sha256;
        attempt_id=$Attempt;request_sha256=$record.sha256;job_empty=$true;normal_exit=(-not $Failed);exit_code=$exit;published=$false
    }
    return $directory
}

Describe 'Boot-bound library command ownership' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        foreach ($directory in @('backend','admin','runtime/library/attempts','runtime/library/commands')) {
            New-Item -ItemType Directory -Path (Join-Path $root $directory) -Force | Out-Null
        }
        $instance=[guid]::NewGuid().ToString('D');$resource=[guid]::NewGuid().ToString('D')
        $boot=[guid]::NewGuid().ToString('D');$attempt=[guid]::NewGuid().ToString('N')
        $owner=@{root=$root;ids=@{app=$instance;source=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D')};
            state=@{packageIdentity=('A'*64)};plan=@{}}
        $worker=@{configurationSha256=('b'*64);packages=@('A'*64);
            template=[ordered]@{schema='companion-library-worker-1';instance_id=$instance;resource_id=$resource;
                drive_id='test-drive';folder_id='test-folder';download_host='test.sharepoint.com';
                tenant_id=[guid]::NewGuid().ToString('D');application_id=[guid]::NewGuid().ToString('D');
                certificate_thumbprint=('C'*40);certificate_sha256=('d'*64);deadline_seconds=900}}
        $script:commandBoot=$boot;$script:commandReady=$true;$script:commandStopped=$false
        Mock Read-CompanionLibraryCommandReady {
            if (-not $script:commandReady) { throw 'Backend is not ready' }
            return @{boot_id=$script:commandBoot}
        }
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path | Out-Null }
        Mock Assert-PilotTreeAccess {}
        Mock Assert-PilotDescriptor {}
        Mock Set-PilotTreeAccess {}
        Mock Set-Acl {}
        Mock Copy-PilotUpdateFile { & $script:libraryCommandCopy $Source $Target $Sha256 }
        Mock Read-CompanionGatewayEnrollment { @{phase='disabled'} }
        Mock Assert-CompanionWorkerUpdateStopped { if (-not $script:commandStopped) { throw 'Backend is not stopped' } }
        Mock Read-CompanionCleanup { @{bootToken=([guid]$script:commandBoot).ToString('N');jobEmpty=$true;forcedStop=$false} }
    }
    It 'submits only one fixed command for this ready boot without starting a worker itself' {
        $result=Submit-CompanionLibraryCommand $owner $worker $attempt
        $result.submitted | Should Be $true
        $live=Join-Path $root 'backend/library-acquisition.json'
        $request=Read-PilotRuntimeJson $live
        $request.schema | Should Be 'companion-library-command-1'
        $request.attempt_id | Should Be $attempt
        $request.boot_id | Should Be $boot
        $request.resource_id | Should Be $resource
        $request.worker_configuration_sha256 | Should Be ('b'*64)
        (Get-FileHash -LiteralPath $live).Hash.ToLowerInvariant() | Should Be $result.requestSha256
        (Test-Path -LiteralPath (Join-Path $root ('runtime/library/attempts/'+$attempt))) | Should Be $false
        { Submit-CompanionLibraryCommand $owner $worker ([guid]::NewGuid().ToString('N')) } | Should Throw 'retains work'
    }
    It 'refuses offline admission before creating command history' {
        $script:commandReady=$false
        { Submit-CompanionLibraryCommand $owner $worker $attempt } | Should Throw 'not ready'
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-commands')) | Should Be $false
    }
    It 'rejects a boolean schema in otherwise hash-consistent retained command bytes' {
        $null=Submit-CompanionLibraryCommand $owner $worker $attempt
        $directory=Join-Path $root ('admin/library-commands/'+$attempt)
        $request=Join-Path $directory 'request.json'
        $value=Read-PilotRuntimeJson $request;$value.schema=$true
        [IO.File]::WriteAllText($request,($value | ConvertTo-Json -Compress))
        $digest=(Get-FileHash -LiteralPath $request).Hash.ToLowerInvariant()
        foreach ($name in @('submission','submitted')) {
            $path=Join-Path $directory ($name+'.json');$value=Read-PilotRuntimeJson $path
            $value.requestSha256=$digest
            [IO.File]::WriteAllText($path,($value | ConvertTo-Json -Compress))
        }
        { Read-CompanionLibraryCommandRecord $owner $worker $attempt } | Should Throw
    }
    It 'preserves an unresolved fence instead of issuing another command: <member>' -TestCases @(
        @{member='runtime/library/pending.json'},@{member='runtime/library/halted.json'},
        @{member='backend/library-acquisition.json.pending'},@{member='backend/library-acquisition.json'}
    ) {
        param($member)
        $path=Join-Path $root $member
        [IO.File]::WriteAllText($path,'retained')
        { Submit-CompanionLibraryCommand $owner $worker $attempt } | Should Throw 'retains work'
        [IO.File]::ReadAllText($path) | Should Be 'retained'
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-commands')) | Should Be $false
    }
    It 'distinguishes submitted, running and normally stopped work without publishing it' {
        $submitted=Submit-CompanionLibraryCommand $owner $worker $attempt
        (Read-CompanionLibraryCommandStatus $owner $worker $attempt).state | Should Be 'submitted'
        $pending=Join-Path $root 'runtime/library/pending.json'
        Write-PilotNewJson $pending @{
            schema='companion-library-command-pending-1';instance_id=$instance;resource_id=$resource;boot_id=$boot;
            worker_configuration_sha256=('b'*64);attempt_id=$attempt;request_sha256=$submitted.requestSha256
        }
        (Read-CompanionLibraryCommandStatus $owner $worker $attempt).state | Should Be 'running'
        $null=Complete-LibraryCommandFixture $owner $worker $attempt
        # The consumer removes its fence only after the durable result closes.
        Remove-Item -LiteralPath $pending
        $status=Read-CompanionLibraryCommandStatus $owner $worker $attempt
        $status.state | Should Be 'completed'
        $status.cleanupVerified | Should Be $true
        $status.published | Should Be $false
        $status.publicationVerificationRequired | Should Be $true
        (Test-Path -LiteralPath (Join-Path $root 'library')) | Should Be $false
    }
    It 'preserves a failed producer as failed with verified cleanup and no replay' {
        $null=Submit-CompanionLibraryCommand $owner $worker $attempt
        $null=Complete-LibraryCommandFixture $owner $worker $attempt -Failed
        $status=Read-CompanionLibraryCommandStatus $owner $worker $attempt
        $status.state | Should Be 'failed'
        $status.cleanupVerified | Should Be $true
        $status.normalExit | Should Be $false
        { Submit-CompanionLibraryCommand $owner $worker ([guid]::NewGuid().ToString('N')) } | Should Throw 'retains work'
    }
    It 'rejects altered terminal evidence without retiring or issuing work: <fault>' -TestCases @(
        @{fault='job'},@{fault='boot'},@{fault='result-type'},@{fault='request'},@{fault='owner'},@{fault='duplicate'}
    ) {
        param($fault)
        $null=Submit-CompanionLibraryCommand $owner $worker $attempt
        $directory=Complete-LibraryCommandFixture $owner $worker $attempt
        $path=Join-Path $root ('runtime/library/commands/'+$attempt+'.json')
        if ($fault -eq 'job') { $path=Join-Path $directory 'process.json' }
        if ($fault -eq 'request') { $path=Join-Path $directory 'request.json' }
        if ($fault -eq 'owner') { $path=Join-Path $directory 'owner-finished.json' }
        $value=Read-PilotRuntimeJson $path
        if ($fault -eq 'job') { $value.job_empty=$false }
        if ($fault -eq 'boot') { $value.boot_id=[guid]::NewGuid().ToString('D') }
        if ($fault -eq 'result-type') { $value.schema=$true }
        if ($fault -eq 'request') { $value.resource_id=[guid]::NewGuid().ToString('D') }
        if ($fault -eq 'owner') { $value.process_sha256='0'*64 }
        $text=$value | ConvertTo-Json -Compress
        if ($fault -eq 'duplicate') { $text=$text.TrimEnd('}')+',"published":false}' }
        [IO.File]::WriteAllText($path,$text)
        { Read-CompanionLibraryCommandStatus $owner $worker $attempt } | Should Throw
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-acquisition.json')) | Should Be $true
        (Test-Path -LiteralPath (Join-Path $root ('admin/library-commands/'+$attempt+'/retired.json'))) | Should Be $false
    }
    It 'requires stopped containment, then preserves and retires the exact command before the next boot' {
        $submitted=Submit-CompanionLibraryCommand $owner $worker $attempt
        $null=Complete-LibraryCommandFixture $owner $worker $attempt
        { Retire-CompanionLibraryCommand $owner $worker $attempt } | Should Throw 'not stopped'
        $script:commandStopped=$true
        $retired=Retire-CompanionLibraryCommand $owner $worker $attempt
        $retired.retired | Should Be $true
        $live=Join-Path $root 'backend/library-acquisition.json'
        (Test-Path -LiteralPath $live) | Should Be $false
        $archive=Join-Path $root ('admin/library-commands/'+$attempt+'/retired-command.json')
        (Get-FileHash -LiteralPath $archive).Hash.ToLowerInvariant() | Should Be $submitted.requestSha256
        $script:commandBoot=[guid]::NewGuid().ToString('D')
        $next=[guid]::NewGuid().ToString('N')
        (Submit-CompanionLibraryCommand $owner $worker $next).submitted | Should Be $true
        (Read-CompanionLibraryCommandStatus $owner $worker $attempt).state | Should Be 'retired'
        (Read-PilotRuntimeJson $live).attempt_id | Should Be $next
        (Test-Path -LiteralPath (Join-Path $root ('runtime/library/attempts/'+$next))) | Should Be $false
    }
    It 'leaves an unexposed pending command when the boot changes during submission' {
        $script:readyReads=0
        Mock Read-CompanionLibraryCommandReady {
            $script:readyReads++
            if ($script:readyReads -gt 1) { return @{boot_id=[guid]::NewGuid().ToString('D')} }
            return @{boot_id=$script:commandBoot}
        }
        { Submit-CompanionLibraryCommand $owner $worker $attempt } | Should Throw 'boot changed'
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-acquisition.json')) | Should Be $false
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-acquisition.json.pending')) | Should Be $true
        { Submit-CompanionLibraryCommand $owner $worker ([guid]::NewGuid().ToString('N')) } | Should Throw 'retains work'
    }
    It 'preserves an interrupted retirement and refuses to repeat or bypass it' {
        $submitted=Submit-CompanionLibraryCommand $owner $worker $attempt
        $null=Complete-LibraryCommandFixture $owner $worker $attempt
        $script:commandStopped=$true
        Mock Copy-PilotUpdateFile {
            if ([IO.Path]::GetFileName($Target) -ceq 'process.saved.json') { throw 'Inert interrupted copy' }
            & $script:libraryCommandCopy $Source $Target $Sha256
        }
        { Retire-CompanionLibraryCommand $owner $worker $attempt } | Should Throw 'interrupted copy'
        $live=Join-Path $root 'backend/library-acquisition.json'
        (Get-FileHash -LiteralPath $live).Hash.ToLowerInvariant() | Should Be $submitted.requestSha256
        $directory=Join-Path $root ('admin/library-commands/'+$attempt)
        (Test-Path -LiteralPath (Join-Path $directory 'retirement-intent.json')) | Should Be $true
        (Test-Path -LiteralPath (Join-Path $directory 'retired.json')) | Should Be $false
        { Retire-CompanionLibraryCommand $owner $worker $attempt } | Should Throw 'retains work'
        { Submit-CompanionLibraryCommand $owner $worker ([guid]::NewGuid().ToString('N')) } | Should Throw 'retains work'
    }
    It 'refuses to call a still-exposed old command retired' {
        $null=Submit-CompanionLibraryCommand $owner $worker $attempt
        $null=Complete-LibraryCommandFixture $owner $worker $attempt
        $script:commandStopped=$true
        $null=Retire-CompanionLibraryCommand $owner $worker $attempt
        Copy-Item -LiteralPath (Join-Path $root ('admin/library-commands/'+$attempt+'/retired-command.json')) -Destination (Join-Path $root 'backend/library-acquisition.json')
        { Read-CompanionLibraryCommandRetirement $owner $worker $attempt } | Should Throw 'still exposed'
    }
    It 'refuses orphaned runtime work and exhausted history before creating a command' {
        $orphan=Join-Path $root ('runtime/library/attempts/'+[guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $orphan | Out-Null
        { Submit-CompanionLibraryCommand $owner $worker $attempt } | Should Throw 'retains work'
        Remove-Item -LiteralPath $orphan
        $history=Join-Path $root 'admin/library-commands';New-Item -ItemType Directory -Path $history | Out-Null
        1..8 | ForEach-Object { New-Item -ItemType Directory -Path (Join-Path $history ([guid]::NewGuid().ToString('N'))) | Out-Null }
        { Submit-CompanionLibraryCommand $owner $worker $attempt } | Should Throw 'no free attempt slot'
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-acquisition.json')) | Should Be $false
    }
    It 'does not retire a command under another stopped boot' {
        $null=Submit-CompanionLibraryCommand $owner $worker $attempt
        $null=Complete-LibraryCommandFixture $owner $worker $attempt
        $script:commandStopped=$true;$script:commandBoot=[guid]::NewGuid().ToString('D')
        { Retire-CompanionLibraryCommand $owner $worker $attempt } | Should Throw 'another boot'
        (Test-Path -LiteralPath (Join-Path $root ('admin/library-commands/'+$attempt+'/retirement-intent.json'))) | Should Be $false
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-acquisition.json')) | Should Be $true
    }
    It 'rejects a pending fence belonging to another request' {
        $submitted=Submit-CompanionLibraryCommand $owner $worker $attempt
        Write-PilotNewJson (Join-Path $root 'runtime/library/pending.json') @{
            schema='companion-library-command-pending-1';instance_id=$instance;resource_id=$resource;
            boot_id=[guid]::NewGuid().ToString('D');worker_configuration_sha256=('b'*64);
            attempt_id=$attempt;request_sha256=$submitted.requestSha256
        }
        { Read-CompanionLibraryCommandStatus $owner $worker $attempt } | Should Throw
    }
    It 'blocks another submission if a retained retirement snapshot changes' {
        $null=Submit-CompanionLibraryCommand $owner $worker $attempt
        $null=Complete-LibraryCommandFixture $owner $worker $attempt
        $script:commandStopped=$true
        $null=Retire-CompanionLibraryCommand $owner $worker $attempt
        $saved=Join-Path $root ('admin/library-commands/'+$attempt+'/process.saved.json')
        [IO.File]::AppendAllText($saved,' ')
        $next=[guid]::NewGuid().ToString('N')
        { Submit-CompanionLibraryCommand $owner $worker $next } | Should Throw
        (Test-Path -LiteralPath (Join-Path $root ('admin/library-commands/'+$next))) | Should Be $false
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-acquisition.json')) | Should Be $false
    }
}
