# Load only the fixture's helper functions. These tests never change IIS or HTTP.sys.
class TestNamedIisSites : System.Collections.ObjectModel.KeyedCollection[string,psobject] {
    [string] GetKeyForItem([psobject]$item) { return $item.Name }
}
function New-PilotIisManager { throw 'This test must use its in-memory IIS collection.' }
$path = Join-Path $PSScriptRoot 'Start-DetachedCapacityGateway.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($path,[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw $errors[0].Message }
foreach ($node in $ast.FindAll({param($a) $a -is [Management.Automation.Language.FunctionDefinitionAst]},$false)) {
    . ([scriptblock]::Create($node.Extent.Text))
}

Describe 'Detached PFX enrollment' {
    BeforeEach {
        $script:thumb = 'A' * 40
        $script:owner = 'Companion-Capacity-' + ([guid]::NewGuid()).ToString('N')
        $script:fileAlias = $script:owner
        $script:storedAlias = $script:owner
        $script:entry = Join-Path $TestDrive $script:thumb
        $script:secret = New-Object Security.SecureString
        Mock Get-PfxData { @{EndEntityCertificates=@(@{Thumbprint=$script:thumb;FriendlyName=$script:fileAlias});OtherCertificates=@()} }
        Mock Import-PfxCertificate { @{FriendlyName='detached result'} }
        Mock Get-Item { @{Thumbprint=$script:thumb;FriendlyName=$script:storedAlias;HasPrivateKey=$true} } -ParameterFilter { $LiteralPath -eq $script:entry }
    }
    It 'refuses a legacy role alias before importing its key' {
        $script:fileAlias = 'sign'
        { Import-TestOwnedCertificate 'test.pfx' $script:secret $TestDrive $script:thumb $script:owner } | Should Throw
        Assert-MockCalled Import-PfxCertificate -Times 0 -Exactly
    }
    It 'requires the fresh store entry to retain this fixture owner' {
        $script:storedAlias = 'tls'
        { Import-TestOwnedCertificate 'test.pfx' $script:secret $TestDrive $script:thumb $script:owner } | Should Throw
        Assert-MockCalled Import-PfxCertificate -Times 1 -Exactly
    }
    It 'returns the verified stored entry after a successful import' {
        $stored = Import-TestOwnedCertificate 'test.pfx' $script:secret $TestDrive $script:thumb $script:owner
        $stored.FriendlyName | Should Be $script:owner
        $stored.HasPrivateKey | Should Be $true
    }
}

Describe 'Detached loopback TLS ownership' {
    BeforeEach {
        $script:endpoint = '127.0.0.1:59123'
        $script:testAppId = '{01234567-89ab-cdef-8123-456789abcdef}'
        $script:iisAppId = '{4dc3e181-e14b-4a21-b022-59fc669b0914}'
        $script:metadata = @{publicThumbprint=('A' * 40);signerThumbprint=('B' * 40)}
        $script:registration = $null
        $script:writes = @()
        Mock Invoke-TestNetsh {
            $action = $Arguments[1]
            if ($action -ceq 'show') {
                if (!$script:registration) { return @{Code=1;Text='The system cannot find the file specified.'} }
                return @{Code=0; Text=("IP:port : $endpoint`nCertificate Hash : {0}`nApplication ID : {1}`nCertificate Store Name : {2}" -f
                    $script:registration.Thumbprint,$script:registration.AppId,$script:registration.Store)}
            }
            $script:writes += ,($Arguments -join ' ')
            if ($action -ceq 'add') {
                $script:registration = @{Thumbprint=$Arguments[4].Substring('certhash='.Length)
                    AppId=$Arguments[5].Substring('appid='.Length);Store=$Arguments[6].Substring('certstorename='.Length)}
            } elseif ($action -ceq 'delete') {
                $script:registration = $null
            }
            return @{Code=0;Text='OK'}
        }
    }
    It 'registers only the pinned endpoint, then verifies and removes it exactly once' {
        Register-TestTls
        $script:writes[0] | Should Be ("http add sslcert ipport=$endpoint certhash=" + $metadata.publicThumbprint + " appid=$testAppId certstorename=MY")
        {Register-TestTls} | Should Throw
        $before = Get-TestTlsBinding $endpoint
        Remove-TestTls $before
        Remove-TestTls $before
        $script:writes.Count | Should Be 2
        $script:writes[1] | Should Be "http delete sslcert ipport=$endpoint"
    }
    It 'leaves a different certificate, application or store alone' {
        foreach ($other in @(
            @{Thumbprint=('B' * 40);AppId=$testAppId;Store='MY'},
            @{Thumbprint=$metadata.publicThumbprint;AppId='{11111111-aaaa-bbbb-cccc-222222222222}';Store='MY'},
            @{Thumbprint=$metadata.publicThumbprint;AppId=$testAppId;Store='WebHosting'}
        )) {
            $script:registration = $other
            {Assert-TestTlsOwner (Get-TestTlsBinding $endpoint) -AllowIis} | Should Throw
            {Remove-TestTls $null} | Should Throw
        }
        $script:writes.Count | Should Be 0
    }
    It 'requires the private AppId on initial registration; IIS identity alone cannot authorize deletion' {
        $script:registration = @{Thumbprint=$metadata.publicThumbprint;AppId=$iisAppId;Store='MY'}
        {Assert-TestTlsOwner (Get-TestTlsBinding $endpoint)} | Should Throw
        {Remove-TestTls $null} | Should Throw
        $script:writes.Count | Should Be 0
    }
    It 'fails closed if the Windows registration cannot be identified' {
        {ConvertFrom-TestTlsBinding ('Certificate Hash : ' + $metadata.publicThumbprint)} | Should Throw
    }
}

