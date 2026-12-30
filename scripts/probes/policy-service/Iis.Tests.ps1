# Pure IIS configuration and mocked endpoint operations. No IIS/firewall changes.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot IIS syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Pilot firewall admission' {
    BeforeEach {
        $enrollment=@{address='10.211.89.98';client='10.211.89.20';token=([guid]::NewGuid().ToString('N'))}
        $script:ruleRows=@{}
        foreach ($store in @('PersistentStore','ActiveStore')) {
            $script:ruleRows[$store]=@{}
            foreach ($kind in @('Allow','BlockOthers')) {
                # Real NetSecurity type adapters expose Name from InstanceID and
                # enum properties from their numeric CIM fields. ClientOnly does
                # not create a rule or contact the provider.
                $properties=@{InstanceID=('PCMRP-Policy-Pilot-'+$kind);Description=$enrollment.token;Direction=[uint16]1;Action=[uint16]$(if ($kind -eq 'Allow') {2} else {4});Profiles=[uint16]0;Enabled=[uint16]$(if ($kind -eq 'Allow') {2} else {1})}
                $row=New-CimInstance -ClassName MSFT_NetFirewallRule -Namespace root/standardcimv2 -Property $properties -ClientOnly
                $script:ruleRows[$store][$kind]=$row
            }
        }
        $script:portFilter=@{Protocol='TCP';LocalPort='18448';RemotePort='Any'}
        $script:localAddress=$enrollment.address; $script:remoteAddress=$enrollment.client
        $script:ruleProgram='Any'; $script:ruleService='Any'
        $script:effectiveStale=$false
        Mock Get-NetFirewallRule { @($script:ruleRows[@($PolicyStore)[0]].Values) }
        Mock Get-NetFirewallPortFilter { $script:portFilter }
        Mock Get-NetFirewallAddressFilter {
            $name=@($AssociatedNetFirewallRule)[0].Name
            @{LocalAddress=$script:localAddress;RemoteAddress=$(if ($name.EndsWith('-Allow')) { @($script:remoteAddress) } else { @(Get-PilotOtherAddresses $script:remoteAddress) })}
        }
        Mock Get-NetFirewallApplicationFilter { @{Program=$script:ruleProgram} }
        Mock Get-NetFirewallServiceFilter { @{Service=$script:ruleService} }
        Mock Enable-NetFirewallRule {
            $script:ruleRows['PersistentStore']['Allow'].Enabled='True'
            if (-not $script:effectiveStale) { $script:ruleRows['ActiveStore']['Allow'].Enabled='True' }
        }
        Mock Disable-NetFirewallRule {
            $script:ruleRows['PersistentStore']['Allow'].Enabled='False'
            if (-not $script:effectiveStale) { $script:ruleRows['ActiveStore']['Allow'].Enabled='False' }
        }
        Mock New-NetFirewallRule { throw 'Firewall creation is not part of these read/admission cases.' }
    }
    It 'requires both exact persistent and effective policies before publication' {
        (Read-PilotRule 'Allow' $enrollment).Count | Should Be 2
        (Read-PilotRule 'BlockOthers' $enrollment).Count | Should Be 2
        Set-PilotPublicAccess $enrollment $true
        $script:ruleRows['ActiveStore']['Allow'].Enabled | Should Be 'True'
        Assert-MockCalled Enable-NetFirewallRule -Scope It -Exactly 1 -ParameterFilter { $Name -eq 'PCMRP-Policy-Pilot-Allow' -and $PolicyStore -eq 'PersistentStore' }
    }
    It 'uses the separate Companion firewall identity and fixed public port' {
        foreach ($store in @('PersistentStore','ActiveStore')) {
            foreach ($kind in @('Allow','BlockOthers')) { $script:ruleRows[$store][$kind].InstanceID='PCMRP-Companion-'+$kind }
        }
        $script:portFilter.LocalPort='18449'
        (Read-PilotRule 'Allow' $enrollment 'companion').Count | Should Be 2
        (Read-PilotRule 'BlockOthers' $enrollment 'companion').Count | Should Be 2
        Set-PilotPublicAccess $enrollment $true 'companion'
        Assert-MockCalled Enable-NetFirewallRule -Scope It -Exactly 1 -ParameterFilter { $Name -ceq 'PCMRP-Companion-Allow' }
        Set-PilotPublicAccess $enrollment $false 'companion'
        Assert-MockCalled Disable-NetFirewallRule -Scope It -Exactly 1 -ParameterFilter { $Name -ceq 'PCMRP-Companion-Allow' }
        $script:portFilter.LocalPort='18448'
        { Read-PilotRule 'Allow' $enrollment 'companion' } | Should Throw 'ownership'
    }
    It 'creates only withdrawn Companion ingress and complementary blocking' {
        Mock Get-NetFirewallRule { @() }
        $script:createdRules=@()
        Mock New-NetFirewallRule { $script:createdRules+=@{name=$Name;port=$LocalPort;action=$Action;enabled=$Enabled;local=$LocalAddress;remote=$RemoteAddress;owner=$Description} }
        New-PilotFirewall $enrollment 'companion'
        $script:createdRules.Count | Should Be 2
        $script:createdRules[0].name | Should Be 'PCMRP-Companion-BlockOthers'
        $script:createdRules[0].action | Should Be 'Block'
        $script:createdRules[0].enabled | Should Be 'True'
        $script:createdRules[1].name | Should Be 'PCMRP-Companion-Allow'
        $script:createdRules[1].enabled | Should Be 'False'
        foreach ($row in $script:createdRules) { $row.port | Should Be 18449;$row.local | Should Be $enrollment.address;$row.owner | Should Be $enrollment.token }
        @($script:createdRules[1].remote) | Should Be @($enrollment.client)
    }
    It 'rejects a matching name with a different owner or expanded address scope' {
        $script:ruleRows['ActiveStore']['Allow'].Description='other-owner'
        { Read-PilotRule 'Allow' $enrollment } | Should Throw 'ownership'
        $script:ruleRows['ActiveStore']['Allow'].Description=$enrollment.token
        $script:remoteAddress='10.211.89.21'
        { Read-PilotRule 'Allow' $enrollment } | Should Throw 'ownership'
    }
    It 'keeps the exact complement of multiple Companion workstations in both stores' {
        foreach ($store in @('PersistentStore','ActiveStore')) {
            foreach ($kind in @('Allow','BlockOthers')) { $script:ruleRows[$store][$kind].InstanceID='PCMRP-Companion-'+$kind }
        }
        $script:portFilter.LocalPort='18449'
        $enrollment.client=@('10.211.89.41','10.211.89.20','10.211.89.22')
        $script:remoteAddress=$enrollment.client
        (Read-PilotRule 'Allow' $enrollment 'companion').Count | Should Be 2
        (Read-PilotRule 'BlockOthers' $enrollment 'companion').Count | Should Be 2
        ((Get-PilotOtherAddresses $enrollment.client) -join ',') |
            Should Be '0.0.0.0-10.211.89.19,10.211.89.21,10.211.89.23-10.211.89.40,10.211.89.42-255.255.255.255'
        { Get-PilotFirewallClients $enrollment 'pilot' } | Should Throw 'Invalid gateway client addresses'
    }
    It 'rejects missing effective policy and disabled complementary blocking' {
        $script:ruleRows['ActiveStore'].Remove('Allow')
        { Set-PilotPublicAccess $enrollment $true } | Should Throw 'policies differ'
        Assert-MockCalled Enable-NetFirewallRule -Scope It -Exactly 0
    }
    It 'does not publish while complementary blocking is disabled' {
        $script:ruleRows['ActiveStore']['BlockOthers'].Enabled='False'
        { Set-PilotPublicAccess $enrollment $true } | Should Throw 'block rule'
        Assert-MockCalled Enable-NetFirewallRule -Scope It -Exactly 0
    }
    It 'requires effective readback rather than accepting command submission alone' {
        $script:effectiveStale=$true
        { Set-PilotPublicAccess $enrollment $true } | Should Throw 'not effective'
    }
    It 'can withdraw the exact allow rule even if the complementary rule is damaged' {
        $script:ruleRows['ActiveStore']['BlockOthers'].Description='other-owner'
        { Set-PilotPublicAccess $enrollment $false } | Should Not Throw
        Assert-MockCalled Disable-NetFirewallRule -Scope It -Exactly 1
    }
}
if ($null -eq ('PilotNamedItemsFixture' -as [type])) {
    Add-Type @'
using System.Collections;
using System.Collections.Generic;
public sealed class PilotNamedItemsFixture : IEnumerable {
    private readonly Dictionary<string, object> items = new Dictionary<string, object>();
    public object this[string name] { get { object found; return items.TryGetValue(name,out found) ? found : null; } set { items[name]=value; } }
    public int Count { get { return items.Count; } }
    public void Clear() { items.Clear(); }
    public IEnumerator GetEnumerator() { return items.Values.GetEnumerator(); }
}
'@
}

