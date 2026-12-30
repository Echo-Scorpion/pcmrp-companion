# Initial enrollment boundaries. All certificate-store, ACL and SCM mutations
# are mocked. Only ordinary synthetic files are created beneath TestDrive.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot enrollment syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Fixed disabled service registration' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path (Join-Path $root 'service') -Force | Out-Null
        $executable=Join-Path $root 'service/Pcmrp.PilotService.exe'
        [IO.File]::WriteAllBytes($executable,[byte[]]@(1,2,3))
        $hash=(Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash
        $script:registered=$null; $script:registerFailure=$false
        Mock Get-OwnedWindowsService { $script:registered }
        Mock Invoke-PilotNativeOwner {
            if ($script:registerFailure) { throw 'synthetic registration failure' }
            $script:registered=@{State='Stopped';StartMode='Disabled'}
        }
    }
    It 'registers only the verified fixed profile and confirms disabled SCM state' {
        Register-PilotService $root 'app' $hash
        Test-Path -LiteralPath (Join-Path $root 'app.registration.json') | Should Be $true
        Assert-MockCalled Invoke-PilotNativeOwner -Scope It -Exactly 1 -ParameterFilter { $Arguments -ceq '--register' -and $Seconds -eq 15 -and $Executable.EndsWith('\service\Pcmrp.PilotService.exe') }
    }
    It 'refuses preexisting registrations or changed executable bytes' {
        $script:registered=@{State='Stopped';StartMode='Disabled'}
        { Register-PilotService $root 'app' $hash } | Should Throw 'already exists'
        $script:registered=$null
        { Register-PilotService $root 'app' ('A'*64) } | Should Throw 'reviewed package'
        Assert-MockCalled Invoke-PilotNativeOwner -Scope It -Exactly 0
    }
    It 'retains failed registration intent and blocks blind retry' {
        $script:registerFailure=$true
        { Register-PilotService $root 'app' $hash } | Should Throw 'registration failure'
        $script:registerFailure=$false
        { Register-PilotService $root 'app' $hash } | Should Throw
        Assert-MockCalled Invoke-PilotNativeOwner -Scope It -Exactly 1
    }
    It 'does not accept a native success without stopped disabled service readback' {
        Mock Invoke-PilotNativeOwner { $script:registered=@{State='Running';StartMode='Automatic'} }
        { Register-PilotService $root 'app' $hash } | Should Throw 'not verified'
    }
}