Describe 'IIS taking ownership of its dedicated HTTP.sys binding' {
    BeforeEach {
        $script:instance = [guid]::NewGuid().ToString('N')
        $script:name = 'Companion-Capacity-' + $instance
        $script:testAppId = ([guid]$instance).ToString('B')
        $script:iisAppId = '{4dc3e181-e14b-4a21-b022-59fc669b0914}'
        $script:port = 59230
        $script:endpoint = '127.0.0.1:59230'
        $script:binding = $endpoint+':'
        $script:root = New-Item -ItemType Directory -Path (Join-Path $TestDrive $instance)
        $acl = Get-Acl -LiteralPath $root.FullName
        $acl.SetAccessRuleProtection($true,$false)
        $userSid = [Security.Principal.WindowsIdentity]::GetCurrent().User
        $acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new($userSid,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
        Set-Acl -LiteralPath $root.FullName -AclObject $acl
        $script:sitePath = Join-Path $root.FullName 'site'
        $script:marker = Join-Path $root.FullName 'owned-iis.json'
        $script:witness = Join-Path $root.FullName 'verified-iis-binding.json'
        $script:utf8 = [Text.UTF8Encoding]::new($false)
        $sha = [Security.Cryptography.SHA256]::Create()
        try {$hash = [BitConverter]::ToString($sha.ComputeHash([byte[]]@(1,2,3))).Replace('-','')} finally {$sha.Dispose()}
        $script:metadata = @{publicThumbprint=('A'*40);signerThumbprint=('B'*40);backendCertificateSha256=$hash}
        @{instance=$instance;directory=$root.FullName;appId=$testAppId;endpoint=$endpoint;publicThumbprint=$metadata.publicThumbprint} | ConvertTo-Json | Set-Content $marker
        $script:cert = @{Thumbprint=$metadata.publicThumbprint;FriendlyName=$name;RawData=[byte[]]@(1,2,3)}
        Mock Get-Item {$script:cert} -ParameterFilter {$LiteralPath -like 'Cert:\LocalMachine\My\*'}
        $script:sites = [TestNamedIisSites]::new()
        $script:poolMap = @{}
        $script:poolMap[$name] = @{Name=$name}
        $script:site = [pscustomobject]@{Name=$name;Applications=@{'/'=@{ApplicationPoolName=$name;VirtualDirectories=@{'/'=@{PhysicalPath=$sitePath}}}}
            Bindings=@(@{Protocol='https';BindingInformation=$binding;SslFlags=0;CertificateStoreName='MY';CertificateHash=[byte[]](@(170)*20)})}
        $script:sites.Add($site)
        $script:manager = [pscustomobject]@{Sites=$sites;ApplicationPools=$poolMap}
        $script:manager | Add-Member ScriptMethod Dispose {}
        Mock New-PilotIisManager {$script:manager}
        $script:registration = [pscustomobject]@{Endpoint=$endpoint;Thumbprint=$metadata.publicThumbprint;AppId=$iisAppId;Store='MY'}
        $script:alsoUsesLeaf = $false
        Mock Get-TestTlsBinding {$script:registration}
        Mock Invoke-TestNetsh {
            if ($Arguments[1] -ceq 'delete') {$script:registration=$null;return @{Code=0;Text='OK'}}
            $text = "SSL Certificate bindings:"
            if ($script:registration) {$text += "`nIP:port : $endpoint`nCertificate Hash : " + $script:registration.Thumbprint}
            if ($script:alsoUsesLeaf) {$text += "`nIP:port : 127.0.0.1:59232`nCertificate Hash : " + $metadata.publicThumbprint}
            return @{Code=0;Text=$text}
        }
    }
    It 'verifies the exclusive site and then removes a matching residual, with idempotent replay' {
        Assert-TestTlsOwner $registration -AllowIis
        $before = $registration
        $sites.Clear()
        $poolMap.Clear()
        Remove-TestTls $before
        Remove-TestTls $before
        Assert-MockCalled Invoke-TestNetsh -ParameterFilter {$Arguments[1] -ceq 'delete'} -Times 1 -Exactly -Scope It
    }
    It 'allows IIS to remove the registration when it removes the site' {
        Assert-TestTlsOwner $registration -AllowIis
        $before = $registration
        $script:registration = $null
        Remove-TestTls $before
        Assert-MockCalled Invoke-TestNetsh -ParameterFilter {$Arguments[1] -ceq 'delete'} -Times 0 -Exactly -Scope It
    }
    It 'refuses a missing proof, changed tuple, or tampered residual proof' {
        $before = $registration
        $sites.Clear()
        $poolMap.Clear()
        {Remove-TestTls $before} | Should Throw
        $sites.Add($site)
        $poolMap[$name]=@{Name=$name}
        Assert-TestTlsOwner $registration -AllowIis
        $sites.Clear()
        $poolMap.Clear()
        $script:registration = [pscustomobject]@{Endpoint=$endpoint;Thumbprint=$metadata.publicThumbprint;AppId=$testAppId;Store='MY'}
        {Remove-TestTls $before} | Should Throw
        $script:registration = $before
        $proof = Get-Content -LiteralPath $witness -Raw | ConvertFrom-Json
        $proof.certificateSha256 = '0'*64
        $proof | ConvertTo-Json | Set-Content $witness
        {Remove-TestTls $before} | Should Throw
        Assert-MockCalled Invoke-TestNetsh -ParameterFilter {$Arguments[1] -ceq 'delete'} -Times 0 -Exactly -Scope It
    }
    It 'refuses the standard AppId with <mismatch>' -TestCases @(
        @{mismatch='a foreign store label'; change={$cert.FriendlyName='unrelated'}}
        @{mismatch='different public DER'; change={$cert.RawData=[byte[]]@(2)}}
        @{mismatch='a second HTTP.sys user of the leaf'; change={$script:alsoUsesLeaf=$true}}
        @{mismatch='a wildcard site binding'; change={$site.Bindings[0].BindingInformation='*:59230:'}}
        @{mismatch='a different IIS certificate'; change={$site.Bindings[0].CertificateHash=[byte[]](@(102)*20)}}
        @{mismatch='a different IIS store'; change={$site.Bindings[0].CertificateStoreName='WebHosting'}}
        @{mismatch='an unrelated physical path'; change={$site.Applications['/'].VirtualDirectories['/'].PhysicalPath=$TestDrive}}
        @{mismatch='a missing app pool'; change={$poolMap.Clear()}}
        @{mismatch='a competing site binding'; change={
            $sites.Add([pscustomobject]@{Name='another';Applications=@();Bindings=@(@{Protocol='https';EndPoint=@{Port=$port}})})
        }}
        @{mismatch='a shared app pool'; change={
            $sites.Add([pscustomobject]@{Name='another';Applications=@(@{ApplicationPoolName=$name});Bindings=@()})
        }}
        @{mismatch='a different ownership marker'; change={
            $record=Get-Content $marker -Raw | ConvertFrom-Json
            $record.instance='foreign'
            $record | ConvertTo-Json | Set-Content $marker
        }}
        @{mismatch='a writable registration record'; change={
            $acl=Get-Acl -LiteralPath $marker
            $otherUser=[Security.Principal.SecurityIdentifier]::new('S-1-5-19')
            $acl.SetAccessRule([Security.AccessControl.FileSystemAccessRule]::new($otherUser,'Write','Allow'))
            Set-Acl -LiteralPath $marker -AclObject $acl
        }}
    ) {
        param($mismatch,$change)
        & $change
        {Assert-TestTlsOwner $registration -AllowIis} | Should Throw
        Test-Path -LiteralPath $witness | Should Be $false
    }
}

Describe 'Detached physical IIS limit profiles' {
    BeforeEach {
        $script:instance=[guid]::NewGuid().ToString('N')
        $script:name='Companion-Capacity-'+$instance
        $script:port=59230
        $script:binding='127.0.0.1:59230:'
        $script:root=New-Item -ItemType Directory -Path (Join-Path $TestDrive $instance)
        $script:utf8=[Text.UTF8Encoding]::new($false)
        $script:site=@{Bindings=@(@{Protocol='https';BindingInformation=$binding});Applications=@{'/'=@{ApplicationPoolName=$name}}
            Limits=@{MaxConnections=16;ConnectionTimeout=[TimeSpan]::FromSeconds(40)}}
        $script:pool=@{QueueLength=10;ProcessModel=@{MaxProcesses=1}}
        $script:manager=[pscustomobject]@{Sites=@{$name=$site};ApplicationPools=@{$name=$pool}}
        $script:manager | Add-Member ScriptMethod Dispose {}
        Mock New-PilotIisManager {$script:manager}
    }
    It 'records the actual site, pool and numeric limits for <connections>/<queue>' -TestCases @(
        @{connections=16;queue=10}
        @{connections=48;queue=10}
        @{connections=48;queue=32}
    ) {
        param($connections,$queue)
        $maxConnections=$connections
        $queueLength=$queue
        $site.Limits.MaxConnections=$connections
        $pool.QueueLength=$queue
        Write-TestEffectiveLimits
        $receipt=Get-Content -LiteralPath (Join-Path $root.FullName 'effective-limits.json') -Raw | ConvertFrom-Json
        $receipt.instance | Should Be $instance
        $receipt.port | Should Be $port
        $receipt.max_connections | Should Be $connections
        $receipt.queue_length | Should Be $queue
        $receipt.max_processes | Should Be 1
        $receipt.connection_timeout_seconds | Should Be 40
        {Write-TestEffectiveLimits} | Should Throw
    }
    It 'refuses a readback for another site or unapplied queue change' {
        $maxConnections=16
        $queueLength=32
        {Write-TestEffectiveLimits} | Should Throw
        $queueLength=10
        $site.Bindings[0].BindingInformation='*:59230:'
        {Write-TestEffectiveLimits} | Should Throw
        Test-Path -LiteralPath (Join-Path $root.FullName 'effective-limits.json') | Should Be $false
    }
}

Describe 'Detached pool access and shutdown on Windows' {
    It 'grants traverse on the root, read on site files and signing key, and nothing on adjacent files' {
        $directory = (New-Item -ItemType Directory -Path (Join-Path $TestDrive 'private')).FullName
        $site = (New-Item -ItemType Directory -Path (Join-Path $directory 'site')).FullName
        $bin = (New-Item -ItemType Directory -Path (Join-Path $site 'bin')).FullName
        $signer = (New-Item -ItemType File -Path (Join-Path $directory 'synthetic-key')).FullName
        $private = (New-Item -ItemType File -Path (Join-Path $directory 'synthetic-data')).FullName
        $audience = (New-Item -ItemType File -Path (Join-Path $site 'audience.txt')).FullName
        $handler = (New-Item -ItemType File -Path (Join-Path $bin 'synthetic.dll')).FullName
        # LocalService is resolvable without creating an app pool or account.
        # The entire test directory contains only newly created, empty files.
        $testSid = 'S-1-5-19'
        Grant-TestGatewayAccess $directory $site $signer $testSid
        foreach ($expected in @(@($directory,'Traverse'),@($private,''),@($signer,'Read'),@($audience,'ReadAndExecute'),@($handler,'ReadAndExecute'))) {
            $rules = @((Get-Acl -LiteralPath $expected[0]).GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]) |
                Where-Object { $_.IdentityReference.Value -ceq $testSid })
            if (!$expected[1]) { $rules.Count | Should Be 0; continue }
            $rules.Count | Should Be 1
            $permission = [Security.AccessControl.FileSystemRights]::($expected[1])
            ($rules[0].FileSystemRights -band $permission) | Should Be $permission
            ($rules[0].FileSystemRights -band [Security.AccessControl.FileSystemRights]::WriteData) | Should Be 0
            if ($expected[0] -ceq $directory) {
                ($rules[0].FileSystemRights -band [Security.AccessControl.FileSystemRights]::ListDirectory) | Should Be 0
                $rules[0].InheritanceFlags | Should Be 'None'
            }
        }
    }
    It 'waits for the captured Windows process before returning from pool shutdown' {
        $name = 'Companion-Capacity-disposable'
        $child = Start-Process powershell.exe -ArgumentList '-NoProfile -NonInteractive -Command "Start-Sleep -Seconds 2"' -WindowStyle Hidden -PassThru
        try {
            $manager = @{WorkerProcesses=@(@{AppPoolName=$name;ProcessId=$child.Id})}
            $pool = [pscustomobject]@{State='Started'}
            $pool | Add-Member ScriptMethod Stop { $this.State='Stopped' }
            Stop-TestIisPool $manager $pool
            $pool.State | Should Be 'Stopped'
            $child.HasExited | Should Be $true
        } finally { $null=$child.WaitForExit(10000); $child.Dispose() }
    }
}

