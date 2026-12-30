# Fixed IIS/public endpoint profiles. Legacy Pilot function names retain their
# default behavior; Companion callers must select the explicit companion profile.
# No operations on import.
function Get-OwnedGatewayProfile([string]$Profile) {
    $profiles=@{
        pilot=@{name='PCMRP-Policy-Pilot';port=18448;backendPort=18446;prefix='Pilot';
            handler='Pcmrp.PolicyBridge.PilotHandler';handlerName='SyntheticPolicyPilot';requestKiB=4;requestBytes=4096;
            subject='PCMRP isolated pilot ';friendly='PCMRP pilot ';days=30}
        companion=@{name='PCMRP-Companion';port=18449;backendPort=18450;prefix='Companion';
            handler='Pcmrp.CompanionBridge.ServiceHandler';handlerName='CompanionInventory';requestKiB=256;requestBytes=262144;
            subject='PCMRP Companion ';friendly='PCMRP Companion ';days=90}
    }
    if ($Profile -cnotin @('pilot','companion')) { throw 'Unknown fixed gateway profile.' }
    return $profiles[$Profile]
}

function New-PilotIisManager {
    if ($null -eq ('Microsoft.Web.Administration.ServerManager' -as [type])) {
        Add-Type -Path (Join-Path ([Environment]::GetFolderPath('Windows')) 'System32\inetsrv\Microsoft.Web.Administration.dll')
    }
    return [Microsoft.Web.Administration.ServerManager]::new()
}

function Get-OwnedIisCapacity([string]$Profile, [string]$CapacityProfile) {
    # An enrollment predating capacity profiles has exactly the original limits.
    if (!$CapacityProfile -or $CapacityProfile -ceq '16-10') {
        return @{name='16-10';maxConnections=16;queueLength=10}
    }
    if ($Profile -ceq 'companion' -and $CapacityProfile -ceq '48-32') {
        return @{name='48-32';maxConnections=48;queueLength=32}
    }
    throw 'Unknown fixed IIS capacity profile.'
}

function Get-PilotCertificateDetails($Certificate) {
    $ErrorActionPreference='Stop'
    if (-not $Certificate.HasPrivateKey -or $Certificate.Thumbprint -cnotmatch '^[A-F0-9]{40}$' -or
        $Certificate.NotBefore -gt (Get-Date) -or $Certificate.NotAfter -lt (Get-Date).AddMinutes(35)) { throw 'Pilot certificate is unavailable or expired.' }
    $key=[Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($Certificate)
    try {
        if ($key -isnot [Security.Cryptography.RSACng] -or -not $key.Key.IsMachineKey -or $key.KeySize -ne 2048 -or
            [int]$key.Key.ExportPolicy -ne 0) { throw 'Expected a nonexportable pilot machine RSA key.' }
        $name=$key.Key.UniqueName
        Assert-PilotPathPart $name
        $keyPath=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) ('Microsoft\Crypto\Keys\'+$name)
    } finally { if ($null -ne $key) { $key.Dispose() } }
    Assert-PilotSingleFile $keyPath
    $public=$Certificate.Export([Security.Cryptography.X509Certificates.X509ContentType]::Cert)
    $hash=[Security.Cryptography.SHA256]::Create()
    try { $sha=[BitConverter]::ToString($hash.ComputeHash($public)).Replace('-','') } finally { $hash.Dispose() }
    return @{thumbprint=$Certificate.Thumbprint;sha256=$sha;keyPath=$keyPath;public=$public}
}

function New-PilotHostCertificate([string]$Kind, $Enrollment) {
    return New-OwnedHostCertificate $Kind $Enrollment 'pilot'
}

function New-OwnedHostCertificate([string]$Kind, $Enrollment, [string]$Profile) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Enrollment.token 'N'
    if ($Kind -cnotin @('signing','TLS')) { throw 'Unknown pilot certificate purpose.' }
    $selected=Get-OwnedGatewayProfile $Profile
    $parameters=@{
        Type='Custom';Subject=('CN='+$selected.subject+$Kind);CertStoreLocation='Cert:\LocalMachine\My'
        Provider='Microsoft Software Key Storage Provider';KeyAlgorithm='RSA';KeyLength=2048;HashAlgorithm='SHA256'
        KeyExportPolicy='NonExportable';KeyUsage=@('DigitalSignature');NotAfter=(Get-Date).AddDays($selected.days)
        FriendlyName=($selected.friendly+$Kind+' '+$Enrollment.token);SecurityDescriptor=(New-PilotDescriptor $false)
        ErrorAction='Stop'
    }
    if ($Kind -ceq 'TLS') {
        Assert-PilotIpv4 $Enrollment.address
        $parameters.KeyUsage=@('DigitalSignature','KeyEncipherment')
        $parameters.TextExtension=@('2.5.29.37={text}1.3.6.1.5.5.7.3.1',('2.5.29.17={text}IPAddress='+$Enrollment.address))
    }
    $certificate=New-SelfSignedCertificate @parameters
    try {
        $details=Get-PilotCertificateDetails $certificate
        Assert-PilotDescriptor (Get-Acl -LiteralPath $details.keyPath) $false
        return $details
    } finally { $certificate.Dispose() }
}