Describe 'Owned pilot certificate enrollment' {
    BeforeEach {
        $script:keyPath=Join-Path $TestDrive 'synthetic-key'
        [IO.File]::WriteAllText($script:keyPath,'synthetic bytes, not a key')
        $enrollment=@{token=([guid]::NewGuid().ToString('N'));address='10.211.89.98';signingCertificate=('A'*40);publicCertificate=('A'*40);publicSha256=('B'*64);signingKeyPath=$script:keyPath;publicKeyPath=$script:keyPath;poolSid='S-1-5-82-1-2-3-4-5'}
        $script:certificate=[pscustomobject]@{FriendlyName=('PCMRP pilot signing '+$enrollment.token);Disposed=$false}
        $script:certificate | Add-Member ScriptMethod Dispose { $this.Disposed=$true }
        $script:keyAcl=New-PilotDescriptor $false
        Mock New-SelfSignedCertificate {
            $script:issued=@{policy=$KeyExportPolicy;length=$KeyLength;store=$CertStoreLocation;friendly=$FriendlyName;usage=$KeyUsage;extensions=$TextExtension;subject=$Subject;notAfter=$NotAfter}
            $script:certificate
        }
        Mock Get-PilotCertificateDetails { @{thumbprint=('A'*40);sha256=('B'*64);keyPath=$script:keyPath;public=([byte[]]@(1,2,3))} }
        Mock Get-Item { $script:certificate } -ParameterFilter { @($LiteralPath)[0] -like 'Cert:*' }
        Mock Get-Acl { $script:keyAcl }
        Mock Set-Acl { $script:keyAcl=$AclObject }
    }
    It 'keeps the Companion signing identity separate with a nonexportable 90-day key' {
        $before=Get-Date
        $null=New-OwnedHostCertificate 'signing' $enrollment 'companion'
        Assert-MockCalled New-SelfSignedCertificate -Scope It -Exactly 1
        $script:issued.subject | Should Be 'CN=PCMRP Companion signing'
        $script:issued.friendly | Should Be ('PCMRP Companion signing '+$enrollment.token)
        $script:issued.policy | Should Be 'NonExportable'
        $script:issued.length | Should Be 2048
        ($script:issued.notAfter -ge $before.AddDays(90) -and $script:issued.notAfter -le (Get-Date).AddDays(90)) | Should Be $true
    }
    It 'grants the Companion pool read access only to its owned Companion signing certificate' {
        $script:certificate.FriendlyName=('PCMRP Companion signing '+$enrollment.token)
        { Read-PilotHostCertificate 'signing' $enrollment } | Should Throw 'ownership'
        Grant-PilotSigningKey $enrollment 'companion'
        { Assert-PilotDescriptor $script:keyAcl $false @{$enrollment.poolSid='Read'} } | Should Not Throw
        Assert-MockCalled Set-Acl -Scope It -Exactly 1
    }
    It 'creates signing material nonexportable and administrator-only' {
        (New-PilotHostCertificate 'signing' $enrollment).thumbprint | Should Be ('A'*40)
        Assert-MockCalled New-SelfSignedCertificate -Scope It -Exactly 1
        $script:issued.policy | Should Be 'NonExportable'
        $script:issued.length | Should Be 2048
        $script:issued.store | Should Be 'Cert:\LocalMachine\My'
        $script:issued.friendly | Should Be ('PCMRP pilot signing '+$enrollment.token)
        $script:issued.usage -contains 'DigitalSignature' | Should Be $true
        $script:issued.extensions | Should BeNullOrEmpty
        $script:certificate.Disposed | Should Be $true
    }
    It 'binds the public TLS certificate to only the enrolled IPv4 endpoint' {
        $null=New-PilotHostCertificate 'TLS' $enrollment
        Assert-MockCalled New-SelfSignedCertificate -Scope It -Exactly 1 -ParameterFilter {
            $TextExtension -contains '2.5.29.17={text}IPAddress=10.211.89.98' -and
            $TextExtension -contains '2.5.29.37={text}1.3.6.1.5.5.7.3.1' -and $KeyUsage -contains 'KeyEncipherment'
        }
    }
    It 'grants only the dedicated pool read access to its existing owned signer' {
        Grant-PilotSigningKey $enrollment
        { Assert-PilotDescriptor $script:keyAcl $false @{$enrollment.poolSid='Read'} } | Should Not Throw
        Assert-MockCalled Set-Acl -Scope It -Exactly 1 -ParameterFilter { @($LiteralPath)[0] -eq $script:keyPath }
    }
    It 'refuses another enrollment certificate before touching its key permissions' {
        $script:certificate.FriendlyName='unrelated certificate'
        { Grant-PilotSigningKey $enrollment } | Should Throw 'ownership'
        Assert-MockCalled Set-Acl -Scope It -Exactly 0
    }
    It 'does not repair unexpected existing private-key grants' {
        $script:keyAcl=New-PilotDescriptor $false @{'S-1-5-21-1-2-3-1001'='Read'}
        { Grant-PilotSigningKey $enrollment } | Should Throw
        Assert-MockCalled Set-Acl -Scope It -Exactly 0
    }
    It 'rejects a different CNG key path or public TLS hash' {
        $enrollment.signingKeyPath=Join-Path $TestDrive 'different-key'
        { Read-PilotHostCertificate 'signing' $enrollment } | Should Throw 'key or public bytes'
        $script:certificate.FriendlyName=('PCMRP pilot TLS '+$enrollment.token)
        $enrollment.publicSha256='C'*64
        { Read-PilotHostCertificate 'TLS' $enrollment } | Should Throw 'key or public bytes'
    }
}
