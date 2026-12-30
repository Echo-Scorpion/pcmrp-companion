# Orchestration uses synthetic local paths with every privileged operation mocked.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','Set-UpPilotHost.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot installation syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Initial disabled installation' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $script:installSteps=@(); $script:installFailure=''; $script:failedCleanup=$false
        $script:installStates=@(); $script:instance=[guid]::NewGuid().ToString('D')
        Mock Assert-PilotHostPrerequisites {}
        Mock Assert-PilotPerson {}
        Mock Assert-PilotEnrolledPeople {}
        Mock Assert-PilotFreeResources { if (Test-Path -LiteralPath $Root) { throw 'preexisting root' } }
        Mock Read-PilotPayload {
            @{files=@(@{path='service/Pcmrp.PilotService.exe';sha256=('A'*64)},@{path='database-service/Pcmrp.PilotDatabase.exe';sha256=('B'*64)},@{path='setup-host/Pcmrp.PilotSetup.exe';sha256=('C'*64)})}
        }
        Mock Read-PilotOtherIisLayout { 'D'*64 }
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path | Out-Null }
        Mock Save-PilotHostState {
            $script:installStates+=$Enrollment.phase
            if ($script:installFailure -eq 'save') { throw 'synthetic ownership failure' }
        }
        Mock Copy-PilotInstalledPayload { New-Item -ItemType Directory -Path (Join-Path $Root 'site') | Out-Null; $script:installSteps+='copy' }
        Mock Register-PilotService { $script:installSteps+=('register-'+$Profile) }
        Mock New-PilotIisPool { $script:installSteps+='pool' }
        Mock Get-PilotRuntimeIdentities { @{app='S-1-5-80-1-2-3-4-5';database='S-1-5-80-2-2-3-4-5';pool='S-1-5-82-1-2-3-4-5'} }
        Mock New-PilotHostCertificate {
            $script:installSteps+=('certificate-'+$Kind)
            @{thumbprint=('E'*40);sha256=('F'*64);keyPath='synthetic-key';public=([byte[]]@(1,2,3))}
        }
        Mock Invoke-PilotSetup {
            $script:installSteps+=$Operation
            if ($script:installFailure -eq $Operation) { throw ('synthetic '+$Operation+' failure') }
            @{instanceId=$script:instance;operationSha256=('F'*64)}
        }
        Mock Initialize-PilotDatabase { $script:installSteps+='Initialize'; if ($script:installFailure -eq 'Initialize') { throw 'synthetic Initialize failure' } }
        Mock Set-PilotTreeAccess { $script:installSteps+=('access-'+$Relative) }
        Mock Start-PilotPrivateService { $script:installSteps+=('start-'+$Profile); if ($script:installFailure -eq 'start') { throw 'synthetic startup failure' } }
        Mock Read-PilotBackendEnrollment { 'F'*64 }
        Mock Disable-PilotRuntime { $script:installSteps+='database-stop'; @{verified=(-not $script:failedCleanup)} }
        Mock Grant-PilotSigningKey { $script:installSteps+='signer-grant' }
        Mock New-PilotIisSite { $script:installSteps+='site' }
        Mock New-PilotFirewall { $script:installSteps+='firewall' }
        Mock Read-PilotStaticHashes { @() }
        Mock Assert-PilotDisabledHost { $script:installSteps+='verify-disabled' }
        Mock Assert-PilotHostEnrollment { $script:installSteps+='verify-enrollment'; if ($script:installFailure -eq 'verify') { throw 'synthetic enrollment failure' } }
        Mock Disable-PilotHost { $script:installSteps+='contain'; @{verified=$true} }
    }
    It 'prepares only the database before public enrollment and finishes disabled' {
        $result=Install-PilotHost $root $TestDrive ('A'*64) '10.211.89.98' '10.211.89.40' 'S-1-5-21-1-2-3-1001'
        $result.phase | Should Be 'disabled'
        $result.instanceId | Should Be $script:instance
        $script:installSteps | Should Be @('copy','register-app','register-database','pool','certificate-signing','Prepare','Initialize','access-','PrepareDatabaseBoot','access-database-runtime','start-database','Enroll','database-stop','certificate-TLS','signer-grant','site','firewall','access-','verify-disabled','verify-enrollment')
        $script:installStates[-1] | Should Be 'disabled'
        (Get-Content -LiteralPath (Join-Path $root 'site/audience.txt') -Raw) | Should Be ('urn:pcmrp:policy:'+([guid]$script:instance).ToString('N'))
        Assert-MockCalled Disable-PilotRuntime -Scope It -Exactly 1 -ParameterFilter { $Profiles.Count -eq 1 -and $Profiles[0] -ceq 'database' }
        Assert-MockCalled Start-PilotPrivateService -Scope It -Exactly 0 -ParameterFilter { $Profile -eq 'app' }
    }
    It 'does not enroll certificates or services on an occupied root' {
        New-Item -ItemType Directory -Path $root | Out-Null
        { Install-PilotHost $root $TestDrive ('A'*64) '10.211.89.98' '10.211.89.40' 'S-1-5-21-1-2-3-1001' } | Should Throw 'preexisting root'
        $script:installSteps.Count | Should Be 0
    }
    It 'resolves two Windows people before preparation and retains the original pair' {
        $admin='S-1-5-21-1-2-3-1001'; $stockroom='S-1-5-21-1-2-3-1002'
        $result=Install-PilotHost $root $TestDrive ('A'*64) '10.211.89.98' '10.211.89.40' $admin -StockroomSid $stockroom
        $result.allowedSid | Should Be $admin
        $result.stockroomSid | Should Be $stockroom
        $result.preparationSha256 | Should Be ('F'*64)
        Assert-MockCalled Assert-PilotEnrolledPeople -Scope It -Exactly 1
        Assert-MockCalled Assert-PilotPerson -Scope It -ParameterFilter { $Sid -ceq $admin }
        Assert-MockCalled Assert-PilotPerson -Scope It -ParameterFilter { $Sid -ceq $stockroom }
        Assert-MockCalled Invoke-PilotSetup -Scope It -Exactly 1 -ParameterFilter { $Operation -eq 'Prepare' -and $AllowedSid -ceq $admin -and $StockroomSid -ceq $stockroom }
        Assert-MockCalled Invoke-PilotSetup -Scope It -Exactly 0 -ParameterFilter { $Operation -ne 'Prepare' -and ($AllowedSid -or $StockroomSid) }
    }
    It 'stops before claiming a root if the second identity is absent or identical' {
        $admin='S-1-5-21-1-2-3-1001'
        Mock Assert-PilotPerson { throw 'unknown Windows person' } -ParameterFilter { $Sid -ceq 'S-1-5-21-1-2-3-1002' }
        { Install-PilotHost $root $TestDrive ('A'*64) '10.211.89.98' '10.211.89.40' $admin -StockroomSid $admin } | Should Throw 'separate Windows person'
        { Install-PilotHost $root $TestDrive ('A'*64) '10.211.89.98' '10.211.89.40' $admin -StockroomSid 'S-1-5-21-1-2-3-1002' } | Should Throw 'unknown Windows person'
        Test-Path -LiteralPath $root | Should Be $false
        $script:installSteps.Count | Should Be 0
    }
    It 'continues a verified initial boot without repeating cluster preparation or registration' {
        $boot=[guid]::NewGuid().ToString('N')
        New-Item -ItemType Directory -Path (Join-Path $root 'site') -Force | Out-Null
        $enrollment=@{instanceId=$script:instance;signingCertificate=('E'*40);address='10.211.89.98'}
        Complete-PilotHostInstallation $root $enrollment @{} ('C'*64) $boot
        $enrollment.phase | Should Be 'disabled'
        $script:installSteps | Should Be @('start-database','Enroll','database-stop','certificate-TLS','signer-grant','site','firewall','access-','verify-disabled','verify-enrollment')
        Assert-MockCalled Start-PilotPrivateService -Scope It -Exactly 1 -ParameterFilter { $Profile -ceq 'database' -and $ResumeInitialBoot -ceq $boot }
        Assert-MockCalled Initialize-PilotDatabase -Scope It -Exactly 0
        Assert-MockCalled Register-PilotService -Scope It -Exactly 0
    }
    It 'retains failed preparation and contains without retrying or opening the endpoint' {
        $script:installFailure='Initialize'
        { Install-PilotHost $root $TestDrive ('A'*64) '10.211.89.98' '10.211.89.40' 'S-1-5-21-1-2-3-1001' } | Should Throw 'installation failed'
        Test-Path -LiteralPath $root | Should Be $true
        $script:installSteps[-1] | Should Be 'contain'
        $script:installStates[-1] | Should Be 'failed'
        $script:installSteps -contains 'start-database' | Should Be $false
        $script:installSteps -contains 'site' | Should Be $false
    }
    It 'always stops the database after failed backend enrollment' {
        $script:installFailure='Enroll'
        { Install-PilotHost $root $TestDrive ('A'*64) '10.211.89.98' '10.211.89.40' 'S-1-5-21-1-2-3-1001' } | Should Throw 'installation failed'
        $script:installSteps[-3..-1] | Should Be @('Enroll','database-stop','contain')
        $script:installSteps -contains 'site' | Should Be $false
    }
    It 'attempts database cleanup when its initial start fails' {
        $script:installFailure='start'
        { Install-PilotHost $root $TestDrive ('A'*64) '10.211.89.98' '10.211.89.40' 'S-1-5-21-1-2-3-1001' } | Should Throw 'installation failed'
        $script:installSteps[-3..-1] | Should Be @('start-database','database-stop','contain')
    }
    It 'reports the initial startup failure even when cleanup evidence is unavailable' {
        $script:installFailure='start'
        $script:failedCleanup=$true
        $script:installWarnings=@()
        Mock Write-Warning { $script:installWarnings+=@($Message) }
        { Install-PilotHost $root $TestDrive ('A'*64) '10.211.89.98' '10.211.89.40' 'S-1-5-21-1-2-3-1001' } | Should Throw 'installation failed'
        ($script:installWarnings -join ' ') | Should Match 'synthetic startup failure'
        ($script:installWarnings -join ' ') | Should Match 'Initial database cleanup is unverified'
        $script:installSteps[-3..-1] | Should Be @('start-database','database-stop','contain')
        $script:installSteps -contains 'site' | Should Be $false
    }
    It 'does not advance without exact database cleanup' {
        $script:failedCleanup=$true
        { Install-PilotHost $root $TestDrive ('A'*64) '10.211.89.98' '10.211.89.40' 'S-1-5-21-1-2-3-1001' } | Should Throw 'installation failed'
        $script:installSteps -contains 'certificate-TLS' | Should Be $false
        $script:installSteps -contains 'site' | Should Be $false
    }
    It 'contains final verification failure and keeps the ownership failed' {
        $script:installFailure='verify'
        { Install-PilotHost $root $TestDrive ('A'*64) '10.211.89.98' '10.211.89.40' 'S-1-5-21-1-2-3-1001' } | Should Throw 'installation failed'
        $script:installSteps[-2..-1] | Should Be @('verify-enrollment','contain')
        $script:installStates[-1] | Should Be 'failed'
    }
    It 'still attempts containment if even ownership persistence is unavailable' {
        $script:installFailure='save'
        { Install-PilotHost $root $TestDrive ('A'*64) '10.211.89.98' '10.211.89.40' 'S-1-5-21-1-2-3-1001' } | Should Throw 'installation failed'
        $script:installSteps | Should Be @('contain')
    }
}

