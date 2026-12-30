# Windows PowerShell/Pester. Extract pure guards; never execute installation or alter IIS/firewall.
$source = Join-Path $PSScriptRoot 'Set-UpProof.ps1'
$tokens = $null
$errors = $null
$ast = [Management.Automation.Language.Parser]::ParseFile($source,[ref]$tokens,[ref]$errors)
foreach ($function in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) {
    . ([scriptblock]::Create($function.Extent.Text))
}
# Exercise the actual Disable entrypoint without its process exit or installation preamble.
$disableBranch = $ast.Find({ param($node)
    $node -is [Management.Automation.Language.IfStatementAst] -and
    $node.Clauses[0].Item1.Extent.Text -eq '$Mode -eq ''Disable'''
},$true)
$disableMode = [scriptblock]::Create((@($disableBranch.Clauses[0].Item2.Statements | Where-Object {
    $_ -isnot [Management.Automation.Language.ExitStatementAst]
} | ForEach-Object { $_.Extent.Text }) -join "`n"))
Add-Type @'
using System.Collections;
using System.Collections.Generic;
public sealed class ProofNamedItems : IEnumerable {
    readonly Dictionary<string,object> items = new Dictionary<string,object>();
    public object this[string name] { get { object value; return items.TryGetValue(name,out value) ? value : null; } }
    public int Count { get { return items.Count; } }
    public void Add(string name, object value) { items.Add(name,value); }
    public IEnumerator GetEnumerator() { return items.Values.GetEnumerator(); }
}
'@

Describe 'IIS schema compatibility' {
    It 'configures the production pool within the installed IIS queue range' {
        $schemaPath=Join-Path $env:windir 'System32\inetsrv\config\schema\IIS_schema.xml'
        # Independent Windows schema, not a fake setter repeating the chosen value.
        if (-not (Test-Path -LiteralPath $schemaPath)) { throw 'IIS schema unavailable; run this check on a Windows host with IIS tooling.' }
        $attribute=(Select-Xml -LiteralPath $schemaPath -XPath "//sectionSchema[@name='system.applicationHost/applicationPools']/collection/attribute[@name='queueLength']").Node
        $range=@($attribute.validationParameter.Split(',') | ForEach-Object { [long]$_ })
        $pool=[pscustomobject]@{ManagedRuntimeVersion=''; ManagedPipelineMode=''; ProcessModel=[pscustomobject]@{IdentityType=''; MaxProcesses=0}; Enable32BitAppOnWin64=$true; QueueLength=0}
        Set-ProofPoolSettings $pool
        ($pool.QueueLength -ge $range[0] -and $pool.QueueLength -le $range[1]) | Should Be $true
    }
}

