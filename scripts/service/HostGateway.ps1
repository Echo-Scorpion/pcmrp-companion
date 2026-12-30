# Import the shared package/security/runtime/IIS/installation helpers, then the
# Companion owners. Public installation never starts either private service.
function Read-CompanionInstalledIdentity([string]$ExpectedAddress, [string]$ManifestSha256) {
    $ErrorActionPreference='Stop'
    Assert-PilotAdministrator
    Assert-PilotAssignedAddress $ExpectedAddress
    if ($ManifestSha256 -cnotmatch '\A[A-F0-9]{64}\z') { throw 'Invalid Companion package identity.' }
    $root=Get-CompanionInstallationRoot
    $path=Join-Path $root 'ownership.json'
    Assert-PilotSingleFile $path
    Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
    $state=Read-PilotJson $path
    if ($state.schema -cne 'companion-private-install-1' -or $state.phase -cne 'private-installed' -or
        $state.root -cne $root -or $state.address -cne $ExpectedAddress -or $state.packageIdentity -cne $ManifestSha256 -or
        $state.baselineSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or $state.generationId -cnotmatch '\A[a-f0-9]{64}\z' -or
        $state.sourceInstanceId -cne $state.enrollment.source) { throw 'Companion private installation differs.' }
    Assert-PilotUuid $state.token 'N'
    $ids=@{app=$state.enrollment.app;database=$state.enrollment.database;source=$state.enrollment.source}
    Assert-CompanionIdentities $root 'app' $ids
    Assert-CompanionIdentities $root 'database' $ids
    $identities=Get-CompanionRuntimeIdentities
    foreach ($name in @('app','database','pool')) {
        if ($identities[$name] -cne $state.identities.$name) { throw 'Companion Windows identity differs.' }
    }
    return @{root=$root;state=$state;ids=$ids;plan=(Get-CompanionAccessPlan $identities)}
}

function Read-CompanionInstalledOwner([string]$ExpectedAddress, [string]$ManifestSha256) {
    $owner=Read-CompanionInstalledIdentity $ExpectedAddress $ManifestSha256
    $owner.verifiedTreeEntries=Assert-PilotTreeAccess $owner.root '' $owner.plan -CountEntries -AllowWalTurnover
    $owner.manifest=Read-CompanionPayload $owner.root (Join-Path $owner.root 'payload-manifest.json') $ManifestSha256
    $owner.backendCertificate=Read-PilotBackendEnrollment $owner.root $owner.ids.app 'companion'
    return $owner
}

function Assert-CompanionServicesStopped($Owner) {
    foreach ($profile in @('app','database')) {
        $null=Read-CompanionStoppedState $Owner.root $profile $Owner.ids $Owner.state.preparations.$profile
    }
}

function Assert-CompanionGatewayFree($Owner) {
    $ErrorActionPreference='Stop'
    Assert-CompanionPrivateIis $Owner.state.existingLayoutSha256
    foreach ($name in @('admin/gateway','site/web.config','server.cer')) {
        if (Test-Path -LiteralPath (Join-Path $Owner.root $name)) { throw 'Companion gateway already has retained work; inspect it.' }
    }
    if (@([Net.NetworkInformation.IPGlobalProperties]::GetIPGlobalProperties().GetActiveTcpListeners() | Where-Object Port -eq 18449).Count) {
        throw 'Companion public port is occupied.'
    }
    $tls=& (Join-Path ([Environment]::GetFolderPath('Windows')) 'System32/netsh.exe') http show sslcert 2>&1
    if ($LASTEXITCODE -ne 0 -or ($tls -join "`n") -match ':18449(?:\s|$)') { throw 'Cannot establish a free Companion HTTP.sys registration.' }
    foreach ($store in @('PersistentStore','ActiveStore')) {
        if (@(Get-NetFirewallRule -PolicyStore $store -ErrorAction Stop | Where-Object Name -in @('PCMRP-Companion-Allow','PCMRP-Companion-BlockOthers')).Count) {
            throw 'Companion firewall names already exist.'
        }
    }
    $manager=New-PilotIisManager
    try {
        foreach ($site in $manager.Sites) {
            if (@($site.Bindings | Where-Object { $null -ne $_.EndPoint -and $_.EndPoint.Port -eq 18449 }).Count) { throw 'An existing IIS binding reserves the Companion port.' }
        }
    } finally { $manager.Dispose() }
}