Describe 'Canonical IIS configuration source newlines' {
    It 'preserves exact <profile> configuration bytes from <ending> source' -TestCases @(
        @{profile='pilot';ending='LF'},
        @{profile='pilot';ending='CRLF'},
        @{profile='companion';ending='LF'},
        @{profile='companion';ending='CRLF'}
    ) {
        param($profile,$ending)
        $root='C:\PcmrpConfigFixture'
        $enrollment=@{address='10.211.89.98';backendCertificate=('A'*64);signingCertificate=('B'*40)}
        $expected=(Get-PilotWebConfig $root $enrollment $profile).Replace("`r`n","`n").Replace("`n","`r`n")
        $tokens=$null;$parseErrors=$null
        $sourceAst=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'HostIis.ps1'),[ref]$tokens,[ref]$parseErrors)
        $parseErrors.Count | Should Be 0
        $definition=$sourceAst.Find({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq 'Get-PilotWebConfig'},$true).Extent.Text.Replace("`r`n","`n")
        if($ending -ceq 'CRLF'){$definition=$definition.Replace("`n","`r`n")}
        $actual=& {
            param($text,$path,$record,$kind)
            . ([scriptblock]::Create($text))
            Get-PilotWebConfig $path $record $kind
        } $definition $root $enrollment $profile
        ($actual -ceq $expected) | Should Be $true
        ([regex]::Matches($actual,"(?<!`r)`n")).Count | Should Be 0
    }
}