Describe 'Queue repair enrollment and retained artifacts' {
    BeforeEach {
        $EnableMissingFeatures=$false
        $ClientAddress=[ipaddress]'192.0.2.2'; $allowedSid='fixture-sid'
        $state=[pscustomobject]@{phase='failed-inspect-before-retry'; client='192.0.2.2'; allowedSid=$allowedSid; token='fixture-token'; certificate=('A' * 40)}
        $siteName='proof'; $poolName='proof'
        $manager=[pscustomobject]@{Sites=[ProofNamedItems]::new(); ApplicationPools=[ProofNamedItems]::new()}
        $root=Join-Path $TestDrive 'repair'; $content=Join-Path $root 'site'
        New-Item -ItemType Directory -Path (Join-Path $content 'bin') -Force | Out-Null
        $dll=Join-Path $TestDrive 'package.dll'
        [IO.File]::WriteAllBytes($dll,[byte[]]@(7,8,9))
        Copy-Item -LiteralPath $dll -Destination (Join-Path $content 'bin\Pcmrp.AuthProof.dll') -Force
        [IO.File]::WriteAllBytes((Join-Path $root 'server.cer'),[byte[]]@(1,2,3))
        $script:repairCertificate=[pscustomobject]@{Thumbprint=$state.certificate; HasPrivateKey=$true; FriendlyName='PCMRP identity proof fixture-token'; Subject='CN=PCMRP isolated identity proof'; Issuer='CN=PCMRP isolated identity proof'; NotBefore=(Get-Date).AddDays(-1); NotAfter=(Get-Date).AddDays(20); RawData=[byte[]]@(1,2,3)}
        Mock Assert-PrivatePath {}
        Mock Get-Item { $script:repairCertificate } -ParameterFilter { $LiteralPath -like 'Cert:*' }
    }
    It 'accepts only the failed enrollment without feature servicing' { { Assert-RepairEnrollment } | Should Not Throw }
    It 'refuses servicing even with an otherwise valid failed enrollment' {
        $EnableMissingFeatures=$true
        { Assert-RepairEnrollment } | Should Throw 'does not permit feature servicing'
    }
    It 'refuses other lifecycle phases' {
        foreach ($phase in @('preparing','awaiting-restart','ready-for-client-verification','disabled')) {
            $state.phase=$phase
            { Assert-RepairEnrollment } | Should Throw 'recorded failed enrollment'
        }
    }
    It 'refuses a changed tester or source address' {
        $state.allowedSid='different'
        { Assert-RepairEnrollment } | Should Throw
        $state.allowedSid=$allowedSid; $state.client='192.0.2.3'
        { Assert-RepairEnrollment } | Should Throw
    }
    It 'accepts absence of both uncommitted IIS resources' { { Assert-NoProofIisResources $manager } | Should Not Throw }
    It 'refuses an existing site' {
        $manager.Sites.Add($siteName,[pscustomobject]@{})
        { Assert-NoProofIisResources $manager } | Should Throw 'no adoption'
    }
    It 'refuses an orphaned existing pool' {
        $manager.ApplicationPools.Add($poolName,[pscustomobject]@{})
        { Assert-NoProofIisResources $manager } | Should Throw 'no adoption'
    }
    It 'reuses the exact retained certificate' { (Get-RepairCertificate).Thumbprint | Should Be $state.certificate }
    It 'refuses a changed handler binary' {
        [IO.File]::WriteAllBytes((Join-Path $content 'bin\Pcmrp.AuthProof.dll'),[byte[]]@(0))
        { Get-RepairCertificate } | Should Throw 'Retained handler differs'
    }
    It 'refuses a mismatched public certificate' {
        [IO.File]::WriteAllBytes((Join-Path $root 'server.cer'),[byte[]]@(0))
        { Get-RepairCertificate } | Should Throw 'Saved public certificate differs'
    }
    It 'refuses unavailable or expired private-key certificates' {
        $script:repairCertificate.HasPrivateKey=$false
        { Get-RepairCertificate } | Should Throw 'owned, valid'
        $script:repairCertificate.HasPrivateKey=$true; $script:repairCertificate.NotAfter=(Get-Date).AddDays(-1)
        { Get-RepairCertificate } | Should Throw 'owned, valid'
    }
    It 'refuses a certificate with another ownership token' {
        $script:repairCertificate.FriendlyName='other'
        { Get-RepairCertificate } | Should Throw 'owned, valid'
    }
    It 'refuses an untrusted retained path before reusing a certificate' {
        Mock Assert-PrivatePath { throw 'Untrusted path' }
        { Get-RepairCertificate } | Should Throw 'Untrusted path'
    }
}