Describe 'Recovery of an interrupted detached IIS cleanup' {
    BeforeEach {
        $root = Get-Item -LiteralPath $TestDrive
        $instance = [guid]::NewGuid().ToString('N')
        $name = 'Companion-Capacity-'+$instance
        $testAppId = ([guid]$instance).ToString('B')
        $endpoint = '127.0.0.1:55001'
        $marker = Join-Path $root.FullName 'owned-iis.json'
        $metadata = @{publicThumbprint=('A'*40);signerThumbprint=('B'*40)}
        [IO.File]::WriteAllText($marker,(@{instance=$instance;directory=$root.FullName;appId=$testAppId;endpoint=$endpoint;publicThumbprint=$metadata.publicThumbprint}|ConvertTo-Json))
        $script:cleanupCount = 0
        $script:cleanupLocations = @()
        $script:cleanupConfig = [pscustomobject]@{}
        $script:cleanupConfig | Add-Member ScriptMethod GetLocationPaths { return $script:cleanupLocations }
        $script:cleanupManager = [pscustomobject]@{Sites=[TestNamedIisSites]::new();ApplicationPools=@{};WorkerProcesses=@()}
        $script:cleanupManager | Add-Member ScriptMethod GetApplicationHostConfiguration { return $script:cleanupConfig }
        $script:cleanupManager | Add-Member ScriptMethod CommitChanges { $script:cleanupCount++ }
        $script:cleanupManager | Add-Member ScriptMethod Dispose {}
        Mock New-PilotIisManager { $script:cleanupManager }
        Mock Assert-TestProofAccess {}
        Mock Assert-TestCertificateConsumers {}
        Mock Get-TestTlsBinding { $null }
        Mock Remove-TestTls {}
        Mock Test-Path { $false } -ParameterFilter { $LiteralPath -like 'Cert:*' }
    }
    It 'clears only its marker after an earlier call already removed the site and pool' {
        Clear-TestGateway
        (Test-Path -LiteralPath $marker) | Should Be $false
        Clear-TestGateway
        $script:cleanupCount | Should Be 0
    }
    It 'preserves an unpaired pool and its marker for inspection' {
        $script:cleanupManager.ApplicationPools[$name] = @{Name=$name}
        { Clear-TestGateway } | Should Throw
        $script:cleanupCount | Should Be 0
        (Test-Path -LiteralPath $marker) | Should Be $true
        $script:cleanupManager.ApplicationPools.ContainsKey($name) | Should Be $true
    }
    It 'preserves an unpaired or unexpected location and its marker for inspection' {
        foreach ($suffix in '','/employee','/foreign') {
            $script:cleanupLocations = @(($name+$suffix))
            { Clear-TestGateway } | Should Throw
        }
        $script:cleanupCount | Should Be 0
        (Test-Path -LiteralPath $marker) | Should Be $true
    }
}