Describe 'Dedicated pilot IIS enrollment' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path (Join-Path $root 'site') -Force | Out-Null
        $enrollment=@{address='10.211.89.98';client='10.211.89.20';backendCertificate=('A'*64);signingCertificate=('B'*40);publicCertificate=('C'*40);token=([guid]::NewGuid().ToString('N'))}
        [IO.File]::WriteAllText((Join-Path $root 'site/web.config'),(Get-PilotWebConfig $root $enrollment))
        $script:iisActions=@()
        $script:iisStopFailure=$false
        $pool=[pscustomobject]@{Name='PCMRP-Policy-Pilot';State='Stopped';AutoStart=$false;ManagedRuntimeVersion='v4.0';ManagedPipelineMode='Integrated';Enable32BitAppOnWin64=$false;QueueLength=10;Recycling=@{DisallowOverlappingRotation=$true};ProcessModel=@{IdentityType='ApplicationPoolIdentity';MaxProcesses=1;LoadUserProfile=$false;IdleTimeout=[TimeSpan]::Zero}}
        $pool | Add-Member ScriptMethod Stop { $script:iisActions+='pool-stop'; $this.State='Stopped' }
        $pool | Add-Member ScriptMethod Start { $script:iisActions+='pool-start'; $this.State='Started' }
        $application=[pscustomobject]@{ApplicationPoolName='PCMRP-Policy-Pilot';VirtualDirectories=[PilotNamedItemsFixture]::new()}
        $application.VirtualDirectories['/']=@{PhysicalPath=(Join-Path $root 'site')}
        $site=[pscustomobject]@{Name='PCMRP-Policy-Pilot';State='Stopped';ServerAutoStart=$false;Applications=[PilotNamedItemsFixture]::new();Bindings=@([pscustomobject]@{Protocol='https';BindingInformation='10.211.89.98:18448:';CertificateHash=([byte[]](1..20 | ForEach-Object {204}));CertificateStoreName='MY';SslFlags=0});Limits=@{MaxConnections=16;ConnectionTimeout=[TimeSpan]::FromSeconds(40)}}
        $site.Applications['/']=$application
        $site | Add-Member ScriptMethod Stop {
            $script:iisActions+='site-stop'
            if ($script:iisStopFailure) { throw 'synthetic site failure' }
            $this.State='Stopped'
        }
        $site | Add-Member ScriptMethod Start { $script:iisActions+='site-start'; $this.State='Started' }
        $script:anonymous=@{enabled=$false}
        $script:extended=@{tokenChecking=2;flags=0}
        $script:providers=@(@{value='Negotiate'},@{value='NTLM'})
        $script:windows=@{enabled=$true;useKernelMode=$true}
        $script:windows | Add-Member ScriptMethod GetChildElement { param($name) return $script:extended }
        $script:windows | Add-Member ScriptMethod GetCollection { param($name) return ,$script:providers }
        $script:alternatives=@{}
        foreach ($name in @('basicAuthentication','digestAuthentication','clientCertificateMappingAuthentication','iisClientCertificateMappingAuthentication')) { $script:alternatives[$name]=@{enabled=$false} }
        $script:authGroup=@{Sections=@(foreach ($name in @('anonymousAuthentication','windowsAuthentication')+@($script:alternatives.Keys)) { @{Name=$name} })}
        $script:authenticationSite='PCMRP-Policy-Pilot'
        $script:employeeLocation=$false
        $script:employeeAnonymous=@{enabled=$false}
        $script:employeeWindows=@{enabled=$true}
        $script:configuration=[pscustomobject]@{RootSectionGroup=@{SectionGroups=@{'system.webServer'=@{SectionGroups=@{security=@{SectionGroups=@{authentication=$script:authGroup}}}}}}}
        $script:configuration | Add-Member ScriptMethod GetSection {
            param($path,$location)
            if ($script:authenticationSite -ceq 'PCMRP-Companion' -and $location -ceq 'PCMRP-Companion/employee') {
                $script:employeeLocation=$true
                switch ($path) {
                    'system.webServer/security/authentication/anonymousAuthentication' { return $script:employeeAnonymous }
                    'system.webServer/security/authentication/windowsAuthentication' { return $script:employeeWindows }
                    default { throw 'Unexpected employee authentication section.' }
                }
            }
            if ($location -cne $script:authenticationSite) { throw 'Authentication must be scoped to the pilot.' }
            $name=$path.Split('/')[-1]
            if ($name -eq 'anonymousAuthentication') { return $script:anonymous }
            if ($name -eq 'windowsAuthentication') { return $script:windows }
            return $script:alternatives[$name]
        }
        $script:configuration | Add-Member ScriptMethod GetLocationPaths {
            if ($script:employeeLocation) { return @('PCMRP-Companion','PCMRP-Companion/employee') }
            return @($script:authenticationSite)
        }
        $script:manager=[pscustomobject]@{Sites=[PilotNamedItemsFixture]::new();ApplicationPools=[PilotNamedItemsFixture]::new();Disposed=$false}
        $script:manager.Sites['PCMRP-Policy-Pilot']=$site; $script:manager.ApplicationPools['PCMRP-Policy-Pilot']=$pool
        $script:manager | Add-Member ScriptMethod GetApplicationHostConfiguration { return $script:configuration }
        $script:manager | Add-Member ScriptMethod CommitChanges {}
        $script:manager | Add-Member ScriptMethod Dispose { $this.Disposed=$true }
        Mock New-PilotIisManager { $script:manager }
        Mock Set-PilotPublicAccess { $script:iisActions+=('public-'+$Enabled) }
        Mock Read-PilotRule { @{PersistentStore=@{Enabled=$(if ($Kind -eq 'Allow') {'False'} else {'True'})};ActiveStore=@{Enabled=$(if ($Kind -eq 'Allow') {'False'} else {'True'})}} }
    }
    It 'creates a parseable policy handler configuration with private pins and a read-only audience path' {
        [xml]$xml=Get-PilotWebConfig $root $enrollment
        $settings=@{}; foreach ($setting in $xml.configuration.appSettings.add) { $settings[$setting.key]=$setting.value }
        $settings.PilotPublicAuthority | Should Be '10.211.89.98:18448'
        $settings.PilotBackendOrigin | Should Be 'https://127.0.0.1:18446/'
        $settings.PilotAudiencePath | Should Be (Join-Path $root 'site\audience.txt')
        $xml.configuration.'system.webServer'.handlers.add.type | Should Be 'Pcmrp.PolicyBridge.PilotHandler, Pcmrp.BridgeProof'
        $xml.configuration.'system.web'.httpRuntime.executionTimeout | Should Be '40'
    }
    It 'renders only the explicit Companion contract, endpoints and body limit' {
        [xml]$xml=Get-PilotWebConfig $root $enrollment 'companion'
        $settings=@{}; foreach ($setting in $xml.configuration.appSettings.add) { $settings[$setting.key]=$setting.value }
        $settings.Count | Should Be 5
        $settings.CompanionPublicAuthority | Should Be '10.211.89.98:18449'
        $settings.CompanionBackendOrigin | Should Be 'https://127.0.0.1:18450/'
        $settings.CompanionAudiencePath | Should Be (Join-Path $root 'site\audience.txt')
        $settings.CompanionBackendCertificateSha256 | Should Be $enrollment.backendCertificate
        $settings.ContainsKey('PilotPublicAuthority') | Should Be $false
        $xml.configuration.'system.webServer'.handlers.add.type | Should Be 'Pcmrp.CompanionBridge.ServiceHandler, Pcmrp.BridgeProof'
        $xml.configuration.'system.web'.httpRuntime.maxRequestLength | Should Be '256'
        $xml.configuration.'system.webServer'.security.requestFiltering.requestLimits.maxAllowedContentLength | Should Be '262144'
        { Get-PilotWebConfig $root $enrollment 'unknown' } | Should Throw 'profile'
    }
    It 'admits and stops only the Companion site through the same owned lifecycle' {
        $script:manager.Sites.Clear();$script:manager.ApplicationPools.Clear()
        $site.Name='PCMRP-Companion';$pool.Name='PCMRP-Companion'
        $site.Applications['/'].ApplicationPoolName='PCMRP-Companion'
        $site.Bindings[0].BindingInformation='10.211.89.98:18449:'
        $script:manager.Sites['PCMRP-Companion']=$site;$script:manager.ApplicationPools['PCMRP-Companion']=$pool
        $script:authenticationSite='PCMRP-Companion'
        $null=New-Item -ItemType Directory -Path (Join-Path $root 'admin/gateway') -Force
        $configFile=Join-Path $root 'site/web.config'
        $legacy=Get-PilotWebConfig $root $enrollment 'companion' -LegacyCrypto
        [IO.File]::WriteAllText($configFile,$legacy)
        $script:configuration | Add-Member ScriptMethod RemoveLocationPath {
            param($location)
            if ($location -cne 'PCMRP-Companion/employee') { throw 'Unexpected rollback scope.' }
            $script:employeeLocation=$false
        }
        Set-CompanionEmployeeLocation $root $enrollment $true
        (Read-PilotText $configFile 16384) | Should Be (Get-PilotWebConfig $root $enrollment 'companion')
        $script:employeeLocation | Should Be $true
        Set-CompanionEmployeeLocation $root $enrollment $false
        $script:employeeLocation | Should Be $false
        (Read-PilotText $configFile 16384) | Should Be $legacy
        [IO.File]::WriteAllText((Join-Path $root 'site/web.config'),(Get-PilotWebConfig $root $enrollment 'companion'))
        $enrollment.capacityProfile='48-32'
        { Assert-PilotIisConfiguration $script:manager $root $enrollment 'companion' } | Should Throw 'runtime limits'
        $pool.QueueLength=32; $site.Limits.MaxConnections=48
        Assert-PilotIisConfiguration $script:manager $root $enrollment 'companion'
        $pool.QueueLength=10
        { Assert-PilotIisConfiguration $script:manager $root $enrollment 'companion' } | Should Throw 'runtime limits'
        $site.Limits.MaxConnections=16; $enrollment.Remove('capacityProfile')
        Start-PilotIis $root $enrollment 'companion'
        $script:iisActions | Should Be @('pool-start','site-start','public-True')
        Assert-MockCalled Read-PilotRule -Scope It -ParameterFilter { $Profile -ceq 'companion' }
        Assert-MockCalled Set-PilotPublicAccess -Scope It -Exactly 1 -ParameterFilter { $Profile -ceq 'companion' -and $Enabled }
        @(Disable-PilotIis $root $enrollment 'companion').Count | Should Be 0
        $site.State | Should Be 'Stopped';$pool.State | Should Be 'Stopped'
        Assert-MockCalled Set-PilotPublicAccess -Scope It -Exactly 1 -ParameterFilter { $Profile -ceq 'companion' -and -not $Enabled }
        $site.Bindings[0].BindingInformation='10.211.89.98:18448:'
        { Assert-PilotIisOwnership $script:manager $root $enrollment $false 'companion' } | Should Throw 'ownership'
    }
    It 'rejects a profile mismatch before touching the other site or firewall' {
        { Start-PilotIis $root $enrollment 'companion' } | Should Throw
        $script:iisActions.Count | Should Be 0
        { Disable-PilotIis $root $enrollment 'unknown' } | Should Throw 'profile'
        Assert-MockCalled Set-PilotPublicAccess -Scope It -Exactly 0
    }
    It 'forms two complementary IPv4 ranges excluding only the enrolled laptop' {
        @(Get-PilotOtherAddresses '10.211.89.20') | Should Be @('0.0.0.0-10.211.89.19','10.211.89.21-255.255.255.255')
        foreach ($address in @('127.0.0.1','10.211.89.020','224.0.0.1','::1')) { { Assert-PilotIpv4 $address } | Should Throw }
    }
    It 'accepts only exact TLS, process limits and required extended protection' {
        { Assert-PilotIisConfiguration $script:manager $root $enrollment } | Should Not Throw
        $script:extended.tokenChecking=1
        { Assert-PilotIisConfiguration $script:manager $root $enrollment } | Should Throw 'Windows authentication'
    }
    It 'rejects proxy or weakened extended-protection flags' {
        foreach ($flags in @(1,2,3,4,32)) {
            $script:extended.flags=$flags
            { Assert-PilotIisConfiguration $script:manager $root $enrollment } | Should Throw 'Windows authentication'
        }
    }
    It 'rejects inherited Basic authentication before starting IIS' {
        $script:alternatives.basicAuthentication.enabled=$true
        { Start-PilotIis $root $enrollment } | Should Throw 'Alternative pilot authentication'
        $script:iisActions.Count | Should Be 0
    }
    It 'admits an absent uninstalled authentication section but rejects unknown declarations' {
        $script:authGroup.Sections=@(@{Name='anonymousAuthentication'},@{Name='windowsAuthentication'})
        { Assert-PilotIisConfiguration $script:manager $root $enrollment } | Should Not Throw
        $script:authGroup.Sections+=@{Name='unexpectedAuthentication'}
        { Assert-PilotIisConfiguration $script:manager $root $enrollment } | Should Throw 'Unreviewed'
    }
    It 'creates the pool with automatic start disabled and the bounded queue' {
        $script:manager.Sites.Clear(); $script:manager.ApplicationPools.Clear()
        $script:newPool=$pool
        $script:newPool.AutoStart=$true; $script:newPool.QueueLength=4
        Add-Member -InputObject $script:manager.ApplicationPools ScriptMethod Add {
            param($name)
            $this[$name]=$script:newPool
            return $script:newPool
        }
        New-PilotIisPool
        $script:newPool.AutoStart | Should Be $false
        $script:newPool.QueueLength | Should Be 10
        $script:newPool.ProcessModel.IdentityType | Should Be 'ApplicationPoolIdentity'
    }
    It 'creates the separate stopped Companion pool without replacing the pilot' {
        $retained=$script:manager.ApplicationPools['PCMRP-Policy-Pilot']
        $script:newPool=[pscustomobject]@{AutoStart=$true;ManagedRuntimeVersion='';ManagedPipelineMode='';ProcessModel=@{};Enable32BitAppOnWin64=$true;QueueLength=4;Recycling=@{}}
        Add-Member -InputObject $script:manager.ApplicationPools ScriptMethod Add {
            param($name)
            $this[$name]=$script:newPool
            return $script:newPool
        }
        New-OwnedIisPool 'PCMRP-Companion'
        $script:manager.ApplicationPools['PCMRP-Policy-Pilot'] | Should Be $retained
        $script:manager.Sites.Count | Should Be 1
        $script:newPool.AutoStart | Should Be $false
        $script:newPool.QueueLength | Should Be 10
        { New-OwnedIisPool 'PCMRP-Companion' } | Should Throw
        { New-OwnedIisPool 'DefaultAppPool' } | Should Throw
    }
    It 'creates only the dedicated HTTPS site with a binary certificate hash before commit' {
        $script:manager.Sites.Clear()
        $script:newSite=$site
        $script:newSite.ServerAutoStart=$true; $script:newSite.Bindings[0].CertificateHash=$null
        Add-Member -InputObject $script:manager.Sites ScriptMethod Add {
            param($name,$protocol,$binding,$path)
            if ($name -cne 'PCMRP-Policy-Pilot' -or $protocol -cne 'https' -or $binding -cne '10.211.89.98:18448:') { throw 'Unexpected site creation.' }
            $this[$name]=$script:newSite
            return $script:newSite
        }
        $script:providerCollection=[Collections.ArrayList]::new()
        Add-Member -InputObject $script:providerCollection ScriptMethod CreateElement { param($kind) return @{} }
        $script:windows | Add-Member ScriptMethod GetCollection { param($name) return ,$script:providerCollection } -Force
        $script:extended.flags=1; $script:alternatives.basicAuthentication.enabled=$true
        New-PilotIisSite $root $enrollment
        $script:newSite.Limits.MaxConnections | Should Be 16
        $script:newSite.ServerAutoStart | Should Be $false
        $script:newSite.Bindings[0].CertificateHash.Length | Should Be 20
        ([BitConverter]::ToString($script:newSite.Bindings[0].CertificateHash).Replace('-','')) | Should Be $enrollment.publicCertificate
        @($script:providerCollection | ForEach-Object { $_.value }) | Should Be @('Negotiate','NTLM')
        $script:extended.flags | Should Be 0
        $script:alternatives.basicAuthentication.enabled | Should Be $false
    }
    It 'creates the Companion HTTPS binding and scopes authentication to its own site' {
        $script:manager.Sites.Clear();$script:manager.ApplicationPools.Clear()
        $script:manager.ApplicationPools['PCMRP-Companion']=$pool
        $script:newSite=$site;$script:newSite.Name='PCMRP-Companion'
        $script:authenticationSite='PCMRP-Companion'
        Add-Member -InputObject $script:manager.Sites ScriptMethod Add {
            param($name,$protocol,$binding,$path)
            if ($name -cne 'PCMRP-Companion' -or $protocol -cne 'https' -or $binding -cne '10.211.89.98:18449:') { throw 'Unexpected Companion site creation.' }
            $this[$name]=$script:newSite
            return $script:newSite
        }
        $script:providerCollection=[Collections.ArrayList]::new()
        Add-Member -InputObject $script:providerCollection ScriptMethod CreateElement { param($kind) return @{} }
        $script:windows | Add-Member ScriptMethod GetCollection { param($name) return ,$script:providerCollection } -Force
        $enrollment.capacityProfile='48-32'
        New-PilotIisSite $root $enrollment 'companion'
        $script:newSite.Limits.MaxConnections | Should Be 48
        $script:manager.ApplicationPools['PCMRP-Companion'].QueueLength | Should Be 32
        $script:anonymous.enabled | Should Be $false
        $script:windows.enabled | Should Be $true
        $script:employeeAnonymous.enabled | Should Be $true
        $script:employeeWindows.enabled | Should Be $false
        $script:newSite.ServerAutoStart | Should Be $false
        $script:newSite.Applications['/'].ApplicationPoolName | Should Be 'PCMRP-Companion'
        @($script:providerCollection | ForEach-Object { $_.value }) | Should Be @('Negotiate','NTLM')
        $script:extended.tokenChecking | Should Be 2
        ([BitConverter]::ToString($script:newSite.Bindings[0].CertificateHash).Replace('-','')) | Should Be $enrollment.publicCertificate
    }
    It 'refuses to adopt existing IIS names during installation' {
        { New-PilotIisPool } | Should Throw 'already exist'
        { New-PilotIisSite $root $enrollment } | Should Throw 'new dedicated pool'
    }
    It 'rejects changed handler bytes before activation' {
        [IO.File]::AppendAllText((Join-Path $root 'site/web.config'),' ')
        { Start-PilotIis $root $enrollment } | Should Throw 'handler configuration'
        $script:iisActions.Count | Should Be 0
    }
    It 'rejects a different certificate, physical root or shared pool' {
        $site.Bindings[0].CertificateHash=[byte[]](1..20 | ForEach-Object {221})
        { Assert-PilotIisOwnership $script:manager $root $enrollment } | Should Throw 'certificate'
        $site.Bindings[0].CertificateHash=[byte[]](1..20 | ForEach-Object {204})
        $site.Applications['/'].VirtualDirectories['/'].PhysicalPath='C:\other'
        { Assert-PilotIisOwnership $script:manager $root $enrollment } | Should Throw 'ownership'
        $site.Applications['/'].VirtualDirectories['/'].PhysicalPath=(Join-Path $root 'site')
        $script:manager.Sites['Other']=[pscustomobject]@{Name='Other';Applications=@(@{ApplicationPoolName='PCMRP-Policy-Pilot'})}
        { Assert-PilotIisOwnership $script:manager $root $enrollment } | Should Throw 'shared'
    }
    It 'withdraws public access before stopping IIS and still stops the pool after a site failure' {
        $site.State='Started'; $pool.State='Started'; $script:iisStopFailure=$true
        @(Disable-PilotIis $root $enrollment).Count | Should Be 1
        $script:iisActions | Should Be @('public-False','site-stop','pool-stop')
        $script:manager.Disposed | Should Be $true
    }
    It 'disables automatic startup without mutating IIS objects after their manager commits' {
        $script:iisCommitted=$false
        $script:siteAutoStart=$true; $script:poolAutoStart=$true
        $site | Add-Member ScriptProperty ServerAutoStart { $script:siteAutoStart } {
            param($value)
            if ($script:iisCommitted) { throw 'The configuration object is read only, because it has been committed by a call to ServerManager.CommitChanges().' }
            $script:siteAutoStart=$value
        } -Force
        $pool | Add-Member ScriptProperty AutoStart { $script:poolAutoStart } {
            param($value)
            if ($script:iisCommitted) { throw 'The configuration object is read only, because it has been committed by a call to ServerManager.CommitChanges().' }
            $script:poolAutoStart=$value
        } -Force
        $script:manager | Add-Member ScriptMethod CommitChanges { $script:iisCommitted=$true } -Force
        $site.State='Started'; $pool.State='Started'
        $observed=@(Disable-PilotIis $root $enrollment)
        $observed | Should BeNullOrEmpty
        $script:siteAutoStart | Should Be $false
        $script:poolAutoStart | Should Be $false
        $script:iisActions | Should Be @('public-False','site-stop','pool-stop')
    }
    It 'still attempts both runtime stops when saving automatic-start settings fails' {
        $script:manager | Add-Member ScriptMethod CommitChanges { throw 'synthetic configuration save failure' } -Force
        $site.State='Started'; $pool.State='Started'
        $observed=@(Disable-PilotIis $root $enrollment)
        $observed.Count | Should Be 1
        $observed[0] | Should Match 'automatic start commit:.*synthetic configuration save failure'
        $script:iisActions | Should Be @('public-False','site-stop','pool-stop')
        $script:manager.Disposed | Should Be $true
    }
    It 'still saves the pool setting and stops both resources if the site setting fails' {
        $site | Add-Member ScriptProperty ServerAutoStart { $true } { throw 'synthetic site setting failure' } -Force
        $pool.AutoStart=$true
        $script:poolCommitted=$null
        $script:manager | Add-Member ScriptMethod CommitChanges { $script:poolCommitted=$this.ApplicationPools['PCMRP-Policy-Pilot'].AutoStart } -Force
        $site.State='Started'; $pool.State='Started'
        $observed=@(Disable-PilotIis $root $enrollment)
        $observed.Count | Should Be 1
        $observed[0] | Should Match 'site automatic start:.*synthetic site setting failure'
        $script:poolCommitted | Should Be $false
        $script:iisActions | Should Be @('public-False','site-stop','pool-stop')
    }
    It 'does not touch foreign IIS resources after ownership changes' {
        $site.Applications['/'].VirtualDirectories['/'].PhysicalPath='C:\other'
        @(Disable-PilotIis $root $enrollment).Count | Should Be 1
        $script:iisActions | Should Be @('public-False')
    }
    It 'admits the public rule only after pool and site startup' {
        Start-PilotIis $root $enrollment
        $script:iisActions | Should Be @('pool-start','site-start','public-True')
    }
    It 'never starts IIS with a retained allow rule or missing blocking policy' {
        Mock Read-PilotRule { @{PersistentStore=@{Enabled='True'};ActiveStore=@{Enabled='True'}} }
        { Start-PilotIis $root $enrollment } | Should Throw 'withdrawn public access'
        $script:iisActions.Count | Should Be 0
        Mock Read-PilotRule { @{PersistentStore=@{Enabled='False'};ActiveStore=@{Enabled='False'}} }
        { Start-PilotIis $root $enrollment } | Should Throw 'effective blocking'
        $script:iisActions.Count | Should Be 0
    }
    It 'distinguishes a stopped endpoint from an enabled public rule' {
        (Read-PilotIisState $root $enrollment).publicWithdrawn | Should Be $true
        Mock Read-PilotRule { @{PersistentStore=@{Enabled='True'};ActiveStore=@{Enabled='True'}} }
        $observed=Read-PilotIisState $root $enrollment
        $observed.stopped | Should Be $true
        $observed.publicWithdrawn | Should Be $false
        $observed.publicAdmitted | Should Be $true
    }
    It 'never treats missing or inconsistent allow rules as admitted' {
        Mock Read-PilotRule { @{} } -ParameterFilter { $Kind -ceq 'Allow' }
        (Read-PilotIisState $root $enrollment).publicAdmitted | Should Be $false
        Mock Read-PilotRule { @{PersistentStore=@{Enabled='True'};ActiveStore=@{Enabled='False'}} } -ParameterFilter { $Kind -ceq 'Allow' }
        (Read-PilotIisState $root $enrollment).publicAdmitted | Should Be $false
    }
    It 'hashes unrelated IIS configuration without storing it or including exact owned nodes' {
        $path=Join-Path $root 'applicationHost.config'
        $before='<configuration><system.applicationHost><sites><site name="Default" id="1" /></sites><applicationPools><add name="Default" /></applicationPools></system.applicationHost><location path="Default"><value enabled="true" /></location></configuration>'
        [IO.File]::WriteAllText($path,$before)
        $initial=Read-PilotOtherIisLayout $path
        [IO.File]::WriteAllText($path,$before.Replace('<sites>','<sites><site name="PCMRP-Policy-Pilot" id="2" />').Replace('<applicationPools>','<applicationPools><add name="PCMRP-Policy-Pilot" />').Replace('</configuration>','<location path="PCMRP-Policy-Pilot"><value /></location></configuration>'))
        (Read-PilotOtherIisLayout $path) | Should Be $initial
        [IO.File]::WriteAllText($path,$before.Replace('enabled="true"','enabled="false"'))
        (Read-PilotOtherIisLayout $path) | Should Not Be $initial
    }
    It 'includes pilot resources in the Companion comparison and rejects arbitrary exclusions' {
        $path=Join-Path $root 'companion-layout.config'
        $before='<configuration><system.applicationHost><sites><site name="PCMRP-Policy-Pilot" id="1" /></sites><applicationPools /></system.applicationHost></configuration>'
        [IO.File]::WriteAllText($path,$before)
        $initial=Read-OtherIisLayout $path 'PCMRP-Companion'
        [IO.File]::WriteAllText($path,$before.Replace('<applicationPools />','<applicationPools><add name="PCMRP-Companion" /></applicationPools>'))
        (Read-OtherIisLayout $path 'PCMRP-Companion') | Should Be $initial
        [IO.File]::WriteAllText($path,$before.Replace('id="1"','id="2"'))
        (Read-OtherIisLayout $path 'PCMRP-Companion') | Should Not Be $initial
        { Read-OtherIisLayout $path 'Default' } | Should Throw
    }
}