Describe 'Proof setup source and ownership guards' {
    BeforeEach {
        $siteName='PCMRP-Identity-Proof'; $poolName=$siteName; $port=18443
        $content=Join-Path $TestDrive 'site'
        $state=[pscustomobject]@{token='fixture-token'; address='192.0.2.1'; client='192.0.2.2'; certificate='0102'}
        $site=[pscustomobject]@{
            Bindings=@([pscustomobject]@{Protocol='https'; BindingInformation='192.0.2.1:18443:'; CertificateHash=[byte[]]@(1,2)})
            Applications=@{'/'=[pscustomobject]@{ApplicationPoolName=$poolName; VirtualDirectories=@{'/'=[pscustomobject]@{PhysicalPath=$content}}}}
            Name=$siteName
        }
        $sites=[ProofNamedItems]::new()
        $sites.Add($siteName,$site)
        $manager=[pscustomobject]@{Sites=$sites}
    }
    It 'parses the complete installer and client' {
        $errors.Count | Should Be 0
        $clientErrors=$null; $clientTokens=$null
        [Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Test-FromLaptop.ps1'),[ref]$clientTokens,[ref]$clientErrors) | Out-Null
        $clientErrors.Count | Should Be 0
    }
    It 'accepts no site during an early setup failure' {
        $manager.Sites=[ProofNamedItems]::new()
        { Assert-ProofSite $manager } | Should Not Throw
    }
    It 'accepts the exact owned site' { { Assert-ProofSite $manager } | Should Not Throw }
    It 'reports missing certificate metadata without a null conversion crash' {
        $site.Bindings[0].CertificateHash=$null
        { Assert-ProofSite $manager } | Should Throw 'certificate registration is missing'
    }
    It 'can contain the exact owned site with missing certificate metadata' {
        $site.Bindings[0].CertificateHash=$null
        { Assert-ProofSite $manager -AllowMissingCertificate } | Should Not Throw
    }
    It 'still refuses a different certificate during containment' {
        $site.Bindings[0].CertificateHash=[byte[]]@(3,4)
        { Assert-ProofSite $manager -AllowMissingCertificate } | Should Throw 'does not match'
    }
    It 'refuses a pool shared by another site' {
        $applications=[ProofNamedItems]::new()
        $applications.Add('/',[pscustomobject]@{ApplicationPoolName=$poolName})
        $manager.Sites.Add('other',[pscustomobject]@{Name='other'; Applications=$applications})
        { Assert-ProofSite $manager } | Should Throw 'Another site'
    }
    # Sites is an IIS named collection: expose both a string indexer and enumerable elements.
    It 'refuses a proof-name site pointing at another directory' {
        $site.Applications['/'].VirtualDirectories['/'].PhysicalPath=Join-Path $TestDrive 'other'
        { Assert-ProofSite $manager } | Should Throw 'does not match'
    }
    It 'refuses a proof-name site with another certificate' {
        $site.Bindings[0].CertificateHash=[byte[]]@(3,4)
        { Assert-ProofSite $manager } | Should Throw 'does not match'
    }
    It 'refuses an additional binding' {
        $site.Bindings+= $site.Bindings[0]
        { Assert-ProofSite $manager } | Should Throw 'does not match'
    }
    It 'refuses an extra application' {
        $site.Applications['/other']=$site.Applications['/']
        { Assert-ProofSite $manager } | Should Throw 'does not match'
    }
    It 'refuses another application pool assignment' {
        $site.Applications['/'].ApplicationPoolName='DefaultAppPool'
        { Assert-ProofSite $manager } | Should Throw 'does not match'
    }
    It 'refuses modified preexisting configuration' {
        Mock Read-Layout { @{'sites/site:production'='changed'} }
        { Assert-ExistingLayout ([pscustomobject]@{'sites/site:production'='original'}) } | Should Throw 'existing IIS'
    }
    It 'refuses removed preexisting configuration' {
        Mock Read-Layout { @{} }
        { Assert-ExistingLayout ([pscustomobject]@{'sites/site:production'='original'}) } | Should Throw 'existing IIS'
    }
    It 'permits new component pools without changing existing configuration' {
        Mock Read-Layout { @{'sites/site:production'='original'; 'applicationPools/add:component'='new'} }
        { Assert-ExistingLayout ([pscustomobject]@{'sites/site:production'='original'}) } | Should Not Throw
    }
    It 'blocks every IPv4 address except the selected source' {
        $ranges=@(Get-OtherAddresses ([ipaddress]'192.0.2.2'))
        $ranges.Count | Should Be 2
        $ranges[0] | Should Be '0.0.0.0-192.0.2.1'
        $ranges[1] | Should Be '192.0.2.3-255.255.255.255'
    }
    It 'does not underflow at the first IPv4 address' {
        @(Get-OtherAddresses ([ipaddress]'0.0.0.0'))[0] | Should Be '0.0.0.1-255.255.255.255'
    }
    It 'does not overflow at the final IPv4 address' {
        @(Get-OtherAddresses ([ipaddress]'255.255.255.255'))[0] | Should Be '0.0.0.0-255.255.255.254'
    }
}

Describe 'Failure cleanup attempts independent owned resources' {
    BeforeEach {
        $siteName='owned-site'; $poolName='owned-pool'; $allowRule='owned-rule'
        $state=[pscustomobject]@{client='192.0.2.2'}
        $script:stops=[Collections.Generic.List[string]]::new()
        $site=[pscustomobject]@{State='Started'; ServerAutoStart=$true}
        $site | Add-Member ScriptMethod Stop { $script:stops.Add('site') }
        $pool=[pscustomobject]@{State='Started'}
        $pool | Add-Member ScriptMethod Stop { $script:stops.Add('pool') }
        $script:manager=[pscustomobject]@{Sites=@{$siteName=$site}; ApplicationPools=@{$poolName=$pool}}
        $script:manager | Add-Member ScriptMethod CommitChanges { $script:stops.Add('commit') }
        $script:manager | Add-Member ScriptMethod Dispose { }
        Mock New-ProofManager { $script:manager }
        Mock Assert-ProofSite { }
        Mock Assert-ProofRule { $true }
        Mock Disable-NetFirewallRule { $script:stops.Add('firewall') }
    }
    It 'disables automatic start and stops both owned IIS resources' {
        Disable-Proof
        ($script:stops -join ',') | Should Be 'firewall,commit,site,pool'
        $script:manager.Sites[$siteName].ServerAutoStart | Should Be $false
    }
    It 'still stops IIS after an effective firewall read fails after startup' {
        Mock Assert-ProofRule { throw 'policy read failed' }
        { Disable-Proof } | Should Throw 'policy read failed'
        ($script:stops -join ',') | Should Be 'commit,site,pool'
    }
    It 'still stops IIS after disabling the rule fails' {
        Mock Disable-NetFirewallRule { throw 'rule write failed' }
        { Disable-Proof } | Should Throw 'rule write failed'
        ($script:stops -join ',') | Should Be 'commit,site,pool'
    }
    It 'still stops the pool if the site stop fails' {
        $script:manager.Sites[$siteName] | Add-Member ScriptMethod Stop { throw 'site failed' } -Force
        { Disable-Proof } | Should Throw 'site failed'
        ($script:stops -join ',') | Should Be 'firewall,commit,pool'
    }
    It 'still stops both resources if persisting autostart fails' {
        $script:manager | Add-Member ScriptMethod CommitChanges { throw 'commit failed' } -Force
        { Disable-Proof } | Should Throw 'commit failed'
        ($script:stops -join ',') | Should Be 'firewall,site,pool'
    }
    It 'does not stop an unverified site or pool' {
        Mock Assert-ProofSite { throw 'ownership mismatch' }
        { Disable-Proof } | Should Throw 'ownership mismatch'
        ($script:stops -join ',') | Should Be 'firewall'
    }
}

Describe 'Missing TLS registration containment and evidence' {
    BeforeEach {
        $siteName='proof'; $poolName='proof'; $port=18443
        $allowRule='proof-allow'; $blockRule='proof-block'; $content=Join-Path $TestDrive 'site'
        $state=[pscustomobject]@{client='192.0.2.2'; address='192.0.2.1'; certificate='0102'; token='fixture'; phase='failed-inspect-before-retry'; existingLayout=[pscustomobject]@{}}
        $script:site=[pscustomobject]@{
            Name=$siteName; State='Started'; ServerAutoStart=$true
            Bindings=@([pscustomobject]@{Protocol='https'; BindingInformation='192.0.2.1:18443:'; CertificateHash=$null; CertificateStoreName=$null})
            Applications=@{'/'=[pscustomobject]@{ApplicationPoolName=$poolName; VirtualDirectories=@{'/'=[pscustomobject]@{PhysicalPath=$content}}}}
        }
        $script:pool=[pscustomobject]@{State='Started'; QueueLength=10; ProcessModel=[pscustomobject]@{IdentityType='ApplicationPoolIdentity'}}
        $script:site | Add-Member ScriptMethod Stop { $this.State='Stopped' }
        $script:pool | Add-Member ScriptMethod Stop { $this.State='Stopped' }
        $sites=[ProofNamedItems]::new(); $sites.Add($siteName,$script:site)
        $pools=[ProofNamedItems]::new(); $pools.Add($poolName,$script:pool)
        $script:manager=[pscustomobject]@{Sites=$sites; ApplicationPools=$pools}
        $script:manager | Add-Member ScriptMethod CommitChanges { }
        $script:manager | Add-Member ScriptMethod Dispose { }
        $script:allow=[pscustomobject]@{Name=$allowRule; Description='fixture'; Enabled='True'; Action='Allow'}
        Mock New-ProofManager { $script:manager }
        Mock Assert-ProofRule { $true }
        Mock Disable-NetFirewallRule { $script:allow.Enabled='False' }
        Mock Get-NetFirewallRule { $script:allow }
        Mock Read-Layout { @{} }
    }
    It 'runs the real ownership guard and stops the partial site despite its null certificate' {
        Disable-Proof
        $report=Read-ProofStatus
        $report.disabledVerified | Should Be $true
        $report.site.bindings[0].certificateHash | Should BeNullOrEmpty
        $report.existingLayoutUnchanged | Should Be $true
    }
    It 'does not claim containment while the site is running' { (Read-ProofStatus).disabledVerified | Should Be $false }
    It 'verifies a pool that finishes stopping after the stop request returns' {
        $script:pool | Add-Member ScriptMethod Stop { $this.State='Stopping' } -Force
        Mock Start-Sleep { $script:pool.State='Stopped' }
        Mock Save-State { }
        $report = & $disableMode | ConvertFrom-Json
        $report.disabledVerified | Should Be $true
        $report.phase | Should Be 'disabled'
        Assert-MockCalled Start-Sleep -Scope It -Exactly 1
        Assert-MockCalled Save-State -Scope It -Exactly 1
    }
    It 'waits for both a stopping site and the effective allow rule to become disabled' {
        $script:site | Add-Member ScriptMethod Stop { $this.State='Stopping' } -Force
        $script:effectiveEnabled='True'
        Mock Get-NetFirewallRule {
            if ($PolicyStore -eq 'ActiveStore') {
                [pscustomobject]@{Name='proof-allow'; Description='fixture'; Enabled=$script:effectiveEnabled; Action='Allow'}
            } else { $script:allow }
        }
        Mock Start-Sleep {
            if ($script:site.State -eq 'Stopping') { $script:site.State='Stopped' }
            else { $script:effectiveEnabled='False' }
        }
        Mock Save-State { }
        $report = & $disableMode | ConvertFrom-Json
        $report.disabledVerified | Should Be $true
        Assert-MockCalled Start-Sleep -Scope It -Exactly 2
        Assert-MockCalled Save-State -Scope It -Exactly 1
    }
    It 'reports final state without saving disabled when the pool never stops' {
        $script:pool | Add-Member ScriptMethod Stop { $this.State='Stopping' } -Force
        Mock Start-Sleep { }
        Mock Save-State { }
        $failure = try { & $disableMode; throw 'Expected containment failure' } catch { $_.Exception.Message }
        $failure | Should Match 'Containment could not be verified'
        $failure | Should Match '"disabledVerified":false'
        $failure | Should Match '"state":"Stopping"'
        $state.phase | Should Be 'failed-inspect-before-retry'
        Assert-MockCalled Start-Sleep -Scope It -Exactly 39
        Assert-MockCalled Save-State -Scope It -Exactly 0
    }
    It 'does not retry or save success when status cannot be read' {
        $script:managerReads=0
        Mock New-ProofManager {
            if ($script:managerReads++ -gt 0) { throw 'status unavailable' }
            $script:manager
        }
        Mock Start-Sleep { }
        Mock Save-State { }
        { & $disableMode } | Should Throw 'status unavailable'
        $state.phase | Should Be 'failed-inspect-before-retry'
        Assert-MockCalled Start-Sleep -Scope It -Exactly 0
        Assert-MockCalled Save-State -Scope It -Exactly 0
    }
    It 'does not verify or save success after a cleanup action fails' {
        Mock Disable-NetFirewallRule { throw 'rule write failed' }
        Mock Save-State { }
        { & $disableMode } | Should Throw 'rule write failed'
        $script:site.State | Should Be 'Stopped'
        $script:pool.State | Should Be 'Stopped'
        Assert-MockCalled New-ProofManager -Scope It -Exactly 1
        Assert-MockCalled Save-State -Scope It -Exactly 0
    }
    It 'does not claim containment while its pool is running' {
        Disable-Proof; $script:pool.State='Started'
        (Read-ProofStatus).disabledVerified | Should Be $false
    }
    It 'does not claim containment if autostart remains enabled' {
        Disable-Proof; $script:site.ServerAutoStart=$true
        (Read-ProofStatus).disabledVerified | Should Be $false
    }
    It 'does not claim containment if an effective allow rule remains enabled' {
        Disable-Proof
        Mock Get-NetFirewallRule {
            if($PolicyStore -eq 'ActiveStore') {[pscustomobject]@{Name='proof-allow'; Description='fixture'; Enabled='True'; Action='Allow'}} else {$script:allow}
        }
        (Read-ProofStatus).disabledVerified | Should Be $false
    }
    It 'reports an existing-site change rather than falsely claiming coexistence' {
        Disable-Proof
        Mock Read-Layout { @{} }
        $state.existingLayout=[pscustomobject]@{'sites/site:existing'='original'}
        (Read-ProofStatus).existingLayoutUnchanged | Should Be $false
    }
    It 'still refuses a shared pool when certificate metadata is missing' {
        $applications=[ProofNamedItems]::new()
        $applications.Add('/',[pscustomobject]@{ApplicationPoolName=$poolName})
        $script:manager.Sites.Add('other',[pscustomobject]@{Name='other'; Applications=$applications})
        { Disable-Proof } | Should Throw 'Another site'
        $script:site.State | Should Be 'Started'
        $script:pool.State | Should Be 'Started'
    }
}

Describe 'TLS repair and activation boundary' {
    BeforeEach {
        $EnableMissingFeatures=$false; $ClientAddress=[ipaddress]'192.0.2.2'; $allowedSid='fixture-sid'
        $siteName='proof'; $poolName='proof'; $port=18443; $allowRule='proof-allow'; $blockRule='proof-block'
        $features=@('fixture-feature'); $content=Join-Path $TestDrive 'tls-site'
        New-Item -ItemType Directory -Path $content -Force | Out-Null
        Get-ProofWebConfig 'fixture-sid' | Set-Content -LiteralPath (Join-Path $content 'web.config')
        $state=[pscustomobject]@{phase='disabled'; client='192.0.2.2'; address='192.0.2.1'; allowedSid=$allowedSid; token='0123456789abcdef0123456789abcdef'; certificate='0102'; existingLayout=[pscustomobject]@{}}
        $script:events=[Collections.Generic.List[string]]::new()
        $script:tlsSite=[pscustomobject]@{
            Name=$siteName; State='Stopped'; ServerAutoStart=$false
            Bindings=@([pscustomobject]@{Protocol='https'; BindingInformation='192.0.2.1:18443:'; CertificateHash=$null; CertificateStoreName=''; SslFlags=0})
            Applications=@{'/'=[pscustomobject]@{ApplicationPoolName=$poolName; VirtualDirectories=@{'/'=[pscustomobject]@{PhysicalPath=$content}}}}
            Limits=[pscustomobject]@{MaxConnections=4; ConnectionTimeout=[TimeSpan]::FromSeconds(10)}
        }
        $script:tlsPool=[pscustomobject]@{State='Stopped'; ManagedRuntimeVersion='v4.0'; ManagedPipelineMode='Integrated'; Enable32BitAppOnWin64=$false; QueueLength=10; ProcessModel=[pscustomobject]@{IdentityType='ApplicationPoolIdentity'; MaxProcesses=1}}
        $script:tlsPool | Add-Member ScriptMethod Start { $this.State='Started'; $script:events.Add('pool') }
        $script:tlsSite | Add-Member ScriptMethod Start { if($script:tlsPool.State -ne 'Started'){throw 'Pool must start first'}; $this.State='Started'; $script:events.Add('site') }
        $sites=[ProofNamedItems]::new(); $sites.Add($siteName,$script:tlsSite)
        $pools=[ProofNamedItems]::new(); $pools.Add($poolName,$script:tlsPool)
        $script:windows=@{enabled=$true; useKernelMode=$true}
        $script:tokenChecking=[int]2
        $script:windows | Add-Member ScriptMethod GetChildElement { param($name) @{tokenChecking=$script:tokenChecking} }
        $script:config=[pscustomobject]@{}
        $script:config | Add-Member ScriptMethod GetSection { param($name,$site) if($name -like '*/anonymousAuthentication'){@{enabled=$false}}else{$script:windows} }
        $script:tlsManager=[pscustomobject]@{Sites=$sites; ApplicationPools=$pools}
        $script:tlsManager | Add-Member ScriptMethod GetApplicationHostConfiguration { $script:config }
        $script:tlsManager | Add-Member ScriptMethod CommitChanges { $script:events.Add('commit') }
        $script:tlsManager | Add-Member ScriptMethod Dispose { }
        $script:tlsAllow=[pscustomobject]@{Name=$allowRule; Description=$state.token; Enabled='False'; Action='Allow'}
        $script:tlsBlock=[pscustomobject]@{Name=$blockRule; Description=$state.token; Enabled='True'; Action='Block'}
        Mock New-ProofManager { $script:tlsManager }
        Mock Get-ProofPoolSid { [Security.Principal.SecurityIdentifier]::new('S-1-5-82-1-2-3-4-5') }
        Mock Get-RepairCertificate { [pscustomobject]@{RawData=[byte[]]@(1,2,3)} }
        Mock Get-WindowsOptionalFeature { [pscustomobject]@{State='Enabled'} }
        Mock Read-Layout { @{} }
        Mock Assert-ProofRule { $true }
        Mock Get-NetFirewallRule { $script:tlsAllow; $script:tlsBlock }
        Mock Enable-NetFirewallRule { $script:tlsAllow.Enabled='True'; $script:events.Add('allow') }
        Mock Write-ProofReady { $script:events.Add('ready') }
        Mock Stop-FailedProof { $script:events.Add('contain') }
        Mock Invoke-ProofNetsh {
            if($Arguments[1] -eq 'add') {
                $script:events.Add('register'); $script:tlsSite.Bindings[0].CertificateHash=[byte[]]@(1,2); $script:tlsSite.Bindings[0].CertificateStoreName='My'
            }
            [pscustomobject]@{exitCode=0; output=''}
        }
    }
    It 'registers and reads back the certificate before starting the pool, site and allow rule' {
        Repair-ProofTls
        ($script:events -join ',') | Should Be 'register,commit,pool,site,allow,ready'
        Assert-MockCalled Invoke-ProofNetsh -Scope It -Exactly 1 -ParameterFilter {
            ($Arguments -join ' ') -eq 'http add sslcert ipport=192.0.2.1:18443 certhash=0102 appid={01234567-89ab-cdef-0123-456789abcdef} certstorename=MY'
        }
    }
    It 'accepts the actual IIS Int32 value for required token checking' {
        $script:tokenChecking=[int]2
        { Assert-TlsRepairState $script:tlsManager } | Should Not Throw
    }
    It 'resumes only the valid retained registration without adding another one' {
        $script:tlsSite.Bindings[0].CertificateHash=[byte[]]@(1,2)
        $script:tlsSite.Bindings[0].CertificateStoreName='My'
        Resume-Proof
        ($script:events -join ',') | Should Be 'commit,pool,site,allow,ready'
        Assert-MockCalled Invoke-ProofNetsh -Scope It -Exactly 0
    }
    It 'refuses Resume with missing or mismatched registration' {
        { Resume-Proof } | Should Throw 'certificate registration is missing'
        $script:tlsSite.Bindings[0].CertificateHash=[byte[]]@(3,4)
        $script:tlsSite.Bindings[0].CertificateStoreName='My'
        { Resume-Proof } | Should Throw
        $script:events.Count | Should Be 0
    }
    It 'requires the stale journal to be reconciled through Disable before Resume' {
        $state.phase='ready-for-client-verification'
        { Resume-Proof } | Should Throw 'same disabled enrollment'
        $script:events.Count | Should Be 0
    }
    It 'refuses Resume after unrelated proof web configuration changes' {
        $script:tlsSite.Bindings[0].CertificateHash=[byte[]]@(1,2)
        $script:tlsSite.Bindings[0].CertificateStoreName='My'
        (Get-ProofWebConfig 'fixture-sid').Replace('executionTimeout="10"','executionTimeout="60"') | Set-Content -LiteralPath (Join-Path $content 'web.config')
        { Resume-Proof } | Should Throw 'web configuration changed'
        $script:events.Count | Should Be 0
    }
    It 'contains a failed Resume startup without registering TLS again' {
        $script:tlsSite.Bindings[0].CertificateHash=[byte[]]@(1,2)
        $script:tlsSite.Bindings[0].CertificateStoreName='My'
        $script:tlsPool | Add-Member ScriptMethod Start { throw 'fixture startup failed' } -Force
        { Resume-Proof } | Should Throw 'fixture startup failed'
        ($script:events -join ',') | Should Be 'commit,contain'
        Assert-MockCalled Invoke-ProofNetsh -Scope It -Exactly 0
    }
    It 'rejects weaker, missing and unexpected token checking values before mutation' {
        foreach ($value in @(0,1,3,$null,'2',2.4)) {
            $script:tokenChecking=$value
            { Repair-ProofTls } | Should Throw
            $script:events.Count | Should Be 0
        }
    }
    It 'refuses a running or automatically starting site before registration' {
        $script:tlsSite.ServerAutoStart=$true
        { Repair-ProofTls } | Should Throw 'automatic start off'
        $script:events.Count | Should Be 0
    }
    It 'waits for transitional startup before opening the allow rule' {
        $script:observations=0
        $script:tlsPool | Add-Member ScriptMethod Start { $this.State='Starting'; $script:events.Add('pool') } -Force
        $script:tlsSite | Add-Member ScriptMethod Start { $this.State='Starting'; $script:events.Add('site') } -Force
        Mock New-ProofManager {
            if($script:events.Contains('site')) {
                $script:observations++
                if($script:observations -ge 2) {$script:tlsPool.State='Started'; $script:tlsSite.State='Started'}
            }
            $script:tlsManager
        }
        Mock Start-Sleep { $script:events.Add('wait') }
        Repair-ProofTls
        ($script:events -join ',') | Should Be 'register,commit,pool,site,wait,allow,ready'
    }
    It 'contains a startup that never reaches Started without opening the allow rule' {
        $script:tlsSite | Add-Member ScriptMethod Start { $this.State='Starting'; $script:events.Add('site') } -Force
        Mock Start-Sleep { }
        { Repair-ProofTls } | Should Throw 'did not reach Started'
        ($script:events -join ',') | Should Be 'register,commit,pool,site,contain'
        Assert-MockCalled Start-Sleep -Scope It -Exactly 39
        Assert-MockCalled Enable-NetFirewallRule -Scope It -Exactly 0
    }
    It 'refuses another lifecycle phase or changed enrollment before mutation' {
        $state.phase='failed-inspect-before-retry'
        { Repair-ProofTls } | Should Throw 'same disabled enrollment'
        $state.phase='disabled'; $state.allowedSid='different'
        { Repair-ProofTls } | Should Throw 'same disabled enrollment'
        $script:events.Count | Should Be 0
    }
    It 'refuses feature servicing and changed authentication' {
        $EnableMissingFeatures=$true
        { Repair-ProofTls } | Should Throw 'no feature servicing'
        $EnableMissingFeatures=$false; $script:windows.enabled=$false
        { Repair-ProofTls } | Should Throw 'authentication settings do not match'
        $script:events.Count | Should Be 0
    }
    It 'refuses an existing registration instead of updating or replacing it' {
        Mock Invoke-ProofNetsh { [pscustomobject]@{exitCode=0; output='IP:port : 192.0.2.1:18443'} }
        { Repair-ProofTls } | Should Throw 'already reserves'
        $script:events.Count | Should Be 0
    }
    It 'refuses a disabled block rule before registration' {
        $script:tlsBlock.Enabled='False'
        { Repair-ProofTls } | Should Throw 'enablement differs'
        $script:events.Count | Should Be 0
    }
    It 'refuses changed content identity before registration' {
        '<configuration><appSettings><add key="AllowedSid" value="other" /></appSettings></configuration>' | Set-Content -LiteralPath (Join-Path $content 'web.config')
        { Repair-ProofTls } | Should Throw 'SID configuration changed'
        $script:events.Count | Should Be 0
    }
    It 'contains native registration failures without activating anything' {
        Mock Invoke-ProofNetsh { [pscustomobject]@{exitCode=if($Arguments[1] -eq 'add'){1}else{0}; output='native error'} }
        { Repair-ProofTls } | Should Throw 'registration failed'
        ($script:events -join ',') | Should Be 'contain'
    }
    It 'contains success-without-persistence instead of opening the firewall' {
        Mock Invoke-ProofNetsh { [pscustomobject]@{exitCode=0; output=''} }
        { Repair-ProofTls } | Should Throw 'certificate registration is missing'
        ($script:events -join ',') | Should Be 'contain'
    }
    It 'contains a wrong persisted certificate store' {
        Mock Invoke-ProofNetsh {
            if($Arguments[1] -eq 'add') {$script:tlsSite.Bindings[0].CertificateHash=[byte[]]@(1,2); $script:tlsSite.Bindings[0].CertificateStoreName='Other'}
            [pscustomobject]@{exitCode=0; output=''}
        }
        { Repair-ProofTls } | Should Throw 'store did not persist'
        ($script:events -join ',') | Should Be 'contain'
    }
}

Describe 'Owned content read permission' {
    BeforeEach {
        $adminSid=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
        $systemSid=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
        $reader=[Security.Principal.SecurityIdentifier]::new('S-1-5-82-1-2-3-4-5')
        $script:acl=[Security.AccessControl.DirectorySecurity]::new()
        $script:acl.SetOwner($adminSid)
        Mock Get-Item { [pscustomobject]@{Attributes=[IO.FileAttributes]::Directory} }
        Mock Get-Acl { $script:acl }
    }
    It 'accepts only the enrolled pool read/execute permission on content' {
        $script:acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($reader,'ReadAndExecute,Synchronize','Allow'))
        { Assert-PrivatePath 'fixture' $reader } | Should Not Throw
        { Assert-PrivatePath 'fixture' } | Should Throw 'another identity access'
    }
    It 'refuses pool write access' {
        $script:acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($reader,'Modify','Allow'))
        { Assert-PrivatePath 'fixture' $reader } | Should Throw 'another identity access'
    }
}