function Assert-CompanionGatewayConfiguration($Owner, $Gateway) {
    $ErrorActionPreference='Stop'
    if ($Gateway.capacityPending) { throw 'Complete or restore the pending stopped-site capacity change.' }
    if ($Gateway.backendCertificate -cne $Owner.backendCertificate -or $Gateway.poolSid -cne $Owner.state.identities.pool -or
        $Gateway.token -cne $Owner.state.token -or $Gateway.address -cne $Owner.state.address) { throw 'Gateway differs from private installation.' }
    foreach ($kind in @('signing','TLS')) {
        $certificate=Read-PilotHostCertificate $kind $Gateway 'companion'
        $grants=if ($kind -ceq 'signing') { @{$Gateway.poolSid='Read'} } else { @{} }
        Assert-PilotDescriptor (Get-Acl -LiteralPath $certificate.keyPath) $false $grants
        $path=Join-Path $Owner.root $(if ($kind -ceq 'signing') { 'admin/inputs/signing-public.cer' } else { 'server.cer' })
        Assert-PilotSingleFile $path
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne $certificate.sha256) { throw 'Gateway public certificate differs from its enrolled key.' }
    }
    $audience='urn:pcmrp:companion:'+([guid]$Owner.ids.app).ToString('N')
    if ((Read-PilotText (Join-Path $Owner.root 'site/audience.txt') 128) -cne $audience) { throw 'Gateway audience differs from service enrollment.' }
    $manager=New-PilotIisManager
    try { Assert-PilotIisConfiguration $manager $Owner.root $Gateway 'companion' } finally { $manager.Dispose() }
    if ((Read-OtherIisLayout (Get-PilotIisConfigPath) 'PCMRP-Companion') -cne $Owner.state.existingLayoutSha256) { throw 'Existing IIS configuration changed.' }
}

function Install-CompanionGateway([string]$ExpectedAddress, [string]$ClientAddress, [string]$ManifestSha256) {
    $ErrorActionPreference='Stop'
    Assert-PilotHostPrerequisites $ExpectedAddress
    Assert-PilotIpv4 $ClientAddress
    if ($ClientAddress -ceq $ExpectedAddress) { throw 'Companion client must be a separate workstation.' }
    $owner=Read-CompanionInstalledOwner $ExpectedAddress $ManifestSha256
    Assert-CompanionServicesStopped $owner
    Assert-CompanionGatewayFree $owner
    $signer=Read-PilotHostCertificate 'signing' $owner.state 'companion'
    Assert-PilotDescriptor (Get-Acl -LiteralPath $signer.keyPath) $false
    if ($signer.sha256 -cne $owner.state.signingSha256) { throw 'Private signing certificate changed.' }
    $root=$owner.root
    $directory=Join-Path $root 'admin/gateway'
    New-PilotDirectory $directory (New-PilotDescriptor $true)
    $gateway=@{schema='companion-gateway-install-1';phase='installing';capacityProfile='48-32';root=$root;token=$owner.state.token;
        address=$ExpectedAddress;client=$ClientAddress;packageIdentity=$ManifestSha256;
        instanceId=$owner.ids.app;sourceInstanceId=$owner.ids.source;poolSid=$owner.state.identities.pool;
        backendCertificate=$owner.backendCertificate;signingCertificate=$owner.state.signingCertificate;signingKeyPath=$signer.keyPath;
        publicCertificate='';publicKeyPath='';publicSha256='';observedAtUtc='';cleanup=$null}
    try {
        Save-OwnedHostState $directory $gateway
        $tls=New-OwnedHostCertificate 'TLS' $gateway 'companion'
        $gateway.publicCertificate=$tls.thumbprint;$gateway.publicKeyPath=$tls.keyPath;$gateway.publicSha256=$tls.sha256
        Save-OwnedHostState $directory $gateway
        Write-PilotBytes (Join-Path $root 'server.cer') $tls.public
        $audience='urn:pcmrp:companion:'+([guid]$owner.ids.app).ToString('N')
        $audiencePath=Join-Path $root 'site/audience.txt'
        if (Test-Path -LiteralPath $audiencePath) {
            if ((Read-PilotText $audiencePath 128) -cne $audience) { throw 'Existing service audience differs.' }
        } else { Write-PilotBytes $audiencePath ([Text.Encoding]::UTF8.GetBytes($audience)) }
        Write-PilotBytes (Join-Path $root 'site/web.config') ([Text.Encoding]::UTF8.GetBytes((Get-PilotWebConfig $root $gateway 'companion')))
        Set-PilotTreeAccess $root 'site' $owner.plan
        Grant-PilotSigningKey $gateway 'companion'
        New-PilotIisSite $root $gateway 'companion'
        New-PilotFirewall $gateway 'companion'
        Assert-CompanionGatewayConfiguration $owner $gateway
        Assert-CompanionServicesStopped $owner
        $iis=Read-PilotIisState $root $gateway 'companion'
        if (-not $iis.stopped -or -not $iis.publicWithdrawn -or -not $iis.blockEffective) { throw 'New gateway is not verified stopped and withdrawn.' }
        $gateway.phase='disabled'
        Save-OwnedHostState $directory $gateway
        return $gateway
    } catch {
        $failure=$_.Exception.Message
        try { $errors=@(Disable-PilotIis $root $gateway 'companion') }
        catch { $errors=@($_.Exception.Message) }
        try { $runtime=Disable-CompanionRuntime $root $owner.ids }
        catch { $runtime=@{verified=$false;errors=@($_.Exception.Message)} }
        $gateway.phase='failed';$gateway.cleanup=@{iisErrors=$errors;runtime=$runtime}
        try { Save-OwnedHostState $directory $gateway } catch { Write-Warning 'Gateway state persistence failed; earlier evidence is retained.' }
        throw ('Companion gateway installation failed; inspect retained gateway and shutdown evidence. '+$failure)
    }
}