function Read-PilotHostCertificate([string]$Kind, $Enrollment, [string]$Profile = 'pilot') {
    $gateway=Get-OwnedGatewayProfile $Profile
    $ErrorActionPreference='Stop'
    if ($Kind -cnotin @('signing','TLS')) { throw 'Unknown pilot certificate purpose.' }
    $thumbprint=if ($Kind -ceq 'signing') { $Enrollment.signingCertificate } else { $Enrollment.publicCertificate }
    if ($thumbprint -cnotmatch '^[A-F0-9]{40}$') { throw 'Invalid pilot certificate identity.' }
    $certificate=Get-Item -LiteralPath ('Cert:\LocalMachine\My\'+$thumbprint) -ErrorAction Stop
    try {
        if ($certificate.FriendlyName -cne ($gateway.friendly+$Kind+' '+$Enrollment.token)) { throw 'Pilot certificate ownership differs.' }
        $details=Get-PilotCertificateDetails $certificate
        $path=if ($Kind -ceq 'signing') { $Enrollment.signingKeyPath } else { $Enrollment.publicKeyPath }
        if ($details.keyPath -cne $path -or ($Kind -ceq 'TLS' -and $details.sha256 -cne $Enrollment.publicSha256)) {
            throw 'Pilot certificate key or public bytes differ from enrollment.'
        }
        return $details
    } finally { $certificate.Dispose() }
}

function Grant-PilotSigningKey($Enrollment, [string]$Profile = 'pilot') {
    $gateway=Get-OwnedGatewayProfile $Profile
    $ErrorActionPreference='Stop'
    if ($Enrollment.poolSid -cnotmatch '^S-1-5-82-(?:[0-9]+-){4}[0-9]+$' -or
        [Security.Principal.SecurityIdentifier]::new($Enrollment.poolSid).Value -cne $Enrollment.poolSid) { throw 'Invalid dedicated pilot pool identity.' }
    $details=Read-PilotHostCertificate 'signing' $Enrollment $Profile
    Assert-PilotDescriptor (Get-Acl -LiteralPath $details.keyPath) $false
    $grants=@{$Enrollment.poolSid='Read'}
    Set-Acl -LiteralPath $details.keyPath -AclObject (New-PilotDescriptor $false $grants)
    Assert-PilotDescriptor (Get-Acl -LiteralPath $details.keyPath) $false $grants
}

function Get-PilotFirewallClients($Enrollment, [string]$Profile) {
    $clients=@($Enrollment.client)
    if ($clients.Count -eq 0 -or ($Profile -cne 'companion' -and $clients.Count -ne 1) -or
        @($clients | Sort-Object -Unique).Count -ne $clients.Count) { throw 'Invalid gateway client addresses.' }
    foreach ($client in $clients) {
        Assert-PilotIpv4 $client
        if ($client -ceq $Enrollment.address) { throw 'Gateway client must be a separate workstation.' }
    }
    if ($null -ne $Enrollment.staffNetworks -and @($Enrollment.staffNetworks).Count -gt 0) {
        if ($Profile -cne 'companion') { throw 'Staff networks apply only to the Companion gateway.' }
        $server=ConvertTo-PilotIpv4Number $Enrollment.address
        $ranges=@(foreach ($network in $Enrollment.staffNetworks) {
            $span=Read-CompanionStaffNetwork $network
            if ($server -lt $span.First -or $server -gt $span.Last) {
                Format-PilotAddressRange $span.First $span.Last
            } else {
                if ($span.First -lt $server) { Format-PilotAddressRange $span.First ($server-1) }
                if ($server -lt $span.Last) { Format-PilotAddressRange ($server+1) $span.Last }
            }
        })
        return @(Merge-PilotAddressRanges (@($clients)+$ranges) | ForEach-Object { Format-PilotAddressRange $_.First $_.Last })
    }
    return $clients
}

function Format-PilotIpv4Number([uint32]$Number) {
    $bytes=[BitConverter]::GetBytes($Number)
    [array]::Reverse($bytes)
    return ([ipaddress]::new($bytes)).IPAddressToString
}

function ConvertTo-PilotIpv4Number([string]$Address) {
    $parsed=$null
    if (![ipaddress]::TryParse($Address,[ref]$parsed) -or $parsed.AddressFamily -ne 'InterNetwork' -or $parsed.IPAddressToString -cne $Address) {
        throw 'Expected a canonical IPv4 address.'
    }
    $bytes=$parsed.GetAddressBytes()
    [array]::Reverse($bytes)
    [long][BitConverter]::ToUInt32($bytes,0)
}

function Read-CompanionStaffNetwork([string]$Network) {
    if ($Network -cnotmatch '^([^/]+)/([1-9]|[12][0-9]|3[0-2])$') { throw 'Provide a canonical private staff IPv4 CIDR.' }
    $address=$Matches[1]
    $prefix=[int]$Matches[2]
    $first=ConvertTo-PilotIpv4Number $address
    $size=[long]1 -shl (32-$prefix)
    $last=$first+$size-1
    if ($first % $size -ne 0 -or !(($first -ge 167772160 -and $last -le 184549375) -or
        ($first -ge 2886729728 -and $last -le 2887778303) -or ($first -ge 3232235520 -and $last -le 3232301055))) {
        throw 'Staff CIDR must be an aligned private IPv4 network.'
    }
    [pscustomobject]@{First=$first;Last=$last}
}

function Format-PilotAddressRange([long]$First,[long]$Last) {
    $start=Format-PilotIpv4Number $First
    if ($First -eq $Last) { return $start }
    return $start+'-'+(Format-PilotIpv4Number $Last)
}

function Merge-PilotAddressRanges([string[]]$Addresses) {
    $spans=foreach ($address in $Addresses) {
        # NetSecurity may report a contiguous range as a subnet mask.
        if ($address.Contains('/')) {
            $ends=$address.Split('/')
            if ($ends.Count -ne 2) { throw 'Invalid gateway subnet.' }
            $first=ConvertTo-PilotIpv4Number $ends[0]
            if ($ends[1] -cmatch '^(0|[1-9]|[12][0-9]|3[0-2])$') {
                $size=[long]1 -shl (32-[int]$ends[1])
            } else {
                $size=4294967296L-(ConvertTo-PilotIpv4Number $ends[1])
                if (($size -band ($size-1)) -ne 0) { throw 'Invalid gateway subnet mask.' }
            }
            if ($first % $size -ne 0) { throw 'Invalid gateway subnet boundary.' }
            $last=$first+$size-1
        } else {
            $ends=$address.Split('-')
            if ($ends.Count -gt 2) { throw 'Invalid gateway address range.' }
            $first=ConvertTo-PilotIpv4Number $ends[0]
            $last=ConvertTo-PilotIpv4Number $ends[-1]
        }
        if ($last -lt $first) { throw 'Invalid gateway address range.' }
        [pscustomobject]@{First=$first;Last=$last}
    }
    $previous=$null
    foreach ($span in ($spans | Sort-Object First,Last)) {
        if ($null -ne $previous -and $span.First -le $previous.Last+1) {
            $previous.Last=[math]::Max($span.Last,$previous.Last)
        } else {
            if ($null -ne $previous) { $previous }
            $previous=$span
        }
    }
    if ($null -ne $previous) { $previous }
}

function Get-PilotOtherAddresses([string[]]$Addresses) {
    $start=[long]0
    foreach ($span in (Merge-PilotAddressRanges $Addresses)) {
        if ($span.First -gt $start) { Format-PilotAddressRange $start ($span.First-1) }
        $start=$span.Last+1
    }
    if ($start -le [uint32]::MaxValue) { Format-PilotAddressRange $start ([uint32]::MaxValue) }
}

function Get-PilotWebConfig([string]$Root, $Enrollment, [string]$Profile = 'pilot', [switch]$LegacyCrypto) {
    $gateway=Get-OwnedGatewayProfile $Profile
    Assert-PilotLocalPath $Root
    Assert-PilotIpv4 $Enrollment.address
    if ($Enrollment.backendCertificate -cnotmatch '^[A-F0-9]{64}$' -or $Enrollment.signingCertificate -cnotmatch '^[A-F0-9]{40}$') {
        throw 'Invalid pilot bridge certificate enrollment.'
    }
    $audience=[Security.SecurityElement]::Escape((Join-Path $Root 'site\audience.txt'))
    $configuration=@"
<?xml version="1.0" encoding="utf-8"?>
<configuration>
  <appSettings>
    <add key="$($gateway.prefix)PublicAuthority" value="$($Enrollment.address):$($gateway.port)" />
    <add key="$($gateway.prefix)BackendOrigin" value="https://127.0.0.1:$($gateway.backendPort)/" />
    <add key="$($gateway.prefix)BackendCertificateSha256" value="$($Enrollment.backendCertificate)" />
    <add key="$($gateway.prefix)SigningCertificate" value="$($Enrollment.signingCertificate)" />
    <add key="$($gateway.prefix)AudiencePath" value="$audience" />
  </appSettings>
  <runtime><assemblyBinding xmlns="urn:schemas-microsoft-com:asm.v1">
    <dependentAssembly><assemblyIdentity name="System.Buffers" publicKeyToken="cc7b13ffcd2ddd51" culture="neutral" /><bindingRedirect oldVersion="0.0.0.0-4.0.5.0" newVersion="4.0.5.0" /></dependentAssembly>
    <dependentAssembly><assemblyIdentity name="System.Memory" publicKeyToken="cc7b13ffcd2ddd51" culture="neutral" /><bindingRedirect oldVersion="0.0.0.0-4.0.5.0" newVersion="4.0.5.0" /></dependentAssembly>
    <dependentAssembly><assemblyIdentity name="System.Numerics.Vectors" publicKeyToken="b03f5f7f11d50a3a" culture="neutral" /><bindingRedirect oldVersion="0.0.0.0-4.1.6.0" newVersion="4.1.6.0" /></dependentAssembly>
    <dependentAssembly><assemblyIdentity name="System.Runtime.CompilerServices.Unsafe" publicKeyToken="b03f5f7f11d50a3a" culture="neutral" /><bindingRedirect oldVersion="0.0.0.0-6.0.3.0" newVersion="6.0.3.0" /></dependentAssembly>
  </assemblyBinding></runtime>
  <system.web>
    <authentication mode="Windows" /><identity impersonate="false" />
    <compilation debug="false" targetFramework="4.8.1" /><customErrors mode="On" />
    <httpRuntime targetFramework="4.8.1" executionTimeout="40" maxRequestLength="$($gateway.requestKiB)" enableVersionHeader="false" />
  </system.web>
  <system.webServer>
    <handlers><clear /><add name="$($gateway.handlerName)" path="*" verb="*" type="$($gateway.handler), Pcmrp.BridgeProof" resourceType="Unspecified" preCondition="integratedMode" /></handlers>
    <security><requestFiltering><requestLimits maxAllowedContentLength="$($gateway.requestBytes)" maxUrl="256" maxQueryString="0" /></requestFiltering></security>
    <httpErrors errorMode="Custom" existingResponse="PassThrough" />
    <urlCompression doStaticCompression="false" doDynamicCompression="false" />
  </system.webServer>
</configuration>
"@
    # Preserve the enrolled Windows bytes even when controls come from LF Git
    if ($Profile -ceq 'companion' -and -not $LegacyCrypto) {
        $redirects=@(
            '<dependentAssembly><assemblyIdentity name="Microsoft.Bcl.Cryptography" publicKeyToken="cc7b13ffcd2ddd51" culture="neutral" /><bindingRedirect oldVersion="0.0.0.0-10.0.0.16" newVersion="10.0.0.16" /></dependentAssembly>',
            '<dependentAssembly><assemblyIdentity name="System.Formats.Asn1" publicKeyToken="cc7b13ffcd2ddd51" culture="neutral" /><bindingRedirect oldVersion="0.0.0.0-10.0.0.16" newVersion="10.0.0.16" /></dependentAssembly>'
        )
        $configuration=$configuration.Replace('</assemblyBinding>',(($redirects -join '')+'</assemblyBinding>'))
    }
    # objects rather than a CRLF checkout. Admission still compares exact text.
    return $configuration.Replace("`r`n","`n").Replace("`n","`r`n")
}

function Assert-PilotIisOwnership($Manager, [string]$Root, $Enrollment, [bool]$AllowMissing = $false, [string]$Profile = 'pilot') {
    $gateway=Get-OwnedGatewayProfile $Profile
    $name=$gateway.name
    $site=$Manager.Sites[$name]; $pool=$Manager.ApplicationPools[$name]
    if (-not $AllowMissing -and ($null -eq $site -or $null -eq $pool)) { throw 'Owned pilot IIS resources are missing.' }
    if ($null -ne $site) {
        if ($null -eq $pool -or $site.Applications.Count -ne 1 -or $null -eq $site.Applications['/'] -or
            $site.Applications['/'].ApplicationPoolName -cne $name -or $site.Applications['/'].VirtualDirectories.Count -ne 1 -or
            $null -eq $site.Applications['/'].VirtualDirectories['/'] -or
            $site.Applications['/'].VirtualDirectories['/'].PhysicalPath -cne (Join-Path $Root 'site') -or
            $site.Bindings.Count -ne 1 -or $site.Bindings[0].Protocol -cne 'https' -or
            $site.Bindings[0].BindingInformation -cne ($Enrollment.address+':'+$gateway.port+':')) { throw 'Pilot IIS ownership differs from enrollment.' }
        $hash=$site.Bindings[0].CertificateHash
        if ($null -ne $hash -and $hash.Length -gt 0 -and [BitConverter]::ToString($hash).Replace('-','') -cne $Enrollment.publicCertificate) {
            throw 'Pilot IIS certificate belongs to a different enrollment.'
        }
    }
    if ($null -ne $pool -and ($pool.ProcessModel.IdentityType -ne 'ApplicationPoolIdentity' -or
        $pool.ManagedRuntimeVersion -cne 'v4.0' -or $pool.ManagedPipelineMode -ne 'Integrated')) { throw 'Pilot pool identity differs from enrollment.' }
    foreach ($other in $Manager.Sites) {
        foreach ($application in $other.Applications) {
            if ($other.Name -cne $name -and $application.ApplicationPoolName -ieq $name) { throw 'Pilot pool is shared with another site.' }
        }
    }
}

function Get-PilotAlternativeAuthentication($Configuration, [string]$Profile = 'pilot') {
    $gateway=Get-OwnedGatewayProfile $Profile
    $group=$Configuration.RootSectionGroup
    foreach ($name in @('system.webServer','security','authentication')) {
        $group=$group.SectionGroups[$name]
        if ($null -eq $group) { throw 'IIS authentication section declarations are unavailable.' }
    }
    # Features which are not installed may have no registered section. Inspect
    # declarations rather than swallowing an arbitrary GetSection failure.
    foreach ($section in $group.Sections) {
        if ($section.Name -cin @('anonymousAuthentication','windowsAuthentication')) { continue }
        if ($section.Name -cnotin @('basicAuthentication','digestAuthentication','clientCertificateMappingAuthentication','iisClientCertificateMappingAuthentication')) {
            throw 'Unreviewed IIS authentication section is registered.'
        }
        $Configuration.GetSection(('system.webServer/security/authentication/'+$section.Name),$gateway.name)
    }
}

function Assert-PilotIisConfiguration($Manager, [string]$Root, $Enrollment, [string]$Profile = 'pilot') {
    $gateway=Get-OwnedGatewayProfile $Profile
    $capacity=Get-OwnedIisCapacity $Profile $Enrollment.capacityProfile
    Assert-PilotIisOwnership $Manager $Root $Enrollment $false $Profile
    $name=$gateway.name
    $site=$Manager.Sites[$name]; $pool=$Manager.ApplicationPools[$name]; $binding=$site.Bindings[0]
    if ($null -eq $binding.CertificateHash -or $binding.CertificateHash.Length -ne 20 -or
        [BitConverter]::ToString($binding.CertificateHash).Replace('-','') -cne $Enrollment.publicCertificate -or
        $binding.CertificateStoreName -ine 'MY' -or [int]$binding.SslFlags -ne 0) { throw 'Pilot public TLS binding differs from enrollment.' }
    if ($site.ServerAutoStart -or $pool.AutoStart -or $pool.Enable32BitAppOnWin64 -or
        $pool.ProcessModel.MaxProcesses -ne 1 -or $pool.ProcessModel.LoadUserProfile -or
        $pool.ProcessModel.IdleTimeout -ne [TimeSpan]::Zero -or $pool.QueueLength -ne $capacity.queueLength -or
        -not $pool.Recycling.DisallowOverlappingRotation -or $site.Limits.MaxConnections -ne $capacity.maxConnections -or
        $site.Limits.ConnectionTimeout -ne [TimeSpan]::FromSeconds(40)) { throw 'Pilot IIS runtime limits differ from enrollment.' }
    $configuration=$Manager.GetApplicationHostConfiguration()
    $anonymous=$configuration.GetSection('system.webServer/security/authentication/anonymousAuthentication',$name)
    $windows=$configuration.GetSection('system.webServer/security/authentication/windowsAuthentication',$name)
    if ($anonymous['enabled'] -or -not $windows['enabled'] -or -not $windows['useKernelMode'] -or
        [int]$windows.GetChildElement('extendedProtection')['tokenChecking'] -ne 2 -or
        [int]$windows.GetChildElement('extendedProtection')['flags'] -ne 0 -or
        (@($windows.GetCollection('providers') | ForEach-Object { [string]$_['value'] }) -join ',') -cne 'Negotiate,NTLM') {
        throw 'Pilot Windows authentication differs from enrollment.'
    }
    foreach ($alternative in @(Get-PilotAlternativeAuthentication $configuration $Profile)) {
        if ($alternative['enabled']) { throw 'Alternative pilot authentication must be disabled.' }
    }
    if ($Profile -ceq 'companion' -and $configuration.GetLocationPaths() -ccontains ($name+'/employee')) {
        Assert-CompanionEmployeeLocation $configuration
    }
    $installed=Read-PilotText (Join-Path $Root 'site/web.config') 16384
    if ($installed -cne (Get-PilotWebConfig $Root $Enrollment $Profile) -and
        ($Profile -cne 'companion' -or $configuration.GetLocationPaths() -ccontains ($name+'/employee') -or
         $installed -cne (Get-PilotWebConfig $Root $Enrollment $Profile -LegacyCrypto))) {
        throw 'Pilot handler configuration differs from enrollment.'
    }
}

function Assert-CompanionEmployeeLocation($Configuration) {
    $location='PCMRP-Companion/employee'
    $prefix='system.webServer/security/authentication/'
    if (-not $Configuration.GetSection(($prefix+'anonymousAuthentication'),$location)['enabled'] -or
        $Configuration.GetSection(($prefix+'windowsAuthentication'),$location)['enabled']) {
        throw 'The employee path must use the Companion handler for authentication.'
    }
    if ($Configuration.GetSection(($prefix+'anonymousAuthentication'),'PCMRP-Companion')['enabled'] -or
        -not $Configuration.GetSection(($prefix+'windowsAuthentication'),'PCMRP-Companion')['enabled']) {
        throw 'The main Companion gateway must retain Windows authentication.'
    }
}

function Enable-CompanionEmployeeLocation($Configuration) {
    $location='PCMRP-Companion/employee'
    $prefix='system.webServer/security/authentication/'
    $Configuration.GetSection(($prefix+'anonymousAuthentication'),$location)['enabled']=$true
    $Configuration.GetSection(($prefix+'windowsAuthentication'),$location)['enabled']=$false
    Assert-CompanionEmployeeLocation $Configuration
}

function Set-CompanionEmployeeLocation([string]$Root, $Gateway, [bool]$Enabled) {
    $manager=New-PilotIisManager
    try {
        Assert-PilotIisOwnership $manager $Root $Gateway $false 'companion'
        $name='PCMRP-Companion'
        if ($manager.Sites[$name].State -ne 'Stopped' -or $manager.ApplicationPools[$name].State -ne 'Stopped') {
            throw 'Withdraw and stop the owned gateway before changing its employee endpoint.'
        }
        $config=$manager.GetApplicationHostConfiguration()
        $file=Join-Path $Root 'site/web.config'
        $legacy=Get-PilotWebConfig $Root $Gateway 'companion' -LegacyCrypto
        $modern=Get-PilotWebConfig $Root $Gateway 'companion'
        $installed=Read-PilotText $file 16384
        if ($installed -cne $legacy -and $installed -cne $modern) { throw 'Unexpected gateway handler config.' }
        $existing=$config.GetLocationPaths() -ccontains ($name+'/employee')
        if ($existing) {
            Assert-CompanionEmployeeLocation $config
            if (-not $Enabled) {
                $config.RemoveLocationPath($name+'/employee')
                $manager.CommitChanges()
            }
        }
        $wanted=if ($Enabled) { $modern } else { $legacy }
        if ($installed -cne $wanted) {
            $temp=Join-Path (Join-Path $Root 'admin/gateway') ([guid]::NewGuid().ToString('N')+'.pending')
            try {
                [IO.File]::WriteAllText($temp,$wanted,[Text.UTF8Encoding]::new($false))
                [IO.File]::Replace($temp,$file,($temp+'.previous'))
                Remove-Item -LiteralPath ($temp+'.previous')
            } finally { if (Test-Path -LiteralPath $temp) { Remove-Item -LiteralPath $temp } }
        }
        if ($Enabled -and -not $existing) {
            Enable-CompanionEmployeeLocation $config
            $manager.CommitChanges()
        }
    } finally { $manager.Dispose() }
}

function New-PilotIisPool {
    New-OwnedIisPool 'PCMRP-Policy-Pilot'
}

function New-OwnedIisPool([string]$Name) {
    $ErrorActionPreference='Stop'
    if ($Name -cnotin @('PCMRP-Policy-Pilot','PCMRP-Companion')) { throw 'Unknown fixed IIS pool.' }
    $manager=New-PilotIisManager
    try {
        if ($null -ne $manager.ApplicationPools[$name] -or $null -ne $manager.Sites[$name]) { throw 'Prospective pilot IIS names already exist.' }
        $pool=$manager.ApplicationPools.Add($name)
        $pool.AutoStart=$false; $pool.ManagedRuntimeVersion='v4.0'; $pool.ManagedPipelineMode='Integrated'
        $pool.ProcessModel.IdentityType='ApplicationPoolIdentity'; $pool.ProcessModel.MaxProcesses=1
        $pool.ProcessModel.LoadUserProfile=$false; $pool.ProcessModel.IdleTimeout=[TimeSpan]::Zero
        $pool.Enable32BitAppOnWin64=$false; $pool.QueueLength=10; $pool.Recycling.DisallowOverlappingRotation=$true
        $manager.CommitChanges()
    } finally { $manager.Dispose() }
}

function Assert-PilotInitialIis([string]$Root, $Enrollment) {
    $ErrorActionPreference='Stop'
    if ((Read-PilotOtherIisLayout (Get-PilotIisConfigPath)) -cne $Enrollment.existingLayoutSha256) { throw 'Existing IIS configuration changed.' }
    foreach ($store in @('PersistentStore','ActiveStore')) {
        if (@(Get-NetFirewallRule -PolicyStore $store -ErrorAction Stop | Where-Object Name -in @('PCMRP-Policy-Pilot-Allow','PCMRP-Policy-Pilot-BlockOthers')).Count) { throw 'Initial pilot firewall rules already exist.' }
    }
    Assert-PilotFreePorts
    $manager=New-PilotIisManager
    try {
        Assert-PilotIisOwnership $manager $Root $Enrollment $true
        $pool=$manager.ApplicationPools['PCMRP-Policy-Pilot']
        if ($null -ne $manager.Sites['PCMRP-Policy-Pilot'] -or $null -eq $pool -or $pool.State -ne 'Stopped' -or
            $pool.AutoStart -or $pool.ProcessModel.MaxProcesses -ne 1 -or $pool.ProcessModel.LoadUserProfile -or
            $pool.ProcessModel.IdleTimeout -ne [TimeSpan]::Zero -or $pool.Enable32BitAppOnWin64 -or
            $pool.QueueLength -ne 10 -or -not $pool.Recycling.DisallowOverlappingRotation) { throw 'Initial pilot pool/site differs.' }
        foreach ($site in $manager.Sites) {
            if (@($site.Bindings | Where-Object { $null -ne $_.EndPoint -and $_.EndPoint.Port -eq 18448 }).Count) { throw 'Pilot public port is already reserved in IIS.' }
        }
    } finally { $manager.Dispose() }
}

function New-PilotIisSite([string]$Root, $Enrollment, [string]$Profile = 'pilot') {
    $gateway=Get-OwnedGatewayProfile $Profile
    $capacity=Get-OwnedIisCapacity $Profile $Enrollment.capacityProfile
    $ErrorActionPreference='Stop'
    Assert-PilotIpv4 $Enrollment.address
    if ($Enrollment.publicCertificate -cnotmatch '^[A-F0-9]{40}$') { throw 'Invalid public certificate enrollment.' }
    $manager=New-PilotIisManager
    try {
        $name=$gateway.name
        if ($null -ne $manager.Sites[$name] -or $null -eq $manager.ApplicationPools[$name]) { throw 'Pilot site creation requires its new dedicated pool.' }
        Assert-PilotIisOwnership $manager $Root $Enrollment $true $Profile
        foreach ($other in $manager.Sites) {
            if (@($other.Bindings | Where-Object { $null -ne $_.EndPoint -and $_.EndPoint.Port -eq $gateway.port }).Count) { throw 'Pilot public port is already reserved in IIS.' }
        }
        $site=$manager.Sites.Add($name,'https',($Enrollment.address+':'+$gateway.port+':'),(Join-Path $Root 'site'))
        $site.ServerAutoStart=$false; $site.Applications['/'].ApplicationPoolName=$name
        $site.Limits.MaxConnections=$capacity.maxConnections; $site.Limits.ConnectionTimeout=[TimeSpan]::FromSeconds(40)
        if ($Profile -ceq 'companion') { $manager.ApplicationPools[$name].QueueLength=$capacity.queueLength }
        $hash=[byte[]]::new(20)
        for ($index=0; $index -lt 20; $index++) { $hash[$index]=[Convert]::ToByte($Enrollment.publicCertificate.Substring($index*2,2),16) }
        $site.Bindings[0].CertificateHash=$hash
        $site.Bindings[0].CertificateStoreName='MY'
        $site.Bindings[0].SslFlags=0
        $configuration=$manager.GetApplicationHostConfiguration()
        $configuration.GetSection('system.webServer/security/authentication/anonymousAuthentication',$name)['enabled']=$false
        $windows=$configuration.GetSection('system.webServer/security/authentication/windowsAuthentication',$name)
        $windows['enabled']=$true; $windows['useKernelMode']=$true
        if ($Profile -ceq 'companion') { Enable-CompanionEmployeeLocation $configuration }
        $windows.GetChildElement('extendedProtection')['tokenChecking']=2
        $windows.GetChildElement('extendedProtection')['flags']=0
        foreach ($alternative in @(Get-PilotAlternativeAuthentication $configuration $Profile)) { $alternative['enabled']=$false }
        $providers=$windows.GetCollection('providers'); $providers.Clear()
        foreach ($provider in @('Negotiate','NTLM')) { $entry=$providers.CreateElement('add'); $entry['value']=$provider; $null=$providers.Add($entry) }
        # The checked outer installer establishes a free HTTP.sys registration
        # and publishes this certificate before calling site creation.
        $manager.CommitChanges()
    } finally { $manager.Dispose() }
}

function Read-PilotRule([string]$Kind, $Enrollment, [string]$Profile = 'pilot') {
    $gateway=Get-OwnedGatewayProfile $Profile
    $ErrorActionPreference='Stop'
    if ($Kind -cnotin @('Allow','BlockOthers')) { throw 'Unknown pilot firewall rule.' }
    $name=$gateway.name+'-'+$Kind
    $action=if ($Kind -eq 'Allow') { 'Allow' } else { 'Block' }
    $clients=@(Get-PilotFirewallClients $Enrollment $Profile)
    $remote=if ($Kind -eq 'Allow') { $clients } else { @(Get-PilotOtherAddresses $clients) }
    $found=@{}
    foreach ($store in @('PersistentStore','ActiveStore')) {
        $rules=@(Get-NetFirewallRule -PolicyStore $store -ErrorAction Stop | Where-Object Name -eq $name)
        if ($rules.Count -eq 0) { continue }
        if ($rules.Count -ne 1) { throw 'Ambiguous pilot firewall name.' }
        $rule=$rules[0]
        $ports=Get-NetFirewallPortFilter -AssociatedNetFirewallRule $rule -ErrorAction Stop
        $addresses=Get-NetFirewallAddressFilter -AssociatedNetFirewallRule $rule -ErrorAction Stop
        $program=Get-NetFirewallApplicationFilter -AssociatedNetFirewallRule $rule -ErrorAction Stop
        $service=Get-NetFirewallServiceFilter -AssociatedNetFirewallRule $rule -ErrorAction Stop
        if ($rule.Description -cne $Enrollment.token -or $rule.Direction -ne 'Inbound' -or $rule.Action -ne $action -or $rule.Profile -ne 'Any' -or
            $program.Program -ne 'Any' -or $service.Service -ne 'Any' -or $ports.Protocol -ne 'TCP' -or [string]$ports.LocalPort -cne [string]$gateway.port -or
            [string]$ports.RemotePort -cne 'Any' -or [string]$addresses.LocalAddress -cne $Enrollment.address -or
            (@(Merge-PilotAddressRanges $addresses.RemoteAddress | ForEach-Object { Format-PilotAddressRange $_.First $_.Last }) -join ',') -cne
            (@(Merge-PilotAddressRanges $remote | ForEach-Object { Format-PilotAddressRange $_.First $_.Last }) -join ',')) { throw 'Pilot firewall ownership differs from enrollment.' }
        $found[$store]=$rule
    }
    if ($found.Count -eq 1) { throw 'Pilot firewall persistent and effective policies differ.' }
    return $found
}

function New-PilotFirewall($Enrollment, [string]$Profile = 'pilot') {
    $gateway=Get-OwnedGatewayProfile $Profile
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Enrollment.token 'N'
    Assert-PilotIpv4 $Enrollment.address
    $clients=@(Get-PilotFirewallClients $Enrollment $Profile)
    foreach ($kind in @('Allow','BlockOthers')) { if ((Read-PilotRule $kind $Enrollment $Profile).Count) { throw 'Pilot firewall name already exists.' } }
    $block=$gateway.name+'-BlockOthers'; $allow=$gateway.name+'-Allow'
    New-NetFirewallRule -Name $block -DisplayName $block -Description $Enrollment.token -Direction Inbound -Action Block -Profile Any -Protocol TCP -LocalAddress $Enrollment.address -LocalPort $gateway.port -RemoteAddress @(Get-PilotOtherAddresses $clients) -Enabled True -ErrorAction Stop | Out-Null
    New-NetFirewallRule -Name $allow -DisplayName $allow -Description $Enrollment.token -Direction Inbound -Action Allow -Profile Any -Protocol TCP -LocalAddress $Enrollment.address -LocalPort $gateway.port -RemoteAddress $clients -Enabled False -ErrorAction Stop | Out-Null
}

function Set-PilotPublicAccess($Enrollment, [bool]$Enabled, [string]$Profile = 'pilot') {
    $gateway=Get-OwnedGatewayProfile $Profile
    $ErrorActionPreference='Stop'
    $rules=Read-PilotRule 'Allow' $Enrollment $Profile
    if ($rules.Count -ne 2) { throw 'Enrolled pilot allow rule is missing.' }
    if ($Enabled) {
        $block=Read-PilotRule 'BlockOthers' $Enrollment $Profile
        if ($block.Count -ne 2 -or @($block.Values | Where-Object Enabled -ne 'True').Count) { throw 'Enrolled pilot block rule must be effective before admission.' }
        Enable-NetFirewallRule -Name ($gateway.name+'-Allow') -PolicyStore PersistentStore -ErrorAction Stop | Out-Null
    } else { Disable-NetFirewallRule -Name ($gateway.name+'-Allow') -PolicyStore PersistentStore -ErrorAction Stop | Out-Null }
    $observed=Read-PilotRule 'Allow' $Enrollment $Profile
    $expected=if ($Enabled) { 'True' } else { 'False' }
    if ($observed.Count -ne 2 -or @($observed.Values | Where-Object Enabled -ne $expected).Count) { throw 'Pilot public access change is not effective.' }
}

function Disable-PilotIis([string]$Root, $Enrollment, [string]$Profile = 'pilot') {
    $gateway=Get-OwnedGatewayProfile $Profile
    $ErrorActionPreference='Stop'
    $failures=[Collections.Generic.List[string]]::new()
    try { Set-PilotPublicAccess $Enrollment $false $Profile } catch { $failures.Add('public allow: '+$_.Exception.Message) }
    $manager=$null
    try {
        $manager=New-PilotIisManager
        Assert-PilotIisOwnership $manager $Root $Enrollment $true $Profile
        $name=$gateway.name
        $site=$manager.Sites[$name]; $pool=$manager.ApplicationPools[$name]
        if ($null -ne $site) {
            try { $site.ServerAutoStart=$false } catch { $failures.Add('site automatic start: '+$_.Exception.Message) }
        }
        if ($null -ne $pool) {
            try { $pool.AutoStart=$false } catch { $failures.Add('pool automatic start: '+$_.Exception.Message) }
        }
        # Commit freezes the fetched configuration objects. Stage both settings
        # before that boundary, and attempt both runtime stops even if it fails.
        if ($null -ne $site -or $null -ne $pool) {
            try { $manager.CommitChanges() } catch { $failures.Add('automatic start commit: '+$_.Exception.Message) }
        }
        if ($null -ne $site) {
            try { if ($site.State -ne 'Stopped') { $site.Stop() | Out-Null } } catch { $failures.Add('site stop: '+$_.Exception.Message) }
        }
        if ($null -ne $pool) {
            try { if ($pool.State -ne 'Stopped') { $pool.Stop() | Out-Null } } catch { $failures.Add('pool stop: '+$_.Exception.Message) }
        }
    } catch { $failures.Add('IIS ownership: '+$_.Exception.Message) }
    finally { if ($null -ne $manager) { $manager.Dispose() } }
    # Readback/settling belongs to the outer status operation; submitting Stop
    # is not sufficient evidence that IIS has completed its transition.
    return $failures.ToArray()
}

function Read-PilotIisState([string]$Root, $Enrollment, [string]$Profile = 'pilot') {
    $gateway=Get-OwnedGatewayProfile $Profile
    $ErrorActionPreference='Stop'
    $manager=New-PilotIisManager
    try {
        Assert-PilotIisOwnership $manager $Root $Enrollment $true $Profile
        $site=$manager.Sites[$gateway.name]; $pool=$manager.ApplicationPools[$gateway.name]
        $allow=Read-PilotRule 'Allow' $Enrollment $Profile
        $block=Read-PilotRule 'BlockOthers' $Enrollment $Profile
        $withdrawn=$allow.Count -eq 2 -and @($allow.Values | Where-Object Enabled -ne 'False').Count -eq 0
        $admitted=$allow.Count -eq 2 -and @($allow.Values | Where-Object Enabled -ne 'True').Count -eq 0
        $stopped=($null -eq $site -or ($site.State -eq 'Stopped' -and -not $site.ServerAutoStart)) -and
            ($null -eq $pool -or ($pool.State -eq 'Stopped' -and -not $pool.AutoStart))
        return @{
            siteState=$(if ($null -eq $site) { $null } else { [string]$site.State })
            poolState=$(if ($null -eq $pool) { $null } else { [string]$pool.State })
            maxConnections=$(if ($site) { $site.Limits.MaxConnections })
            queueLength=$(if ($pool) { $pool.QueueLength })
            stopped=$stopped;publicWithdrawn=$withdrawn;publicAdmitted=$admitted
            blockEffective=($block.Count -eq 2 -and @($block.Values | Where-Object Enabled -ne 'True').Count -eq 0)
        }
    } finally { $manager.Dispose() }
}

function Start-PilotIis([string]$Root, $Enrollment, [string]$Profile = 'pilot') {
    $gateway=Get-OwnedGatewayProfile $Profile
    $ErrorActionPreference='Stop'
    $before=Read-PilotIisState $Root $Enrollment $Profile
    if (-not $before.stopped -or -not $before.publicWithdrawn -or -not $before.blockEffective) {
        throw 'Pilot IIS admission requires stopped resources, withdrawn public access and effective blocking.'
    }
    $manager=New-PilotIisManager
    try {
        Assert-PilotIisConfiguration $manager $Root $Enrollment $Profile
        $site=$manager.Sites[$gateway.name]; $pool=$manager.ApplicationPools[$gateway.name]
        if ($site.State -ne 'Stopped' -or $pool.State -ne 'Stopped') { throw 'Pilot IIS must be stopped before explicit activation.' }
        $pool.Start() | Out-Null
        $site.Start() | Out-Null
    } finally { $manager.Dispose() }
    # Outer orchestration has admitted both private service readiness records.
    # Publish only after IIS settles; any failure invokes its independent Disable.
    $watch=[Diagnostics.Stopwatch]::StartNew()
    do {
        $state=Read-PilotIisState $Root $Enrollment $Profile
        if ($state.siteState -eq 'Started' -and $state.poolState -eq 'Started') { break }
        Start-Sleep -Milliseconds 250
    } while ($watch.Elapsed.TotalSeconds -lt 10)
    if ($state.siteState -ne 'Started' -or $state.poolState -ne 'Started') { throw 'Pilot IIS did not settle after activation.' }
    Set-PilotPublicAccess $Enrollment $true $Profile
}

function Read-PilotOtherIisLayout([string]$Path) {
    return Read-OtherIisLayout $Path 'PCMRP-Policy-Pilot'
}

function Read-OtherIisLayout([string]$Path, [string]$Name) {
    $ErrorActionPreference='Stop'
    if ($Name -cnotin @('PCMRP-Policy-Pilot','PCMRP-Companion')) { throw 'Unknown fixed IIS layout.' }
    Assert-PilotPath $Path
    $settings=[Xml.XmlReaderSettings]::new(); $settings.DtdProcessing='Prohibit'; $settings.XmlResolver=$null
    $settings.MaxCharactersInDocument=16777216
    $reader=[Xml.XmlReader]::Create($Path,$settings)
    try { $document=[Xml.XmlDocument]::new(); $document.XmlResolver=$null; $document.Load($reader) } finally { $reader.Dispose() }
    # Hash the entire configuration except the three exact owned elements.
    # Do not serialize global settings or connection strings into host evidence.
    foreach ($xpath in @("/configuration/system.applicationHost/sites/site[@name='$Name']",
        "/configuration/system.applicationHost/applicationPools/add[@name='$Name']",
        "/configuration/location[@path='$Name']")) {
        foreach ($node in @($document.SelectNodes($xpath))) { $null=$node.ParentNode.RemoveChild($node) }
    }
    # Removing an only child leaves an explicit empty tag, whereas the prior
    # configuration may have used a self-closing tag. Companion compares the
    # same XML meaning. Preserve the pilot's already-enrolled hash convention.
    if ($Name -ceq 'PCMRP-Companion') {
        $employeePath="/configuration/location[@path='PCMRP-Companion/employee']"
        foreach ($node in @($document.SelectNodes($employeePath))) {
            $auth=$node.SelectSingleNode('system.webServer/security/authentication')
            if ($null -eq $auth -or $node.SelectNodes('.//*').Count -ne 5 -or
                $null -eq $auth.SelectSingleNode('anonymousAuthentication[@enabled="true"]') -or
                $null -eq $auth.SelectSingleNode('windowsAuthentication[@enabled="false"]') -or
                $node.SelectNodes('.//*/@*').Count -ne 2) { throw 'Unexpected employee IIS location settings.' }
            $null=$node.ParentNode.RemoveChild($node)
        }
        foreach ($node in @($document.SelectNodes('//*[not(node())]'))) { $node.IsEmpty=$true }
    }
    $sha=[Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($document.OuterXml))).Replace('-','') }
    finally { $sha.Dispose() }
}
