# The operator installs synthetic metadata against real bounded files. Crypto
# store/SCM and privileged descriptor writes are isolated at their OS boundaries.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','Set-UpPilotHost')) {
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach ($name in @('HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostLibraryPayload','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind','HostLibraryCredential','HostLibraryAcquisition','HostLibraryCommand')) {
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
# Existing privileged lifecycle reader, substituted by these ordinary fixtures.
function Read-CompanionWorkerUpdateHost { throw 'A stopped installed host is required' }
$script:acqTreeTransition=(Get-Command Set-PilotTreeAccess).ScriptBlock
$script:acqPackageLineage=(Get-Command Read-CompanionScheduleUpdateChain).ScriptBlock

Describe 'Service-owned library acquisition installation' {
    BeforeEach {
        $base=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $root=Join-Path $base 'installed';$key=Join-Path $base 'inert-key-metadata-fixture'
        $instance=[guid]::NewGuid().ToString('D');$resource=[guid]::NewGuid().ToString('D');$attempt=[guid]::NewGuid().ToString('N')
        $appSid='S-1-5-80-1-2-3-4-5'
        foreach ($directory in @(('admin/library/attempts/'+$attempt),'backend','library','runtime')) {
            New-Item -ItemType Directory -Path (Join-Path $root $directory) -Force | Out-Null
        }
        [IO.File]::WriteAllText($key,'inert fixture; contains no private key')
        $request=[ordered]@{schema='companion-library-request-1';attempt_id=$attempt;instance_id=$instance;resource_id=$resource;
            drive_id='test-drive';folder_id='test-folder';download_host='test.sharepoint.com';tenant_id=[guid]::NewGuid().ToString('D');
            application_id=[guid]::NewGuid().ToString('D');certificate_thumbprint=('A'*40);certificate_sha256=('b'*64);deadline_seconds=900}
        $requestPath=Join-Path $root ('admin/library/attempts/'+$attempt+'/request.json')
        Write-PilotNewJson $requestPath $request
        Write-PilotNewJson (Join-Path $root 'backend/library.json') @{
            schema='companion-library-enrollment-1';instance_id=$instance;resource_id=$resource;drive_id='test-drive';folder_id='test-folder'
        }
        Write-PilotNewJson (Join-Path $root 'library/active.json') @{
            schema='companion-library-publication-1';instance_id=$instance;resource_id=$resource;generation_id=('d'*64);publication_id=[guid]::NewGuid().ToString('D')
        }
        Write-PilotNewJson (Join-Path $root 'admin/source-cycle-state.json') @{cursor='13';fixture='unchanged'}
        $complete=[ordered]@{schema='companion-library-installed-1';instanceId=$instance;manifestSha256=('C'*64);resourceId=$resource;
            generationId=('d'*64);attemptId=$attempt;requestSha256=(Get-FileHash -LiteralPath $requestPath).Hash.ToLowerInvariant();
            setupRequest=[guid]::NewGuid().ToString('N');setupOperationSha256=('E'*64);
            enrollmentSha256=(Get-FileHash -LiteralPath (Join-Path $root 'backend/library.json')).Hash}
        $completePath=Join-Path $root 'admin/library/complete.json'
        Write-PilotNewJson $completePath $complete
        $script:acqOwner=@{root=$root;ids=@{app=$instance};state=@{packageIdentity=('C'*64);identities=@{app=$appSid}};
            plan=(Get-CompanionAccessPlan @{app=$appSid;database='S-1-5-80-1-2-3-4-6';pool='S-1-5-82-1-2-3-4-7'});
            manifest=@{files=@(@{path='library-host/Pcmrp.LibraryWorkerHost.exe';sha256=('A'*64)},@{path='library-worker/LibraryWorker.exe';sha256=('B'*64)})}}
        $script:acqKey=$key;$script:acqAcls=@{};$script:acqFailGrant=$false
        $script:acqAcls[$key]=New-PilotDescriptor $false
        Mock Read-CompanionWorkerUpdateHost { @{owner=$script:acqOwner;gateway=@{phase='disabled'}} }
        Mock Read-CompanionScheduleUpdateChain { & $script:acqPackageLineage $Owner $PreviousSha256 $Journals }
        Mock Read-CompanionLibraryCertificate { @{keyPath=$script:acqKey;certificateSha256=('b'*64)} }
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path | Out-Null }
        Mock Get-Acl {
            $selected=@($LiteralPath)[0];$directory=(Get-Item -LiteralPath $selected).PSIsContainer
            $value=if($script:acqAcls.ContainsKey($selected)){$script:acqAcls[$selected]}else{New-PilotDescriptor $directory}
            $copy=if($directory){[Security.AccessControl.DirectorySecurity]::new()}else{[Security.AccessControl.FileSecurity]::new()}
            $copy.SetSecurityDescriptorSddlForm($value.Sddl)
            return $copy
        }
        Mock Set-Acl {
            $selected=@($LiteralPath)[0];$script:acqAcls[$selected]=$AclObject
            if($script:acqFailGrant -and $selected -ceq $script:acqKey){throw 'Unconfirmed synthetic key grant'}
        }
        Mock Set-PilotTreeAccess { & $script:acqTreeTransition $Root $Relative $Plan }
        $sourceBefore=(Get-FileHash -LiteralPath (Join-Path $root 'admin/source-cycle-state.json')).Hash
        $publishedBefore=(Get-FileHash -LiteralPath (Join-Path $root 'library/active.json')).Hash
    }
    It 'installs a bound worker template and only service key-read access without starting work' {
        $beforeOwner=$script:acqAcls[$key].GetOwner([Security.Principal.SecurityIdentifier]).Value
        $result=Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64)
        $result.resourceId | Should Be $resource
        $template=Read-PilotJson (Join-Path $root 'backend/library-worker.json')
        $template.schema | Should Be 'companion-library-worker-1'
        $template.instance_id | Should Be $instance
        $template.deadline_seconds | Should Be 900
        @($template.PSObject.Properties).Count | Should Be 11
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-acquisition.json')) | Should Be $false
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-acquisition/complete.json')) | Should Be $true
        @(Get-ChildItem -LiteralPath (Join-Path $root 'runtime/library/attempts')).Count | Should Be 0
        $grant=@($script:acqAcls[$key].GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) | Where-Object {$_.IdentityReference.Value -ceq $appSid})
        $grant.Count | Should Be 1
        [int]$grant[0].FileSystemRights | Should Be 1179785 # Read + the framework's implicit Synchronize.
        [int]$grant[0].InheritanceFlags | Should Be 0
        $script:acqAcls[$key].GetOwner([Security.Principal.SecurityIdentifier]).Value | Should Be $beforeOwner
        (Get-FileHash -LiteralPath (Join-Path $root 'admin/source-cycle-state.json')).Hash | Should Be $sourceBefore
        (Get-FileHash -LiteralPath (Join-Path $root 'library/active.json')).Hash | Should Be $publishedBefore
        [IO.File]::ReadAllText($key) | Should Be 'inert fixture; contains no private key'
        { Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64) } | Should Throw 'retains work'
    }
    It 'reads the immutable resource origin across a later publication without granting access' {
        $before=(Get-FileHash -LiteralPath $completePath).Hash
        $origin=Read-CompanionLibraryReadOrigin $script:acqOwner
        $origin.installed.attemptId | Should Be $attempt
        $origin.template.resource_id | Should Be $resource
        $origin.publication.generation_id | Should Be ('d'*64)
        $active=Read-PilotJson (Join-Path $root 'library/active.json')
        $active.generation_id='e'*64
        [IO.File]::WriteAllText((Join-Path $root 'library/active.json'),($active | ConvertTo-Json -Compress))
        $origin=Read-CompanionLibraryReadOrigin $script:acqOwner
        $origin.publication.generation_id | Should Be ('e'*64)
        $origin.installed.generationId | Should Be ('d'*64)
        (Get-FileHash -LiteralPath $completePath).Hash | Should Be $before
        { Read-CompanionLibraryAcquisitionPlan $script:acqOwner } | Should Throw 'Initial published'
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-worker.json')) | Should Be $false
        Assert-MockCalled Set-Acl -Scope It -Exactly 0
    }
    It 'verifies the installed worker without regranting its key or issuing a command' {
        $null=Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64)
        $before=$script:acqAcls[$key].Sddl
        $worker=Read-CompanionLibraryWorker $script:acqOwner
        $worker.template.resource_id | Should Be $resource
        $worker.configurationSha256 | Should Be (Get-FileHash -LiteralPath (Join-Path $root 'backend/library-worker.json')).Hash.ToLowerInvariant()
        $script:acqAcls[$key].Sddl | Should Be $before
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-acquisition.json')) | Should Be $false
    }
    It 'refuses changed installed worker evidence without starting work: <fault>' -TestCases @(
        @{fault='configuration'},@{fault='receipt'},@{fault='key'},@{fault='workspace'},@{fault='origin'},@{fault='package'},@{fault='schema-type'}
    ) {
        param($fault)
        $null=Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64)
        if ($fault -eq 'configuration') { [IO.File]::AppendAllText((Join-Path $root 'backend/library-worker.json'),' ') }
        if ($fault -eq 'receipt') { [IO.File]::WriteAllText((Join-Path $root 'admin/library-acquisition/complete.json'),'{}') }
        if ($fault -eq 'key') { $script:acqAcls[$key]=New-PilotDescriptor $false }
        if ($fault -eq 'workspace') { [IO.File]::WriteAllText((Join-Path $root 'runtime/library/unexplained'),'retained') }
        if ($fault -eq 'origin') { [IO.File]::WriteAllText($requestPath,'{}') }
        if ($fault -eq 'package') { $script:acqOwner.state.packageIdentity='F'*64 }
        if ($fault -eq 'schema-type') {
            foreach ($name in @('started','complete')) {
                $path=Join-Path $root ('admin/library-acquisition/'+$name+'.json')
                $value=Read-PilotJson $path;$value.schema=$true
                [IO.File]::WriteAllText($path,($value | ConvertTo-Json -Depth 8 -Compress))
            }
        }
        { Read-CompanionLibraryWorker $script:acqOwner } | Should Throw
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-acquisition.json')) | Should Be $false
    }
    It 'follows the retained setup prefix and a later package update without rewriting either receipt' {
        $first=Join-Path $base 'first-update';$second=Join-Path $base 'second-update'
        foreach ($directory in @($first,$second)) { New-Item -ItemType Directory -Path $directory | Out-Null }
        Write-PilotNewJson (Join-Path $first 'prepared.json') @{previous=('C'*64);next=('F'*64)}
        Write-PilotNewJson (Join-Path $first 'complete.json') @{manifestSha256=('F'*64)}
        Write-PilotNewJson (Join-Path $second 'prepared.json') @{previous=('F'*64);next=('A'*64)}
        Write-PilotNewJson (Join-Path $second 'complete.json') @{manifestSha256=('A'*64)}
        $script:workerProofs=@(foreach ($directory in @($first,$second)) {
            [pscustomobject]@{path=$directory;preparedSha256=(Get-FileHash -LiteralPath (Join-Path $directory 'prepared.json')).Hash;
                completeSha256=(Get-FileHash -LiteralPath (Join-Path $directory 'complete.json')).Hash}
        })
        $script:acqOwner.state.packageIdentity='F'*64
        Mock Read-CompanionScheduleUpdateChain { @{journals=@($script:workerProofs[0])} }
        $null=Install-CompanionLibraryAcquisition '192.0.2.98' ('F'*64) @($first)
        $receiptHash=(Get-FileHash -LiteralPath (Join-Path $root 'admin/library-acquisition/complete.json')).Hash
        $script:acqOwner.state.packageIdentity='A'*64
        Mock Read-CompanionScheduleUpdateChain {
            if ($PreviousSha256 -cne ('C'*64) -or $Journals.Count -ne 2 -or
                $Journals[0] -cne $script:workerProofs[0].path -or $Journals[1] -cne $script:workerProofs[1].path) { throw 'Wrong ordered chain' }
            @{journals=$script:workerProofs}
        }
        $worker=Read-CompanionLibraryWorker $script:acqOwner @($second)
        $worker.installation.manifestSha256 | Should Be ('F'*64)
        (Get-FileHash -LiteralPath (Join-Path $root 'admin/library-acquisition/complete.json')).Hash | Should Be $receiptHash
        $intentPath=Join-Path $root 'admin/library-acquisition/started.json'
        $intent=Read-PilotJson $intentPath
        $intent.lineage[0].preparedSha256='0'*64
        [IO.File]::WriteAllText($intentPath,($intent | ConvertTo-Json -Depth 8 -Compress))
        { Read-CompanionLibraryWorker $script:acqOwner @($second) } | Should Throw 'proof changed'
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-acquisition.json')) | Should Be $false
    }
    It 'inspects the selected permission delta without creating setup state or granting it' {
        $before=$script:acqAcls[$key].Sddl
        $selected=Read-CompanionLibraryAcquisitionPlan $script:acqOwner
        $selected.template.resource_id | Should Be $resource
        $selected.grant.before.Sddl | Should Be $before
        $script:acqAcls[$key].Sddl | Should Be $before
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-acquisition')) | Should Be $false
        Assert-MockCalled Set-Acl -Scope It -Exactly 0
    }
    It 'requires stopped-state admission before any setup mutation' {
        Mock Read-CompanionWorkerUpdateHost { throw 'Verified stopped gateway required' }
        { Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64) } | Should Throw 'stopped gateway'
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-acquisition')) | Should Be $false
        Assert-MockCalled Set-Acl -Scope It -Exactly 0
    }
    It 'admits the original publication only through verified completed package lineage' {
        $script:acqOwner.state.packageIdentity='F'*64
        $receiptBefore=(Get-FileHash -LiteralPath $completePath).Hash
        Mock Read-CompanionScheduleUpdateChain {
            if ($PreviousSha256 -cne ('C'*64) -or $Journals.Count -ne 1 -or $Journals[0] -cne 'reviewed-transition') {
                throw 'Unverified package lineage'
            }
            return @{journals=@(@{path='reviewed-transition';preparedSha256=('A'*64);completeSha256=('B'*64)})}
        }
        $result=Install-CompanionLibraryAcquisition '192.0.2.98' ('F'*64) @('reviewed-transition')
        $result.manifestSha256 | Should Be ('F'*64)
        (Get-FileHash -LiteralPath $completePath).Hash | Should Be $receiptBefore
        $intent=Read-PilotJson (Join-Path $root 'admin/library-acquisition/started.json')
        @($intent.lineage).Count | Should Be 1
        $intent.lineage[0].path | Should Be 'reviewed-transition'
        Assert-MockCalled Read-CompanionScheduleUpdateChain -Scope It -Exactly 1
    }
    It 'refuses changed package identity without completed lineage before granting key access' {
        $script:acqOwner.state.packageIdentity='F'*64
        { Install-CompanionLibraryAcquisition '192.0.2.98' ('F'*64) } | Should Throw 'chain'
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-acquisition')) | Should Be $false
        Assert-MockCalled Set-Acl -Scope It -Exactly 0
    }
    It 'rejects unreviewed template or resource changes before intent: <fault>' -TestCases @(
        @{fault='request-pin'},@{fault='resource'},@{fault='host'},@{fault='deadline'},@{fault='extra'},@{fault='publication'},@{fault='enrollment'}
    ) {
        param($fault)
        if($fault -eq 'request-pin'){$request.deadline_seconds=901}
        if($fault -eq 'resource'){$request.resource_id=[guid]::NewGuid().ToString('D')}
        if($fault -eq 'host'){$request.download_host='https://other.example/path'}
        if($fault -eq 'deadline'){$request.deadline_seconds=$true}
        if($fault -eq 'extra'){$request['caller_path']='not an admitted field'}
        if($fault -in @('request-pin','resource','host','deadline','extra')){
            [IO.File]::WriteAllText($requestPath,($request | ConvertTo-Json -Compress))
            if($fault -ne 'request-pin'){
                $complete.requestSha256=(Get-FileHash -LiteralPath $requestPath).Hash.ToLowerInvariant()
                [IO.File]::WriteAllText($completePath,($complete | ConvertTo-Json -Compress))
            }
        }
        if($fault -eq 'publication'){[IO.File]::WriteAllText((Join-Path $root 'library/active.json'),'{}')}
        if($fault -eq 'enrollment'){[IO.File]::WriteAllText((Join-Path $root 'backend/library.json'),'{}')}
        { Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64) } | Should Throw
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-acquisition')) | Should Be $false
        Assert-MockCalled Set-Acl -Scope It -Exactly 0
    }
    It 'refuses an existing runtime, configuration or journal: <existing>' -TestCases @(
        @{existing='runtime/library'},@{existing='backend/library-worker.json'},@{existing='admin/library-acquisition'},
        @{existing='backend/library-acquisition.json.pending'}
    ) {
        param($existing)
        [IO.File]::WriteAllText((Join-Path $root $existing),'retained evidence')
        { Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64) } | Should Throw 'retains work'
        Assert-MockCalled Set-Acl -Scope It -Exactly 0
    }
    It 'rejects extra, inherited or previously granted key access: <fault>' -TestCases @(
        @{fault='extra'},@{fault='inherited'},@{fault='existing-grant'}
    ) {
        param($fault)
        if($fault -eq 'extra'){$script:acqAcls[$key]=New-PilotDescriptor $false @{'S-1-1-0'='Read'}}
        if($fault -eq 'inherited'){$script:acqAcls[$key].SetAccessRuleProtection($false,$true)}
        if($fault -eq 'existing-grant'){$script:acqAcls[$key]=New-PilotDescriptor $false @{$appSid='Read'}}
        { Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64) } | Should Throw
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-acquisition')) | Should Be $false
        Assert-MockCalled Set-Acl -Scope It -Exactly 0
    }
    It 'preserves unconfirmed permission work and refuses to repeat setup' {
        $script:acqFailGrant=$true
        { Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64) } | Should Throw 'Unconfirmed synthetic'
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-acquisition/started.json')) | Should Be $true
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-acquisition/complete.json')) | Should Be $false
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-worker.json')) | Should Be $false
        { Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64) } | Should Throw 'retains work'
    }
    It 'preserves an existing SYSTEM key owner when adding the read grant' {
        $script:acqAcls[$key].SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-18'))
        $null=Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64)
        $script:acqAcls[$key].GetOwner([Security.Principal.SecurityIdentifier]).Value | Should Be 'S-1-5-18'
    }
    It 'halts on a concurrent key permission change without replacing that descriptor' {
        Mock Set-PilotTreeAccess {
            & $script:acqTreeTransition $Root $Relative $Plan
            if($Relative -ceq 'runtime/library'){$script:acqAcls[$script:acqKey]=New-PilotDescriptor $false @{'S-1-1-0'='Read'}}
        }
        { Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64) } | Should Throw 'changed before'
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-acquisition/started.json')) | Should Be $true
        (Test-Path -LiteralPath (Join-Path $root 'backend/library-worker.json')) | Should Be $false
        Assert-MockCalled Set-Acl -Scope It -Exactly 0 -ParameterFilter { @($LiteralPath)[0] -ceq $script:acqKey }
    }
    It 'records the actual equivalent descriptor after Windows reorders allow entries' {
        Mock Set-Acl {
            $selected=@($LiteralPath)[0]
            if($selected -ceq $script:acqKey){
                $raw=[Security.AccessControl.RawSecurityDescriptor]::new($AclObject.Sddl)
                $reordered=[Security.AccessControl.RawAcl]::new($raw.DiscretionaryAcl.Revision,$raw.DiscretionaryAcl.Count)
                for($index=$raw.DiscretionaryAcl.Count-1;$index -ge 0;$index--){$reordered.InsertAce($reordered.Count,$raw.DiscretionaryAcl[$index])}
                $raw.DiscretionaryAcl=$reordered
                $copy=[Security.AccessControl.FileSecurity]::new()
                $copy.SetSecurityDescriptorSddlForm($raw.GetSddlForm([Security.AccessControl.AccessControlSections]::All))
                $script:acqAcls[$selected]=$copy
            }else{$script:acqAcls[$selected]=$AclObject}
        }
        $result=Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64)
        $result.keyAfterSha256 | Should Be (Get-CompanionLibraryTextDigest $script:acqAcls[$key].Sddl)
        @($script:acqAcls[$key].GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])).Count | Should Be 3
    }
    It 'retains intent when the certificate switches key containers before completion' {
        $script:acqCertificateReads=0
        Mock Read-CompanionLibraryCertificate {
            $script:acqCertificateReads++
            $path=if($script:acqCertificateReads -eq 1){$script:acqKey}else{$script:acqKey+'.changed'}
            return @{keyPath=$path;certificateSha256=('b'*64)}
        }
        { Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64) } | Should Throw 'mapping changed'
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-acquisition/started.json')) | Should Be $true
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-acquisition/complete.json')) | Should Be $false
        { Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64) } | Should Throw 'retains work'
    }
    It 'rejects aliased source metadata before any key grant' {
        New-Item -ItemType HardLink -Path (Join-Path $base 'request-alias') -Target $requestPath | Out-Null
        { Install-CompanionLibraryAcquisition '192.0.2.98' ('C'*64) } | Should Throw
        (Test-Path -LiteralPath (Join-Path $root 'admin/library-acquisition')) | Should Be $false
        Assert-MockCalled Set-Acl -Scope It -Exactly 0
    }
}