Describe 'Backend public enrollment evidence' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $instance=[guid]::NewGuid().ToString('D')
        foreach ($name in @('admin','backend')) { New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null }
        foreach ($name in @('instance.id','backend.json','signer-public.pem','tls.pem','tls-key.pem')) {
            [IO.File]::WriteAllText((Join-Path $root ('backend/'+$name)),'synthetic')
        }
        [IO.File]::WriteAllText((Join-Path $root 'backend/instance.id'),$instance)
        [IO.File]::WriteAllText((Join-Path $root 'backend/tls.pem'),"-----BEGIN CERTIFICATE-----`nAQID`n-----END CERTIFICATE-----`n")
        $hash=[Security.Cryptography.SHA256]::Create()
        try { $pin=[BitConverter]::ToString($hash.ComputeHash([byte[]]@(1,2,3))).Replace('-','') } finally { $hash.Dispose() }
        $record=@{schema='pilot-backend-enrolled-1';synthetic=$true;instance_id=$instance;certificateSha256=$pin;
            files=@(Get-ChildItem -LiteralPath (Join-Path $root 'backend') | ForEach-Object { @{path=$_.Name;sha256=(Get-FileHash -LiteralPath $_.FullName).Hash} })}
        Write-PilotNewJson (Join-Path $root 'admin/backend.complete.json') $record
    }
    It 'corroborates all backend hashes, exact instance and public DER fingerprint' {
        Read-PilotBackendEnrollment $root $instance | Should Be $pin
        [IO.File]::AppendAllText((Join-Path $root 'backend/backend.json'),'changed')
        { Read-PilotBackendEnrollment $root $instance } | Should Throw 'bytes differ'
    }
    It 'binds Companion TLS to its distinct service, cluster and source records' {
        $source=[guid]::NewGuid().ToString('D');$cluster=[guid]::NewGuid().ToString('D')
        [IO.File]::WriteAllText((Join-Path $root 'admin/cluster.id'),$cluster)
        [IO.File]::WriteAllText((Join-Path $root 'admin/source-instance.id'),$source)
        [IO.File]::WriteAllText((Join-Path $root 'backend/source-instance.id'),$source)
        $companion=@{schema='companion-backend-enrolled-1';instanceId=$instance;clusterId=$cluster;sourceInstanceId=$source;certificateSha256=$pin;
            files=@(Get-ChildItem -LiteralPath (Join-Path $root 'backend') | ForEach-Object { @{path=$_.Name;sha256=(Get-FileHash -LiteralPath $_.FullName).Hash} })}
        [IO.File]::WriteAllText((Join-Path $root 'admin/backend.complete.json'),($companion | ConvertTo-Json -Depth 8))
        Read-PilotBackendEnrollment $root $instance 'companion' | Should Be $pin
        { Read-PilotBackendEnrollment $root $instance } | Should Throw 'receipt differs'
        [IO.File]::WriteAllText((Join-Path $root 'admin/cluster.id'),([guid]::NewGuid().ToString('D')))
        { Read-PilotBackendEnrollment $root $instance 'companion' } | Should Throw 'receipt differs'
        [IO.File]::WriteAllText((Join-Path $root 'admin/cluster.id'),$cluster)
        [IO.File]::WriteAllText((Join-Path $root 'backend/source-instance.id'),([guid]::NewGuid().ToString('D')))
        { Read-PilotBackendEnrollment $root $instance 'companion' } | Should Throw 'receipt differs'
    }
    It 'rejects another instance and duplicate backend paths' {
        { Read-PilotBackendEnrollment $root ([guid]::NewGuid().ToString('D')) } | Should Throw 'receipt differs'
        $record.files+=$record.files[0]
        [IO.File]::WriteAllText((Join-Path $root 'admin/backend.complete.json'),($record | ConvertTo-Json -Depth 8))
        { Read-PilotBackendEnrollment $root $instance } | Should Throw 'inventory'
    }
    It 'rejects a public certificate pin inconsistent with the enrolled bytes' {
        $record.certificateSha256='A'*64
        [IO.File]::WriteAllText((Join-Path $root 'admin/backend.complete.json'),($record | ConvertTo-Json -Depth 8))
        { Read-PilotBackendEnrollment $root $instance } | Should Throw 'enrollment pin'
    }
}