foreach ($name in @('Get-NetFirewallPortFilter','Get-NetFirewallAddressFilter','Get-NetFirewallApplicationFilter','Get-NetFirewallServiceFilter')) {
    Set-Item -Path "Function:$name" -Value { param([Parameter(ValueFromPipeline)]$InputObject) process {} }
}

Describe 'Proof firewall effective ownership' {
    BeforeEach {
        $port=18443
        $state=[pscustomobject]@{token='fixture'; address='192.0.2.1'}
        $script:rule=[pscustomobject]@{Description='fixture'; Direction='Inbound'; Action='Allow'; Profile='Any'; Name='owned'}
        $script:ports=[pscustomobject]@{Protocol='TCP'; LocalPort='18443'; RemotePort='Any'}
        $script:addresses=[pscustomobject]@{LocalAddress='192.0.2.1'; RemoteAddress='192.0.2.2'}
        Mock Get-NetFirewallRule { $script:rule }
        Mock Get-NetFirewallPortFilter { $script:ports }
        Mock Get-NetFirewallAddressFilter { $script:addresses }
        Mock Get-NetFirewallApplicationFilter { [pscustomobject]@{Program='Any'} }
        Mock Get-NetFirewallServiceFilter { [pscustomobject]@{Service='Any'} }
    }
    It 'accepts the exact persistent and active rule' { Assert-ProofRule 'owned' 'Allow' @('192.0.2.2') | Should Be $true }
    It 'accepts a missing rule for early disable' {
        Mock Get-NetFirewallRule { @() }
        Assert-ProofRule 'owned' 'Allow' @('192.0.2.2') | Should Be $false
    }
    It 'refuses a rule absent from effective policy' {
        Mock Get-NetFirewallRule { if ($PolicyStore -eq 'PersistentStore') { $script:rule } }
        { Assert-ProofRule 'owned' 'Allow' @('192.0.2.2') } | Should Throw 'both effective'
    }
    It 'refuses a broader source' {
        $script:addresses.RemoteAddress='Any'
        { Assert-ProofRule 'owned' 'Allow' @('192.0.2.2') } | Should Throw 'differs'
    }
    It 'refuses another ownership token' {
        $script:rule.Description='another'
        { Assert-ProofRule 'owned' 'Allow' @('192.0.2.2') } | Should Throw 'differs'
    }
    It 'refuses another port or protocol' {
        $script:ports.LocalPort='443'
        { Assert-ProofRule 'owned' 'Allow' @('192.0.2.2') } | Should Throw 'differs'
        $script:ports.LocalPort='18443'; $script:ports.Protocol='UDP'
        { Assert-ProofRule 'owned' 'Allow' @('192.0.2.2') } | Should Throw 'differs'
    }
}
