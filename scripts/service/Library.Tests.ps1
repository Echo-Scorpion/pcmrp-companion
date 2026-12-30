# Real bounded input/copy/intent checks; SCM, protected ACLs and the separately
# tested native setup child are substituted. No installed resource is touched.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
. (Join-Path $PSScriptRoot '../probes/policy-service/update/PayloadUpdate.ps1')
foreach ($name in @('HostSecurity','HostRuntime','HostSetup','HostInstallation','HostWorkerUpdate','HostLibrary')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
$script:libraryTreeTransition=(Get-Command Set-PilotTreeAccess).ScriptBlock
$script:libraryStageValidation=(Get-Command Assert-PilotStagePermissions).ScriptBlock
$script:libraryDescriptorValidation=(Get-Command Assert-PilotDescriptor).ScriptBlock
$script:libraryTreeValidation=(Get-Command Assert-PilotTreeAccess).ScriptBlock

Describe 'Initial stopped library publication' {
    BeforeEach {
        $base=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $root=Join-Path $base 'installed';$script:readerRoot=Join-Path $base 'reader'
        $attempt=[guid]::NewGuid().ToString('N');$instance=[guid]::NewGuid().ToString('D');$resource=[guid]::NewGuid().ToString('D')
        $source=Join-Path $readerRoot ('attempts/'+$attempt)
        foreach ($path in @((Join-Path $source 'generation/files'),(Join-Path $root 'admin/operations'),(Join-Path $root 'backend'))) {
            New-Item -ItemType Directory -Path $path -Force | Out-Null
        }
        $request=@{schema='companion-library-request-1';attempt_id=$attempt;instance_id=$instance;resource_id=$resource;
            drive_id='test-drive';folder_id='test-folder';download_host='test.sharepoint.com';tenant_id=[guid]::NewGuid().ToString('D');
            application_id=[guid]::NewGuid().ToString('D');certificate_thumbprint=('A'*40);certificate_sha256=('b'*64);deadline_seconds=30}
        Write-PilotNewJson (Join-Path $source 'request.json') $request
        $requestSha=(Get-FileHash -LiteralPath (Join-Path $source 'request.json')).Hash.ToLowerInvariant()
        $process=@{schema='companion-library-process-1';attempt_id=$attempt;configuration_sha256=$requestSha;deadline_seconds=30;
            maximum_memory_bytes=2147483648;worker_started=$true;job_empty=$true;forced_stop=$false;exit_code=0;deadline_expired=$false;cancelled=$false}
        Write-PilotNewJson (Join-Path $source 'process.json') $process
        foreach ($name in @('started.json','launch.json')) { Write-PilotNewJson (Join-Path $source $name) @{fixture=$true} }
        [IO.File]::WriteAllText((Join-Path $source 'generation/generation.json'),'inert manifest fixture')
        $generation=(Get-FileHash -LiteralPath (Join-Path $source 'generation/generation.json')).Hash.ToLowerInvariant()
        $pdf=Join-Path $source ('generation/files/'+('a'*32)+'.pdf')
        [IO.File]::WriteAllText($pdf,'inert original fixture')
        $completed=@{schema='companion-library-completed-1';attempt_id=$attempt;configuration_sha256=$requestSha;instance_id=$instance;
            resource_id=$resource;generation_id=$generation;published=$false;pdf_count=1;pdf_bytes=(Get-Item -LiteralPath $pdf).Length}
        Write-PilotNewJson (Join-Path $source 'completed.json') $completed
        $script:libraryOwner=@{root=$root;ids=@{app=$instance;source=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D')};
            manifest=@{files=@(@{path='setup-host/Pcmrp.CompanionSetup.exe';sha256=('A'*64)})};plan=@{}}
        $script:librarySelected=@{root=$root;instance=$instance;resource=$resource;generation=$generation}
        Mock Get-CompanionAdministratorLibraryRoot { $script:readerRoot }
        Mock Read-CompanionWorkerUpdateHost { @{owner=$script:libraryOwner} }
        Mock Assert-PilotStagePermissions {}
        Mock Assert-PilotDescriptor {}
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path | Out-Null }
        Mock Set-PilotTreeAccess {}
        Mock Assert-PilotTreeAccess {}
        Mock Invoke-CompanionSetup {
            $context=$script:librarySelected;$request=[guid]::NewGuid().ToString('N')
            $directory=Join-Path $context.root ('admin/operations/'+$request)
            New-Item -ItemType Directory -Path $directory | Out-Null
            Write-PilotNewJson (Join-Path $directory 'operation.json') @{
                schema='companion-library-published-1';instanceId=$context.instance;resourceId=$context.resource;generationId=$context.generation
            }
            return @{requestId=$request;operationSha256=('B'*64)}
        }
    }
    It 'imports exact stopped bytes and publishes once without changing source evidence' {
        $before=(Get-FileHash -LiteralPath $pdf).Hash
        $result=Install-CompanionLibraryRead '192.0.2.98' ('C'*64) $attempt $requestSha $generation
        $result.generationId | Should Be $generation
        (Get-FileHash -LiteralPath $pdf).Hash | Should Be $before
        (Get-FileHash -LiteralPath (Join-Path $root ('admin/library/attempts/'+$attempt+'/generation/files/'+('a'*32)+'.pdf'))).Hash | Should Be $before
        (Test-Path -LiteralPath (Join-Path $root 'admin/library/complete.json')) | Should Be $true
        (Read-PilotJson (Join-Path $root 'backend/library.json')).resource_id | Should Be $resource
        Assert-MockCalled Set-PilotTreeAccess -Scope It -Exactly 1 -ParameterFilter { $Root -ceq $script:librarySelected.root -and $Relative -ceq 'library' }
        { Install-CompanionLibraryRead '192.0.2.98' ('C'*64) $attempt $requestSha $generation } | Should Throw 'retains work'
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 1
    }
    It 'validates inherited administrator-only acquisition paths: <fault>' -TestCases @(
        @{fault='none'},@{fault='root-inherited'},@{fault='parent-extra'},@{fault='original-extra'}
    ) {
        param($fault)
        $script:libraryAclFault=$fault
        $script:libraryAclOriginal=$pdf
        Mock Get-Acl {
            $path=@($LiteralPath)[0]
            $directory=(Get-Item -LiteralPath $path).PSIsContainer
            $grants=@{}
            if (($script:libraryAclFault -eq 'parent-extra' -and $path -eq (Join-Path $script:readerRoot 'attempts')) -or
                ($script:libraryAclFault -eq 'original-extra' -and $path -eq $script:libraryAclOriginal)) {
                $grants['S-1-5-32-545']='ReadAndExecute'
            }
            $acl=New-PilotDescriptor $directory $grants
            if ($path -ne $script:readerRoot -or $script:libraryAclFault -eq 'root-inherited') {
                $acl.SetAccessRuleProtection($false,$false)
            }
            return $acl
        }
        Mock Assert-PilotStagePermissions { & $script:libraryStageValidation $Stage }
        Mock Assert-PilotDescriptor {
            $exactGrants=if ($null -eq $Grants) { @{} } else { $Grants }
            $inherits=if ($null -eq $Inherit) { $true } else { $Inherit }
            & $script:libraryDescriptorValidation $Acl $Directory $exactGrants $inherits ([bool]$AllowInherited) ([bool]$AllowRuntimeOwner)
        }
        Mock Assert-PilotTreeAccess { & $script:libraryTreeValidation $Root $Relative $Plan }
        if ($fault -eq 'none') {
            $import=Read-CompanionLibraryImport $script:libraryOwner $attempt $requestSha $generation
            $import.files.Count | Should Be 7
        } else {
            { Read-CompanionLibraryImport $script:libraryOwner $attempt $requestSha $generation } | Should Throw
        }
        (Test-Path -LiteralPath (Join-Path $root 'admin/library')) | Should Be $false
    }
    It 'refuses changed evidence before creating any destination: <fault>' -TestCases @(
        @{fault='job'},@{fault='forced'},@{fault='exit'},@{fault='generation'},@{fault='instance'},@{fault='count'},@{fault='alias'},@{fault='failed.json'},@{fault='process.pending'}
    ) {
        param($fault)
        if ($fault -eq 'job') { $process.job_empty=$false }
        if ($fault -eq 'forced') { $process.forced_stop=$true }
        if ($fault -eq 'exit') { $process.exit_code=1 }
        if ($fault -eq 'generation') { $completed.generation_id='f'*64 }
        if ($fault -eq 'instance') { $completed.instance_id=[guid]::NewGuid().ToString('D') }
        if ($fault -eq 'count') { $completed.pdf_count=2 }
        if ($fault -eq 'alias') { New-Item -ItemType HardLink -Path (Join-Path $base 'alias') -Target $pdf | Out-Null }
        if ($fault -in @('failed.json','process.pending')) { [IO.File]::WriteAllText((Join-Path $source $fault),'unresolved fixture') }
        [IO.File]::WriteAllText((Join-Path $source 'process.json'),($process | ConvertTo-Json -Depth 5))
        [IO.File]::WriteAllText((Join-Path $source 'completed.json'),($completed | ConvertTo-Json -Depth 5))
        { Install-CompanionLibraryRead '192.0.2.98' ('C'*64) $attempt $requestSha $generation } | Should Throw
        (Test-Path -LiteralPath (Join-Path $root 'admin/library')) | Should Be $false
        Assert-MockCalled Invoke-CompanionSetup -Scope It -Exactly 0
    }
    It 'traverses the actual installed library subtree for the permission transition' {
        $script:libraryOwner.plan=Get-CompanionAccessPlan @{app='S-1-5-80-1-2-3-4-5';database='S-1-5-80-1-2-3-4-6';pool='S-1-5-82-1-2-3-4-7'}
        $script:libraryAcls=@{}
        Mock Get-Acl {
            $path=@($LiteralPath)[0]
            if (-not $script:libraryAcls.ContainsKey($path)) {
                $script:libraryAcls[$path]=New-PilotDescriptor (Get-Item -LiteralPath $path).PSIsContainer
            }
            return $script:libraryAcls[$path]
        }
        Mock Set-Acl { $script:libraryAcls[@($LiteralPath)[0]]=$AclObject }
        Mock Set-PilotTreeAccess { & $script:libraryTreeTransition $Root $Relative $Plan }
        $result=Install-CompanionLibraryRead '192.0.2.98' ('C'*64) $attempt $requestSha $generation
        $result.generationId | Should Be $generation
        $script:libraryAcls.ContainsKey((Join-Path $root 'library')) | Should Be $true
        $script:libraryAcls.ContainsKey((Join-Path $root 'library/generations')) | Should Be $true
        $script:libraryAcls.ContainsKey((Join-Path $root 'library/publications')) | Should Be $true
    }
    It 'retains failed native publication and refuses another initialization' {
        Mock Invoke-CompanionSetup { throw 'Synthetic native publication failure' }
        { Install-CompanionLibraryRead '192.0.2.98' ('C'*64) $attempt $requestSha $generation } | Should Throw 'publication failure'
        (Test-Path -LiteralPath (Join-Path $root 'admin/library/started.json')) | Should Be $true
        (Test-Path -LiteralPath (Join-Path $root 'admin/library/complete.json')) | Should Be $false
        { Install-CompanionLibraryRead '192.0.2.98' ('C'*64) $attempt $requestSha $generation } | Should Throw 'retains work'
    }
}
