# Installed-host orchestration. The generated launcher will verify protected
# controls and enroll prerequisites before exposing these fixed operations.

function Save-PilotHostState([string]$Root, $Enrollment) {
    Save-OwnedHostState $Root $Enrollment
}

function Save-OwnedHostState([string]$Root, $Enrollment) {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Root
    $history=Join-Path $Root 'host-history'
    if (-not (Test-Path -LiteralPath $history)) { New-PilotDirectory $history (New-PilotDescriptor $true) }
    Assert-PilotPath $history
    Assert-PilotDescriptor (Get-Acl -LiteralPath $history) $true
    $id=[guid]::NewGuid().ToString('N')
    $Enrollment.observedAtUtc=[DateTime]::UtcNow.ToString('o')
    $snapshot=Join-Path $history ($id+'.json')
    Write-PilotNewJson $snapshot $Enrollment
    $next=Join-Path $Root ('ownership-'+$id+'.next.json')
    $inputStream=[IO.FileStream]::new($snapshot,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try { Copy-PilotStream $inputStream $next $inputStream.Length } finally { $inputStream.Dispose() }
    Assert-PilotDescriptor (Get-Acl -LiteralPath $next) $false @{} $true $true
    $path=Join-Path $Root 'ownership.json'
    if (Test-Path -LiteralPath $path) {
        Assert-PilotSingleFile $path
        Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
        [IO.File]::Replace($next,$path,[Management.Automation.Language.NullString]::Value)
    } else { [IO.File]::Move($next,$path) }
    Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
}

function Read-PilotHostState([string]$Root, [string]$Address, [string]$ManifestSha256) {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Root
    $path=Join-Path $Root 'ownership.json'
    Assert-PilotSingleFile $path
    Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
    $value=Read-PilotJson $path
    if ($value.schema -cne 'pilot-host-owner-1' -or $value.synthetic -isnot [bool] -or -not $value.synthetic -or
        $value.root -cne $Root -or $value.address -cne $Address -or $value.packageIdentity -cne $ManifestSha256 -or
        $ManifestSha256 -cnotmatch '^[A-F0-9]{64}$' -or $value.phase -cnotin @('installing','disabled','starting','ready','failed')) {
        throw 'Pilot host ownership differs from its enrolled package or address.'
    }
    Assert-PilotUuid $value.token 'N'
    Assert-PilotIpv4 $value.address; Assert-PilotIpv4 $value.client
    if ($value.client -ceq $value.address) { throw 'Pilot client must be a separate workstation.' }
    Assert-PilotPersonSid $value.allowedSid
    if ($value.instanceId) { Assert-PilotUuid $value.instanceId 'D' }
    # Before grants exist, the root remains administrator-only. Once they do,
    # validate exactly the three enrolled traversal grants, never adopt extras.
    try { Assert-PilotDescriptor (Get-Acl -LiteralPath $Root) $true }
    catch {
        $plan=Get-PilotAccessPlan @{app=$value.identities.app;database=$value.identities.database;pool=$value.identities.pool}
        Assert-PilotDescriptor (Get-Acl -LiteralPath $Root) $true $plan[''].grants $false
    }
    return $value
}

function Get-PilotStaticPaths {
    return @('admin/cluster.id','admin/cluster.complete.json','admin/bootstrap.json','admin/initial-password','admin/backend.complete.json',
        'database/instance.id','database/postgresql.conf','database/pg_hba.conf','database/pg_ident.conf',
        'backend/instance.id','backend/backend.json','backend/signer-public.pem','backend/tls.pem','backend/tls-key.pem',
        'server.cer','signing-public.cer','site/web.config','site/audience.txt')
}

function Read-PilotStaticHashes([string]$Root) {
    $ErrorActionPreference='Stop'
    return @(foreach ($relative in (Get-PilotStaticPaths)) {
        $path=Join-Path $Root $relative
        Assert-PilotSingleFile $path
        if ((Get-Item -LiteralPath $path).Length -gt 16384) { throw 'Pilot static configuration exceeds its bound.' }
        @{path=$relative;sha256=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash}
    })
}

function Assert-PilotStaticHashes([string]$Root, $Enrollment) {
    $expected=@{}
    foreach ($item in $Enrollment.configurationFiles) {
        if ($item.path -cnotin (Get-PilotStaticPaths) -or $expected.ContainsKey($item.path) -or $item.sha256 -cnotmatch '^[A-F0-9]{64}$') {
            throw 'Invalid enrolled static configuration inventory.'
        }
        $expected[$item.path]=$item.sha256
    }
    if ($expected.Count -ne (Get-PilotStaticPaths).Count) { throw 'Incomplete enrolled static configuration inventory.' }
    foreach ($item in (Read-PilotStaticHashes $Root)) {
        if ($item.sha256 -cne $expected[$item.path]) { throw 'Pilot static configuration changed after enrollment.' }
    }
}

function Assert-PilotHostPrerequisites([string]$Address) {
    $ErrorActionPreference='Stop'
    Assert-PilotAdministrator
    Assert-PilotAssignedAddress $Address
    if ((Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\NET Framework Setup\NDP\v4\Full' -Name Release -ErrorAction Stop) -lt 533320) {
        throw 'Required Framework runtime is missing; no installation attempted.'
    }
    foreach ($name in @('IIS-WebServerRole','IIS-WindowsAuthentication','IIS-ASPNET45','IIS-NetFxExtensibility45')) {
        if ((Get-WindowsOptionalFeature -Online -FeatureName $name -ErrorAction Stop).State -ne 'Enabled') { throw 'Required IIS feature is missing; no feature servicing attempted.' }
    }
    $profiles=@(Get-NetFirewallProfile -PolicyStore ActiveStore -ErrorAction Stop)
    if ($profiles.Count -ne 3) { throw 'Effective firewall profile inventory is incomplete.' }
    foreach ($profile in $profiles) {
        if ($profile.Enabled -ne 'True' -or $profile.DefaultInboundAction -ne 'Block' -or $profile.AllowInboundRules -ne 'True' -or $profile.AllowLocalFirewallRules -ne 'True') {
            throw 'Firewall policy differs from the isolated pilot prerequisites.'
        }
    }
}

function Assert-PilotFreePorts {
    $ErrorActionPreference='Stop'
    if (@([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object Port -in @(18446,18447,18448)).Count) {
        throw 'Prospective pilot port is occupied; no existing listener is stopped.'
    }
    $tls=& (Join-Path ([Environment]::GetFolderPath('Windows')) 'System32\netsh.exe') http show sslcert 2>&1
    if ($LASTEXITCODE -ne 0 -or ($tls -join "`n") -match ':18448(?:\s|$)') { throw 'Cannot establish a free pilot HTTP.sys TLS registration.' }
}

function Assert-PilotFreeResources([string]$Root) {
    $ErrorActionPreference='Stop'
    if (Test-Path -LiteralPath $Root) { throw 'Pilot root already exists; no automatic adoption or installation retry.' }
    foreach ($profile in @('app','database')) { if ($null -ne (Get-PilotOwnedService $Root $profile)) { throw 'Prospective pilot service already exists.' } }
    foreach ($store in @('PersistentStore','ActiveStore')) {
        if (@(Get-NetFirewallRule -PolicyStore $store -ErrorAction Stop | Where-Object Name -in @('PCMRP-Policy-Pilot-Allow','PCMRP-Policy-Pilot-BlockOthers')).Count) {
            throw 'Prospective pilot firewall name already exists.'
        }
    }
    Assert-PilotFreePorts
    $manager=New-PilotIisManager
    try {
        if ($null -ne $manager.Sites['PCMRP-Policy-Pilot'] -or $null -ne $manager.ApplicationPools['PCMRP-Policy-Pilot']) { throw 'Prospective pilot IIS names already exist.' }
        foreach ($site in $manager.Sites) {
            if (@($site.Bindings | Where-Object { $null -ne $_.EndPoint -and $_.EndPoint.Port -eq 18448 }).Count) { throw 'Existing IIS binding reserves the pilot port.' }
        }
    } finally { $manager.Dispose() }
}

function Assert-PilotDisabledHost([string]$Root, $Enrollment) {
    $iis=Read-PilotIisState $Root $Enrollment
    if (-not $iis.stopped -or -not $iis.publicWithdrawn -or -not $iis.blockEffective) { throw 'Pilot host must be stopped with public access withdrawn.' }
    foreach ($profile in @('app','database')) { $null=Read-PilotStoppedState $Root $profile $Enrollment.instanceId }
}

function Get-PilotIisConfigPath { return (Join-Path ([Environment]::GetFolderPath('Windows')) 'System32\inetsrv\config\applicationHost.config') }

function Get-PilotRuntimeIdentities {
    $result=@{}
    foreach ($entry in @(@('app','NT SERVICE\PCMRPPolicyPilot'),@('database','NT SERVICE\PCMRPPolicyDatabase'),@('pool','IIS AppPool\PCMRP-Policy-Pilot'))) {
        $result[$entry[0]]=[Security.Principal.NTAccount]::new($entry[1]).Translate([Security.Principal.SecurityIdentifier]).Value
    }
    $null=Get-PilotAccessPlan $result
    return $result
}

function Write-PilotBytes([string]$Path, [byte[]]$Bytes) {
    $stream=[IO.MemoryStream]::new($Bytes,$false)
    try { Copy-PilotStream $stream $Path $Bytes.Length } finally { $stream.Dispose() }
}

function Copy-PilotInstalledPayload([string]$Root, [string]$Content, $Manifest, [string]$ManifestSha256) {
    Copy-OwnedInstalledPayload $Root $Content $Manifest $ManifestSha256 'pilot'
}

function Copy-OwnedInstalledPayload([string]$Root, [string]$Content, $Manifest, [string]$ManifestSha256, [string]$Profile) {
    $ErrorActionPreference='Stop'
    foreach ($file in $Manifest.files) {
        $parts=$file.path.Split('/')
        $directory=$Root
        for ($index=0; $index -lt $parts.Length-1; $index++) {
            $directory=Join-Path $directory $parts[$index]
            if (-not (Test-Path -LiteralPath $directory)) { New-PilotDirectory $directory (New-PilotDescriptor $true) }
            Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
        }
        $source=Join-Path $Content ('payload/'+$file.path)
        $stream=[IO.FileStream]::new($source,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        try { Copy-PilotStream $stream (Join-Path $directory $parts[-1]) $file.bytes } finally { $stream.Dispose() }
    }
    $source=Join-Path $Content 'payload-manifest.json'
    $stream=[IO.FileStream]::new($source,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try { Copy-PilotStream $stream (Join-Path $Root 'payload-manifest.json') $stream.Length } finally { $stream.Dispose() }
    $null=Read-ServicePayload $Root (Join-Path $Root 'payload-manifest.json') $ManifestSha256 $Profile
}

function Get-PilotEntryHash($Manifest, [string]$Path) {
    $canonical=$Path.Replace('\','/')
    $items=@($Manifest.files | Where-Object path -CEQ $canonical)
    if ($items.Count -ne 1 -or $items[0].sha256 -cnotmatch '^[A-F0-9]{64}$') { throw 'Fixed pilot entry is missing from its manifest.' }
    return $items[0].sha256
}

function Assert-PilotPerson([string]$Sid) {
    if ($Sid -cnotmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$') { throw 'Expected one existing Windows person.' }
    $person=[Security.Principal.SecurityIdentifier]::new($Sid)
    if ($person.Value -cne $Sid) { throw 'Expected a canonical Windows person SID.' }
    $null=$person.Translate([Security.Principal.NTAccount])
}

function Assert-PilotEnrolledPeople([string]$Root, $Enrollment) {
    $ErrorActionPreference='Stop'
    $fields=if ($Enrollment -is [Collections.IDictionary]) { $Enrollment.Keys } else { $Enrollment.PSObject.Properties.Name }
    $path=Join-Path $Root 'admin/bootstrap.json'
    $receipt=Join-Path $Root 'admin/cluster.complete.json'
    Assert-PilotSingleFile $path
    Assert-PilotSingleFile $receipt
    try {
        $bootstrap=Read-PilotJson $path
        $cluster=Read-PilotJson $receipt
    } catch {
        # Windows PowerShell can echo the whole bootstrap in JSON errors.
        throw 'Cannot read protected pilot preparation.'
    }
    Assert-PilotPersonSid $Enrollment.allowedSid
    if ($cluster.schema -isnot [string] -or $cluster.schema -cne 'pilot-cluster-prepared-1' -or
        $cluster.synthetic -isnot [bool] -or -not $cluster.synthetic -or
        $cluster.instance_id -isnot [string] -or $cluster.instance_id -cne $Enrollment.instanceId -or
        $bootstrap.schema -isnot [string] -or $bootstrap.synthetic -isnot [bool] -or -not $bootstrap.synthetic -or
        $bootstrap.instance_id -isnot [string] -or $bootstrap.instance_id -cne $Enrollment.instanceId -or
        $bootstrap.administrator_sid -isnot [string] -or $bootstrap.administrator_sid -cne $Enrollment.allowedSid) {
        throw 'Pilot administrator differs from preparation.'
    }
    if ($fields -notcontains 'stockroomSid') {
        if ($fields -contains 'preparationSha256' -or $bootstrap.schema -cne 'pilot-bootstrap-1' -or
            $cluster.PSObject.Properties.Name -contains 'bootstrapSha256' -or $cluster.PSObject.Properties.Name -contains 'claimSha256' -or
            $bootstrap.PSObject.Properties.Name -contains 'stockroom_sid') { throw 'Pilot people differ from preparation.' }
        return
    }
    Assert-PilotPersonSid $Enrollment.stockroomSid
    if ($fields -cnotcontains 'stockroomSid' -or $fields -cnotcontains 'preparationSha256' -or
        $Enrollment.stockroomSid -ceq $Enrollment.allowedSid -or $bootstrap.schema -cne 'pilot-bootstrap-2' -or
        $bootstrap.stockroom_sid -isnot [string] -or $bootstrap.stockroom_sid -cne $Enrollment.stockroomSid -or
        $Enrollment.preparationSha256 -isnot [string] -or $Enrollment.preparationSha256 -cnotmatch '\A[A-F0-9]{64}\z') {
        throw 'Stockroom identities differ from preparation.'
    }
    # The native receipt binds both protected inputs across subsequent starts.
    $claim=Join-Path $Root 'admin/prepare.launch'
    Assert-PilotSingleFile $claim
    if ((Get-FileHash -LiteralPath $receipt).Hash -cne $Enrollment.preparationSha256 -or
        $cluster.claimSha256 -isnot [string] -or (Get-Item -LiteralPath $claim).Length -gt 128 -or
        $cluster.claimSha256 -cne (Get-FileHash -LiteralPath $claim).Hash -or
        $cluster.bootstrapSha256 -isnot [string] -or
        $cluster.bootstrapSha256 -cne (Get-FileHash -LiteralPath $path).Hash) {
        throw 'Pilot people differ from the native preparation receipt.'
    }
    Assert-PilotPerson $Enrollment.allowedSid
    Assert-PilotPerson $Enrollment.stockroomSid
}

function Initialize-PilotDatabase([string]$Root, [string]$Instance, [string]$SetupSha256) {
    $ErrorActionPreference='Stop'
    Assert-PilotSetupState $Root 'Initialize' $Instance
    $null=Invoke-OwnedDatabaseInitialization $Root @{schema='pilot-initialization-access-1';instanceId=$Instance} {
        $null=Invoke-PilotSetup $Root 'Initialize' $Instance $SetupSha256 ''
    }
}

function Read-PilotBackendEnrollment([string]$Root, [string]$Instance, [string]$Profile = 'pilot') {
    $ErrorActionPreference='Stop'
    $record=Read-PilotJson (Join-Path $Root 'admin/backend.complete.json')
    if ($Profile -cnotin @('pilot','companion')) { throw 'Unknown backend enrollment profile.' }
    if ($Profile -ceq 'pilot') {
        if ($record.schema -cne 'pilot-backend-enrolled-1' -or $record.synthetic -isnot [bool] -or -not $record.synthetic -or
            $record.instance_id -cne $Instance) { throw 'Backend enrollment receipt differs.' }
    } else {
        if ($record.schema -cne 'companion-backend-enrolled-1' -or $record.instanceId -cne $Instance -or
            $record.clusterId -cne (Read-PilotText (Join-Path $Root 'admin/cluster.id') 36) -or
            $record.sourceInstanceId -cne (Read-PilotText (Join-Path $Root 'admin/source-instance.id') 36) -or
            $record.sourceInstanceId -cne (Read-PilotText (Join-Path $Root 'backend/source-instance.id') 36)) { throw 'Backend enrollment receipt differs.' }
    }
    if ($record.certificateSha256 -cnotmatch '\A[A-F0-9]{64}\z') { throw 'Backend enrollment receipt differs.' }
    $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    $names=@('instance.id','backend.json','signer-public.pem','tls.pem','tls-key.pem')
    if ($Profile -ceq 'companion') { $names+=@('source-instance.id') }
    foreach ($file in $record.files) {
        if ($file.path -cnotin $names -or -not $seen.Add($file.path) -or $file.sha256 -cnotmatch '^[A-F0-9]{64}$') { throw 'Invalid backend enrollment file inventory.' }
        $path=Join-Path $Root ('backend/'+$file.path)
        Assert-PilotSingleFile $path
        if ((Get-Item -LiteralPath $path).Length -gt 16384 -or (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne $file.sha256) { throw 'Backend enrollment bytes differ.' }
    }
    if ($seen.Count -ne $names.Count -or (Read-PilotText (Join-Path $Root 'backend/instance.id') 36) -cne $Instance) { throw 'Backend enrollment is incomplete.' }
    $pem=Read-PilotText (Join-Path $Root 'backend/tls.pem') 8192
    if ($pem -cnotmatch '\A-----BEGIN CERTIFICATE-----\r?\n([A-Za-z0-9+/=\r\n]+)-----END CERTIFICATE-----\r?\n?\z') { throw 'Invalid enrolled backend public certificate.' }
    $hash=[Security.Cryptography.SHA256]::Create()
    try { $pin=[BitConverter]::ToString($hash.ComputeHash([Convert]::FromBase64String($Matches[1]))).Replace('-','') } finally { $hash.Dispose() }
    if ($pin -cne $record.certificateSha256) { throw 'Backend certificate differs from its enrollment pin.' }
    return $pin
}

function Assert-PilotHostConfiguration([string]$Root, $Enrollment) {
    $ErrorActionPreference='Stop'
    Assert-PilotEnrolledPeople $Root $Enrollment
    $identities=Get-PilotRuntimeIdentities
    foreach ($name in @('app','database','pool')) {
        if ($identities[$name] -cne $Enrollment.identities.$name) { throw 'Pilot virtual identity differs from enrollment.' }
    }
    if ($Enrollment.poolSid -cne $identities.pool) { throw 'Pilot signer identity differs from enrollment.' }
    foreach ($kind in @('signing','TLS')) {
        $certificate=Read-PilotHostCertificate $kind $Enrollment
        $grants=if ($kind -ceq 'signing') { @{$Enrollment.poolSid='Read'} } else { @{} }
        Assert-PilotDescriptor (Get-Acl -LiteralPath $certificate.keyPath) $false $grants
        $public=Join-Path $Root $(if ($kind -ceq 'signing') { 'signing-public.cer' } else { 'server.cer' })
        if ((Get-FileHash -LiteralPath $public -Algorithm SHA256).Hash -cne $certificate.sha256) { throw 'Enrolled public certificate file differs from its machine key.' }
    }
    if ((Read-PilotBackendEnrollment $Root $Enrollment.instanceId) -cne $Enrollment.backendCertificate) { throw 'Enrolled private API certificate changed.' }
    $manager=New-PilotIisManager
    try { Assert-PilotIisConfiguration $manager $Root $Enrollment } finally { $manager.Dispose() }
    if ((Read-PilotOtherIisLayout (Get-PilotIisConfigPath)) -cne $Enrollment.existingLayoutSha256) { throw 'Existing IIS configuration changed; no global restore will be attempted.' }
}

function Assert-PilotHostEnrollment([string]$Root, $Enrollment, $Plan) {
    Assert-PilotStaticHashes $Root $Enrollment
    Assert-PilotTreeAccess $Root '' $Plan
    Assert-PilotHostConfiguration $Root $Enrollment
}

function Complete-PilotHostFinalization([string]$Root, $Enrollment, $Plan, [object[]]$ConfigurationFiles = @()) {
    $ErrorActionPreference='Stop'
    if ($ConfigurationFiles.Count) { Assert-PilotStaticHashes $Root @{configurationFiles=$ConfigurationFiles} }
    Set-PilotTreeAccess $Root '' $Plan
    $Enrollment.configurationFiles=if ($ConfigurationFiles.Count) { $ConfigurationFiles } else { Read-PilotStaticHashes $Root }
    Assert-PilotDisabledHost $Root $Enrollment
    Assert-PilotHostEnrollment $Root $Enrollment $Plan
    $Enrollment.phase='disabled'
    Save-PilotHostState $Root $Enrollment
}

function Complete-PilotHostInstallation([string]$Root, $enrollment, $Plan, [string]$SetupSha256, [string]$ResumeInitialBoot = '') {
    $ErrorActionPreference='Stop'
    $databaseFailures=[Collections.Generic.List[string]]::new()
    try {
        $null=Start-PilotPrivateService $Root 'database' $enrollment.instanceId '' $ResumeInitialBoot
        $null=Invoke-PilotSetup $Root 'Enroll' $enrollment.instanceId $SetupSha256 ''
        $enrollment.backendCertificate=Read-PilotBackendEnrollment $Root $enrollment.instanceId
    } catch { $databaseFailures.Add($_.Exception.Message) }
    finally {
        try {
            $databaseCleanup=Disable-PilotRuntime $Root $enrollment.instanceId @('database')
            if (-not $databaseCleanup.verified) { throw 'Initial database cleanup is unverified; retained installation cannot advance.' }
        } catch { $databaseFailures.Add($_.Exception.Message) }
    }
    if ($databaseFailures.Count) { throw ($databaseFailures -join ' ') }
    Save-PilotHostState $Root $enrollment
    $tls=New-PilotHostCertificate 'TLS' $enrollment
    $enrollment.publicCertificate=$tls.thumbprint; $enrollment.publicKeyPath=$tls.keyPath; $enrollment.publicSha256=$tls.sha256
    Save-PilotHostState $Root $enrollment
    Write-PilotBytes (Join-Path $Root 'server.cer') $tls.public
    Write-PilotBytes (Join-Path $Root 'site/audience.txt') ([Text.Encoding]::UTF8.GetBytes(('urn:pcmrp:policy:'+([guid]$enrollment.instanceId).ToString('N'))))
    Write-PilotBytes (Join-Path $Root 'site/web.config') ([Text.Encoding]::UTF8.GetBytes((Get-PilotWebConfig $Root $enrollment)))
    Grant-PilotSigningKey $enrollment
    New-PilotIisSite $Root $enrollment
    New-PilotFirewall $enrollment
    Complete-PilotHostFinalization $Root $enrollment $Plan
}

function Install-PilotHost([string]$Root, [string]$Content, [string]$ManifestSha256, [string]$Address, [string]$Client,
    [string]$AllowedSid, [string]$StockroomSid = '') {
    $ErrorActionPreference='Stop'
    Assert-PilotHostPrerequisites $Address
    Assert-PilotIpv4 $Client
    if ($Client -ceq $Address) { throw 'Pilot client must be a separate workstation.' }
    Assert-PilotPerson $AllowedSid
    if ($StockroomSid) {
        if ($StockroomSid -ceq $AllowedSid) { throw 'Stockroom requires a separate Windows person.' }
        Assert-PilotPerson $StockroomSid
    }
    Assert-PilotFreeResources $Root
    $manifest=Read-PilotPayload (Join-Path $Content 'payload') (Join-Path $Content 'payload-manifest.json') $ManifestSha256
    $setup=Get-PilotEntryHash $manifest 'setup-host/Pcmrp.PilotSetup.exe'
    $enrollment=@{schema='pilot-host-owner-1';synthetic=$true;root=$Root;token=([guid]::NewGuid().ToString('N'));
        phase='installing';address=$Address;client=$Client;allowedSid=$AllowedSid;packageIdentity=$ManifestSha256;
        existingLayoutSha256=(Read-PilotOtherIisLayout (Get-PilotIisConfigPath));instanceId='';observedAtUtc='';
        identities=@{app='';database='';pool=''};poolSid='';signingCertificate='';signingKeyPath='';
        publicCertificate='';publicKeyPath='';publicSha256='';backendCertificate='';configurationFiles=@()}
    if ($StockroomSid) { $enrollment.stockroomSid=$StockroomSid }
    New-PilotDirectory $Root (New-PilotDescriptor $true)
    try {
        Save-PilotHostState $Root $enrollment
        Copy-PilotInstalledPayload $Root $Content $manifest $ManifestSha256
        foreach ($name in @('admin','admin/temp','admin/operations','backend','database','runtime','runtime/temp','runtime/reports','database-runtime','database-runtime/temp')) {
            New-PilotDirectory (Join-Path $Root $name) (New-PilotDescriptor $true)
        }
        foreach ($profile in @('app','database')) {
            Register-PilotService $Root $profile (Get-PilotEntryHash $manifest (Get-PilotServiceProfile $profile).executable)
        }
        # Creating the stopped pool makes its virtual identity available for the
        # access plan. Its site, certificate binding and public rules follow Enroll.
        New-PilotIisPool
        $enrollment.identities=Get-PilotRuntimeIdentities
        $enrollment.poolSid=$enrollment.identities.pool
        $plan=Get-PilotAccessPlan $enrollment.identities
        Save-PilotHostState $Root $enrollment
        $signer=New-PilotHostCertificate 'signing' $enrollment
        $enrollment.signingCertificate=$signer.thumbprint; $enrollment.signingKeyPath=$signer.keyPath
        Save-PilotHostState $Root $enrollment
        Write-PilotBytes (Join-Path $Root 'signing-public.cer') $signer.public
        $prepared=Invoke-PilotSetup $Root 'Prepare' '' $setup $AllowedSid -StockroomSid $StockroomSid
        $enrollment.instanceId=$prepared.instanceId
        if ($StockroomSid) {
            $enrollment.preparationSha256=$prepared.operationSha256
            Assert-PilotEnrolledPeople $Root $enrollment
        }
        Save-PilotHostState $Root $enrollment
        Initialize-PilotDatabase $Root $enrollment.instanceId $setup
        Set-PilotTreeAccess $Root '' $plan
        $null=Invoke-PilotSetup $Root 'PrepareDatabaseBoot' $enrollment.instanceId $setup ''
        Set-PilotTreeAccess $Root 'database-runtime' $plan
        Complete-PilotHostInstallation $Root $enrollment $plan $setup
        return $enrollment
    } catch {
        # Containment does not depend on a successful ownership-state write or
        # on complete enrollment. Partial/missing evidence remains unverified.
        $failure=$_.Exception.Message
        $cleanup=Disable-PilotHost $Root $enrollment
        $enrollment.phase='failed'
        try { Save-PilotHostState $Root $enrollment } catch { Write-Warning 'Ownership update failed; earlier snapshots and resources are retained.' }
        Write-Warning ('Pilot installation incomplete; containment verified: '+$cleanup.verified+'. '+$failure)
        throw 'Pilot installation failed. Inspect Status and retained evidence; do not rerun Install.'
    }
}

function Assert-PilotInitialPreparation([string]$Root, [string]$Instance, [string]$Boot) {
    $ErrorActionPreference='Stop'
    $null=Read-PilotSetupCompletion (Join-Path $Root 'admin/initialize') 'Initialize' $Instance ''
    $restored=Read-PilotRuntimeJson (Join-Path $Root 'admin/initialization-access.complete.json')
    $access=Read-PilotRuntimeJson (Join-Path $Root 'admin/initialization-access.json')
    if (@($restored.PSObject.Properties).Count -ne 4 -or @($access.PSObject.Properties).Count -ne 3 -or
        $restored.schema -cne 'pilot-initialization-access-1' -or $access.schema -cne $restored.schema -or
        $restored.instanceId -cne $Instance -or $access.instanceId -cne $Instance -or
        $restored.sid -cnotmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$' -or $access.sid -cne $restored.sid -or
        $restored.restored -isnot [bool] -or -not $restored.restored) { throw 'Initial access restoration differs.' }
    $initial=Join-Path $Root 'admin/boots/database/initial'
    $paths=@(Get-ChildItem -LiteralPath $initial -Force -ErrorAction Stop)
    if ($paths.Count -ne 2 -or @($paths | Where-Object { $_.PSIsContainer -or $_.Name -cnotin @('preparation.json','complete.json') }).Count) { throw 'Initial boot archive differs.' }
    $prepared=Read-PilotJson (Join-Path $initial 'complete.json')
    if (@($prepared.PSObject.Properties).Count -ne 7 -or $prepared.schema -cne 'pilot-boot-prepared-1' -or
        $prepared.synthetic -isnot [bool] -or -not $prepared.synthetic -or $prepared.instanceId -cne $Instance -or
        $prepared.profile -cne 'database' -or $prepared.bootToken -cne $Boot -or $null -ne $prepared.previousBoot -or
        $prepared.files -isnot [array] -or $prepared.files.Count -ne 0) { throw 'Initial boot preparation differs.' }
    $preparedHash=(Get-FileHash -LiteralPath (Join-Path $initial 'complete.json')).Hash
    if ((Get-FileHash -LiteralPath (Join-Path $initial 'preparation.json')).Hash -cne $preparedHash) { throw 'Initial boot completion differs.' }
    $operations=@(Get-ChildItem -LiteralPath (Join-Path $Root 'admin/operations') -Force -ErrorAction Stop)
    if ($operations.Count -ne 2) { throw 'Initial setup history differs.' }
    $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach ($entry in $operations) {
        if (-not $entry.PSIsContainer) { throw 'Initial setup history differs.' }
        Assert-PilotUuid $entry.Name 'N'
        $prefix=Join-Path $entry.FullName 'setup'
        $record=Read-PilotRuntimeJson ($prefix+'.result.json')
        if ($record.operation -cnotin @('Prepare','PrepareDatabaseBoot') -or -not $seen.Add($record.operation)) { throw 'Initial setup operations differ.' }
        $null=Read-PilotSetupCompletion $prefix $record.operation $Instance $entry.Name
        if ($record.operation -ceq 'PrepareDatabaseBoot' -and $record.operationSha256 -cne $preparedHash) { throw 'Initial boot does not match its native completion.' }
        if ($record.operation -ceq 'Prepare' -and $record.operationSha256 -cne (Get-FileHash -LiteralPath (Join-Path $Root 'admin/cluster.complete.json')).Hash) { throw 'Initial cluster does not match its native completion.' }
    }
}

function Assert-PilotInitialResume([string]$Root, $Enrollment, $Plan) {
    $ErrorActionPreference='Stop'
    if ($Enrollment.phase -cne 'failed' -or $Enrollment.backendCertificate -or $Enrollment.publicCertificate -or
        $Enrollment.publicKeyPath -or $Enrollment.publicSha256 -or @($Enrollment.configurationFiles).Count) { throw 'Resume requires the failed pre-enrollment installation.' }
    Assert-PilotHostPrerequisites $Enrollment.address
    Assert-PilotEnrolledPeople $Root $Enrollment
    if (-not $Enrollment.stockroomSid) { Assert-PilotPerson $Enrollment.allowedSid }
    $identities=Get-PilotRuntimeIdentities
    foreach ($profile in @('app','database','pool')) {
        if ($identities[$profile] -cne $Enrollment.identities.$profile) { throw 'Initial virtual identity differs.' }
    }
    if ($Enrollment.poolSid -cne $identities.pool) { throw 'Initial signer identity differs.' }
    Assert-PilotTreeAccess $Root '' $Plan
    foreach ($profile in @('app','database')) {
        $service=Get-PilotOwnedService $Root $profile
        if ($null -eq $service -or $service.State -ne 'Stopped' -or $service.StartMode -ne 'Disabled' -or
            $service.ProcessId -ne 0 -or $service.ExitCode -ne 1077 -or $service.ServiceSpecificExitCode -ne 0) { throw 'Initial services must be never-started, stopped and disabled.' }
    }
    foreach ($name in @('admin/resume-initial-database.json','admin/enroll.launch','admin/enroll.result.json','admin/backend.launch','admin/backend.complete.json',
        'database/data/postmaster.pid','database/data/postmaster.opts','runtime/boot.id','site/web.config','site/audience.txt','server.cer')) {
        if (Test-Path -LiteralPath (Join-Path $Root $name)) { throw 'Initial installation has advanced or recovery was already attempted.' }
    }
    foreach ($name in @('backend','database/logs','runtime/temp','runtime/reports')) {
        if (@(Get-ChildItem -LiteralPath (Join-Path $Root $name) -Force -ErrorAction Stop).Count) { throw 'Initial installation contains unexpected work.' }
    }
    $runtime=@(Get-ChildItem -LiteralPath (Join-Path $Root 'runtime') -Force -ErrorAction Stop)
    if ($runtime.Count -ne 2 -or @($runtime | Where-Object { -not $_.PSIsContainer -or $_.Name -cnotin @('temp','reports') }).Count) { throw 'Initial application runtime differs.' }
    if ((Read-PilotText (Join-Path $Root 'database/data/PG_VERSION') 16).Trim() -cne '17') { throw 'Initial database version differs.' }
    $boot=Read-PilotText (Join-Path $Root 'database-runtime/boot.id') 32
    Assert-PilotUnusedDatabaseIntent $Root $Enrollment.instanceId $boot
    Assert-PilotInitialPreparation $Root $Enrollment.instanceId $boot
    $signer=Read-PilotHostCertificate 'signing' $Enrollment
    Assert-PilotDescriptor (Get-Acl -LiteralPath $signer.keyPath) $false
    if ((Get-FileHash -LiteralPath (Join-Path $Root 'signing-public.cer')).Hash -cne $signer.sha256) { throw 'Initial signer public bytes differ.' }
    Assert-PilotInitialIis $Root $Enrollment
    return $boot
}

function Resume-PilotInitialDatabase([string]$Root, $Enrollment, $Plan, [string]$SetupSha256) {
    $ErrorActionPreference='Stop'
    # Admission is read-only. Once this one-shot claim is written, any failure
    # retains it for diagnosis rather than permitting another implicit retry.
    $boot=Assert-PilotInitialResume $Root $Enrollment $Plan
    Write-PilotNewJson (Join-Path $Root 'admin/resume-initial-database.json') @{schema='pilot-initial-resume-1';instanceId=$Enrollment.instanceId;bootToken=$boot}
    try {
        $Enrollment.phase='installing'
        Save-PilotHostState $Root $Enrollment
        Complete-PilotHostInstallation $Root $Enrollment $Plan $SetupSha256 $boot
        return $Enrollment
    } catch {
        $failure=$_.Exception.Message
        $cleanup=Disable-PilotHost $Root $Enrollment
        $Enrollment.phase='failed'
        try { Save-PilotHostState $Root $Enrollment } catch { Write-Warning 'Ownership update failed; earlier snapshots and resources are retained.' }
        throw ('Initial database resume failed; containment verified: '+$cleanup.verified+'. '+$failure)
    }
}

function Assert-PilotFinalizationReady([string]$Root, $Enrollment, $Plan) {
    $ErrorActionPreference='Stop'
    if ($Enrollment.phase -cne 'failed' -or @($Enrollment.configurationFiles).Count -or
        (Test-Path -LiteralPath (Join-Path $Root 'admin/finalize-enrollment.json'))) { throw 'Finalization requires the retained unfinished initial enrollment.' }
    Assert-PilotHostPrerequisites $Enrollment.address
    Assert-PilotDisabledHost $Root $Enrollment
    if ((Read-PilotStoppedState $Root 'app' $Enrollment.instanceId).kind -cne 'never-started') { throw 'Initial finalization cannot adopt a previously started application.' }
    $terminal=Read-PilotCleanup $Root 'database' $Enrollment.instanceId
    foreach ($operation in @('Initialize','Enroll')) {
        $null=Read-PilotSetupCompletion (Join-Path $Root ('admin/'+$operation.ToLowerInvariant())) $operation $Enrollment.instanceId ''
    }
    $resume=Read-PilotRuntimeJson (Join-Path $Root 'admin/resume-initial-database.json')
    if (@($resume.PSObject.Properties).Count -ne 3 -or $resume.schema -cne 'pilot-initial-resume-1' -or
        $resume.instanceId -cne $Enrollment.instanceId -or $resume.bootToken -cne $terminal.bootToken) { throw 'Initial finalization differs from the retained repair boot.' }
    $intent=Read-PilotRuntimeJson (Join-Path $Root ('admin/start-intents/database-'+$terminal.bootToken+'.json'))
    if (@($intent.PSObject.Properties).Count -ne 4 -or $intent.schema -cne 'pilot-start-intent-1' -or
        $intent.profile -cne 'database' -or $intent.instanceId -cne $Enrollment.instanceId -or
        $intent.bootToken -cne $terminal.bootToken) { throw 'Initial finalization start intent differs.' }
    # Validate the complete transition before changing any ACL, and verify all
    # already-created certificates/configuration without recreating resources.
    foreach ($entry in @(Get-PilotAccessEntries $Root '' $Plan)) { Assert-PilotAccessTransition $entry $Plan }
    Assert-PilotHostConfiguration $Root $Enrollment
    return @(Read-PilotStaticHashes $Root)
}

function Complete-PilotRetainedEnrollment([string]$Root, $Enrollment, $Plan) {
    $ErrorActionPreference='Stop'
    $configuration=@(Assert-PilotFinalizationReady $Root $Enrollment $Plan)
    Write-PilotNewJson (Join-Path $Root 'admin/finalize-enrollment.json') @{schema='pilot-finalize-enrollment-1';instanceId=$Enrollment.instanceId;configurationFiles=$configuration}
    try {
        Complete-PilotHostFinalization $Root $Enrollment $Plan $configuration
        $status=Read-PilotHostStatus $Root $Enrollment
        if (-not $status.disabledVerified -or -not $status.existingLayoutUnchanged) { throw 'Finalized pilot shutdown or existing IIS layout remains unverified.' }
        return $status
    } catch {
        $failure=$_.Exception.Message
        $cleanup=Disable-PilotHost $Root $Enrollment
        $Enrollment.phase='failed'
        try { Save-PilotHostState $Root $Enrollment } catch { Write-Warning 'Ownership update failed; retained evidence remains.' }
        throw ('Pilot enrollment finalization failed; containment verified: '+$cleanup.verified+'. '+$failure)
    }
}

function Disable-PilotHost([string]$Root, $Enrollment) {
    $errors=[Collections.Generic.List[object]]::new()
    try { foreach ($failure in @(Disable-PilotIis $Root $Enrollment)) { $errors.Add($failure) } }
    catch { $errors.Add('IIS containment: '+$_.Exception.Message) }
    $runtime=$null
    try {
        $runtime=Disable-PilotRuntime $Root $Enrollment.instanceId
        foreach ($failure in $runtime.errors) { $errors.Add($failure) }
    } catch { $errors.Add('Runtime containment: '+$_.Exception.Message) }
    $iis=$null
    try {
        $watch=[Diagnostics.Stopwatch]::StartNew()
        do {
            $iis=Read-PilotIisState $Root $Enrollment
            if ($iis.stopped -and $iis.publicWithdrawn) { break }
            Start-Sleep -Milliseconds 250
        } while ($watch.Elapsed.TotalSeconds -lt 10)
        if (-not $iis.stopped -or -not $iis.publicWithdrawn) { throw 'IIS shutdown remains unverified.' }
    } catch { $errors.Add('IIS evidence: '+$_.Exception.Message) }
    return @{verified=($errors.Count -eq 0 -and $null -ne $runtime -and $runtime.verified);runtime=$runtime;iis=$iis;errors=$errors.ToArray()}
}

function Start-PilotHost([string]$Root, $Enrollment, $Plan, [string]$SetupSha256, [bool]$RecoveryOnly = $false) {
    $ErrorActionPreference='Stop'
    Assert-PilotDisabledHost $Root $Enrollment
    if ($RecoveryOnly) { $null=Read-PilotCleanup $Root 'app' $Enrollment.instanceId }
    $started=$false; $original=$null; $recovery=$null; $cleanup=$null
    try {
        $null=Invoke-PilotSetup $Root 'PrepareDatabaseBoot' $Enrollment.instanceId $SetupSha256 ''
        Set-PilotTreeAccess $Root 'database-runtime' $Plan
        $null=Start-PilotPrivateService $Root 'database' $Enrollment.instanceId ''
        if (Test-Path -LiteralPath (Join-Path $Root 'runtime/boot.id')) {
            # Recovery's native receipt corroborates reconciled/no-change for
            # this exact stopped app boot. Do not rotate it until that succeeds.
            $recovery=Invoke-PilotSetup $Root 'RecoverReport' $Enrollment.instanceId $SetupSha256 ''
        }
        if (-not $RecoveryOnly) {
            $null=Invoke-PilotSetup $Root 'PrepareAppBoot' $Enrollment.instanceId $SetupSha256 ''
            Write-PilotAppDeadline $Root $Enrollment.instanceId
            Set-PilotTreeAccess $Root 'runtime' $Plan
            $null=Start-PilotPrivateService $Root 'app' $Enrollment.instanceId $Enrollment.backendCertificate
            $null=Read-PilotReady $Root 'database' $Enrollment.instanceId ''
            $null=Read-PilotReady $Root 'app' $Enrollment.instanceId $Enrollment.backendCertificate
            Start-PilotIis $Root $Enrollment
            $started=$true
        }
    } catch { $original=$_.Exception.Message }
    finally {
        if (-not $started) {
            # Includes boot preparation, permission, recovery and IIS failures.
            # It does not depend on being able to save a new ownership state.
            $cleanup=Disable-PilotHost $Root $Enrollment
        }
    }
    if ($original -or ($null -ne $cleanup -and -not $cleanup.verified)) {
        return @{ready=$false;recovery=$recovery;cleanup=$cleanup;error=$original}
    }
    return @{ready=$started;recovery=$recovery;cleanup=$cleanup;error=$null}
}

function Read-PilotHostStatus([string]$Root, $Enrollment) {
    $ErrorActionPreference='Stop'
    $errors=[Collections.Generic.List[string]]::new()
    $iis=$null; $services=@{}; $unchanged=$false; $public=$null
    try { $iis=Read-PilotIisState $Root $Enrollment } catch { $errors.Add('IIS: '+$_.Exception.Message) }
    foreach ($profile in @('app','database')) {
        try {
            $service=Get-PilotOwnedService $Root $profile
            if ($null -eq $service) { throw 'Service is absent.' }
            # Keep directly observed SCM facts even if lifetime evidence fails.
            # Unverified evidence still blocks both readiness and containment.
            $services[$profile]=@{state=$service.State;startMode=$service.StartMode;evidence='unverified'}
            $evidence=if ($service.State -eq 'Running') {
                $null=Read-PilotReady $Root $profile $Enrollment.instanceId $Enrollment.backendCertificate
                'ready'
            } else {
                (Read-PilotStoppedState $Root $profile $Enrollment.instanceId).kind
            }
            $services[$profile].evidence=$evidence
        } catch { $errors.Add($profile+': '+$_.Exception.Message) }
    }
    try { $unchanged=(Read-PilotOtherIisLayout (Get-PilotIisConfigPath)) -ceq $Enrollment.existingLayoutSha256 }
    catch { $errors.Add('Existing IIS layout: '+$_.Exception.Message) }
    if (-not $unchanged) { $errors.Add('Existing IIS layout is not verified unchanged.') }
    if ($Enrollment.publicSha256) {
        try {
            $path=Join-Path $Root 'server.cer'
            Assert-PilotSingleFile $path
            if ((Get-Item -LiteralPath $path).Length -gt 8192 -or
                (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne $Enrollment.publicSha256) { throw 'Public certificate differs from enrollment.' }
            $public=[Convert]::ToBase64String([IO.File]::ReadAllBytes($path))
        } catch { $errors.Add('Public enrollment: '+$_.Exception.Message) }
    }
    $stopped=$services.Count -eq 2 -and @($services.Values | Where-Object { $_.state -ne 'Stopped' -or $_.startMode -ne 'Disabled' }).Count -eq 0
    $running=$services.Count -eq 2 -and @($services.Values | Where-Object evidence -ne 'ready').Count -eq 0
    if ($running -and $Enrollment.phase -ceq 'ready') {
        try { Assert-PilotEnrolledPeople $Root $Enrollment }
        catch { $errors.Add('The prepared Windows identities could not be verified.') }
    }
    return @{
        phase=$Enrollment.phase;instanceId=$Enrollment.instanceId;endpoint=('https://'+$Enrollment.address+':18448')
        disabledVerified=($errors.Count -eq 0 -and $stopped -and $null -ne $iis -and $iis.stopped -and $iis.publicWithdrawn)
        readyVerified=($errors.Count -eq 0 -and $Enrollment.phase -ceq 'ready' -and $running -and $null -ne $iis -and
            $iis.siteState -eq 'Started' -and $iis.poolState -eq 'Started' -and $iis.publicAdmitted -and $iis.blockEffective)
        existingLayoutUnchanged=$unchanged;services=$services;iis=$iis;errors=$errors.ToArray()
        certificateSha256=$Enrollment.publicSha256;publicCertificateBase64=$public;allowedSid=$Enrollment.allowedSid
        scope='Owned synthetic pilot only; no production application or SQL access'
    }
}

function Invoke-PilotPrincipalMaintenance([string]$Root, $Enrollment, $Manifest, [string]$Mode,
    [string]$Revision, [string]$Role, [string]$Enabled) {
    $ErrorActionPreference='Stop'
    if ($Enrollment.stockroomSid -and $Mode -ceq 'ChangePrincipal' -and $Role -cne 'Administrator') {
        throw 'The two-person pilot has fixed roles.'
    }
    if ($Enrollment.phase -cne 'ready' -or -not (Read-PilotHostStatus $Root $Enrollment).readyVerified) {
        throw 'Principal maintenance requires the enrolled ready pilot; inspect Status first.'
    }
    $receipt=Invoke-PilotSetup $Root $Mode $Enrollment.instanceId (Get-PilotEntryHash $Manifest 'setup-host/Pcmrp.PilotSetup.exe') '' `
        $Revision $Role $Enabled $Enrollment.backendCertificate
    try {
        $path=Join-Path $Root ('admin/operations/'+$receipt.requestId+'/operation.json')
        $principal=Read-PilotRuntimeJson $path
        if ($principal.sid -cne $Enrollment.allowedSid -or $principal.instanceId -cne $Enrollment.instanceId) {
            throw 'Principal completion differs from the host enrollment.'
        }
        # The native owner binds the exact request/result and Python commits audit
        # with the CAS. Readiness can expire afterwards without undoing that commit.
        return @{operationSucceeded=$true;principal=$principal;receipt=$receipt;
            status=(Read-PilotHostStatus $Root $Enrollment);scope='Only the existing synthetic tester mapping; no Windows account changes'}
    } catch {
        throw ('Principal operation '+$receipt.requestId+' completed, but its host result could not be verified. Inspect its retained evidence and read the current principal before any new change.')
    }
}

function Export-PilotBackup([string]$Root, $Enrollment, $Plan, [string]$SetupSha256) {
    $ErrorActionPreference='Stop'
    Assert-PilotDisabledHost $Root $Enrollment
    # Require exact prior process evidence before rotating only the database.
    foreach ($profile in @('app','database')) { $null=Read-PilotCleanup $Root $profile $Enrollment.instanceId }
    $receipt=$null; $archive=$null; $failure=$null; $cleanup=$null
    try {
        $null=Invoke-PilotSetup $Root 'PrepareDatabaseBoot' $Enrollment.instanceId $SetupSha256 ''
        Set-PilotTreeAccess $Root 'database-runtime' $Plan
        $null=Start-PilotPrivateService $Root 'database' $Enrollment.instanceId ''
        $receipt=Invoke-PilotSetup $Root 'ExportBackup' $Enrollment.instanceId $SetupSha256 ''
        $directory=Join-Path $Root ('admin/operations/'+$receipt.requestId)
        $archive=Read-PilotRuntimeJson (Join-Path $directory 'operation.json')
        if ($archive.schema -cne 'pilot-backup-export-1' -or $archive.synthetic -isnot [bool] -or -not $archive.synthetic -or
            $archive.instanceId -cne $Enrollment.instanceId -or $archive.requestId -cne $receipt.requestId -or
            $archive.packageIdentity -cne $Enrollment.packageIdentity -or $archive.manifestSha256 -cnotmatch '^[A-F0-9]{64}$' -or
            $archive.archiveSha256 -cnotmatch '^[A-F0-9]{64}$') { throw 'Backup result differs from its enrolled native operation.' }
        foreach ($name in @('manifest.json','data.dump')) { Assert-PilotSingleFile (Join-Path $directory ('archive/'+$name)) }
    } catch { $failure=$_.Exception.Message }
    finally {
        # Even export/publication failure attempts independent owned containment.
        $cleanup=Disable-PilotHost $Root $Enrollment
    }
    $Enrollment.phase=if ($cleanup.verified) { 'disabled' } else { 'failed' }
    try { Save-PilotHostState $Root $Enrollment }
    catch { $failure=(@($failure,'Backup containment attempted, but ownership update failed.') | Where-Object { $_ }) -join ' ' }
    $status=Read-PilotHostStatus $Root $Enrollment
    $status.operationSucceeded=(-not $failure -and $null -ne $archive -and $cleanup.verified -and $status.disabledVerified)
    $status.operationError=$failure
    $status.archive=$archive
    $status.receipt=$receipt
    $status.cleanup=$cleanup
    return $status
}

function Invoke-PilotHostOperation([string]$Root, [string]$Content, [string]$ManifestSha256, [string]$Mode,
    [string]$Address, [string]$Client = '', [string]$AllowedSid = '',
    [string]$Revision = '', [string]$Role = '', [string]$Enabled = '', [string]$StockroomSid = '') {
    $ErrorActionPreference='Stop'
    if ($Mode -cnotin @('Install','Start','Status','Disable','RecoverReport','ResumeInitialDatabase','FinalizeEnrollment','ReadPrincipal','ChangePrincipal','ExportBackup')) { throw 'Unknown pilot host operation.' }
    Assert-PilotPrincipalArguments $Mode $Revision $Role $Enabled
    Assert-PilotAdministrator
    if ($Mode -ceq 'Install') {
        $enrollment=Install-PilotHost $Root $Content $ManifestSha256 $Address $Client $AllowedSid $StockroomSid
        return Read-PilotHostStatus $Root $enrollment
    }
    if ($Client -or $AllowedSid -or $StockroomSid) { throw 'Client/person selection belongs only to initial installation.' }
    $enrollment=Read-PilotHostState $Root $Address $ManifestSha256
    if ($Mode -ceq 'Status') { return Read-PilotHostStatus $Root $enrollment }
    if ($Mode -ceq 'Disable') {
        # Intentionally independent of payload, certificate validity, installed
        # feature health and activation-only configuration checks.
        $cleanup=Disable-PilotHost $Root $enrollment
        $enrollment.phase=if ($cleanup.verified) { 'disabled' } else { 'failed' }
        $saveError=$null
        try { Save-PilotHostState $Root $enrollment } catch { $saveError='Containment attempted, but ownership update failed.' }
        $status=Read-PilotHostStatus $Root $enrollment
        $status.operationError=$saveError
        $status.cleanup=$cleanup
        $status.operationSucceeded=$cleanup.verified -and -not $saveError
        return $status
    }
    if ($Mode -cin @('ReadPrincipal','ChangePrincipal')) {
        Assert-PilotHostPrerequisites $Address
        $plan=Get-PilotAccessPlan @{app=$enrollment.identities.app;database=$enrollment.identities.database;pool=$enrollment.identities.pool}
        $manifest=Read-PilotPayload $Root (Join-Path $Root 'payload-manifest.json') $ManifestSha256
        Assert-PilotHostEnrollment $Root $enrollment $plan
        return Invoke-PilotPrincipalMaintenance $Root $enrollment $manifest $Mode $Revision $Role $Enabled
    }
    if ($Mode -cin @('ResumeInitialDatabase','FinalizeEnrollment')) {
        $plan=Get-PilotAccessPlan @{app=$enrollment.identities.app;database=$enrollment.identities.database;pool=$enrollment.identities.pool}
        $manifest=Read-PilotPayload $Root (Join-Path $Root 'payload-manifest.json') $ManifestSha256
        if ($Mode -ceq 'FinalizeEnrollment') { return Complete-PilotRetainedEnrollment $Root $enrollment $plan }
        $enrollment=Resume-PilotInitialDatabase $Root $enrollment $plan (Get-PilotEntryHash $manifest 'setup-host/Pcmrp.PilotSetup.exe')
        return Read-PilotHostStatus $Root $enrollment
    }
    if ($enrollment.phase -cne 'disabled') { throw 'Explicit Start/recovery requires retained disabled ownership; inspect Status first.' }
    Assert-PilotHostPrerequisites $Address
    Assert-PilotDisabledHost $Root $enrollment
    $plan=Get-PilotAccessPlan @{app=$enrollment.identities.app;database=$enrollment.identities.database;pool=$enrollment.identities.pool}
    $manifest=Read-PilotPayload $Root (Join-Path $Root 'payload-manifest.json') $ManifestSha256
    Assert-PilotHostEnrollment $Root $enrollment $plan
    if ($Mode -ceq 'ExportBackup') {
        return Export-PilotBackup $Root $enrollment $plan (Get-PilotEntryHash $manifest 'setup-host/Pcmrp.PilotSetup.exe')
    }
    $failure=$null; $result=$null; $failureCleanup=$null
    try {
        $enrollment.phase='starting'
        Save-PilotHostState $Root $enrollment
        $recovery=$Mode -ceq 'RecoverReport'
        $result=Start-PilotHost $Root $enrollment $plan (Get-PilotEntryHash $manifest 'setup-host/Pcmrp.PilotSetup.exe') $recovery
        if ($result.error) { throw ('Pilot activation/recovery failed: '+$result.error) }
        if (($recovery -and -not $result.cleanup.verified) -or (-not $recovery -and -not $result.ready)) {
            throw 'Pilot activation/recovery failed; inspect retained runtime and cleanup evidence.'
        }
        $enrollment.phase=if ($recovery) { 'disabled' } else { 'ready' }
        Save-PilotHostState $Root $enrollment
        $status=Read-PilotHostStatus $Root $enrollment
        if (($recovery -and -not $status.disabledVerified) -or (-not $recovery -and -not $status.readyVerified)) {
            throw 'Final pilot state verification failed; attempting owned containment.'
        }
    } catch {
        $failure=$_.Exception.Message
        $failureCleanup=Disable-PilotHost $Root $enrollment
        $enrollment.phase='failed'
        try { Save-PilotHostState $Root $enrollment } catch { $failure+=' Ownership update also failed; earlier evidence is retained.' }
        # Keep the first failure and its cleanup evidence separate from this
        # independent containment attempt, even if the latter succeeds.
        $status=Read-PilotHostStatus $Root $enrollment
    }
    $status.operationError=$failure
    $status.operation=$result
    $status.failureCleanup=$failureCleanup
    $status.operationSucceeded=(-not $failure -and $(if ($Mode -ceq 'Start') { $status.readyVerified } else { $status.disabledVerified }))
    return $status
}
