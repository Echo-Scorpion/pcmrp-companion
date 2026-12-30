# Explicit admission after stopped installation. Import after HostGateway.
# Shutdown uses retained identity and each resource's ownership checks, so an
# expired certificate or changed payload cannot prevent independent containment.
function Read-CompanionGatewayEnrollment($Owner) {
    $directory=Join-Path $Owner.root 'admin/gateway'
    Assert-PilotPath $directory
    Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
    $path=Join-Path $directory 'ownership.json'
    Assert-PilotSingleFile $path
    Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
    return ConvertTo-CompanionGatewayEnrollment $Owner (Read-PilotJson $path)
}

function ConvertTo-CompanionGatewayEnrollment($Owner, $record) {
    # Also used for a verified update snapshot while the two installed package
    # pins may temporarily differ. The caller supplies its matching old owner.
    if ($record.schema -cne 'companion-gateway-install-1' -or $record.root -cne $Owner.root -or
        $record.token -cne $Owner.state.token -or $record.packageIdentity -cne $Owner.state.packageIdentity -or
        $record.instanceId -cne $Owner.ids.app -or $record.sourceInstanceId -cne $Owner.ids.source -or
        $record.address -cne $Owner.state.address -or $record.poolSid -cne $Owner.state.identities.pool -or
        $record.signingCertificate -cne $Owner.state.signingCertificate -or
        $record.signingKeyPath -cne $Owner.state.signingKeyPath -or
        $record.phase -cnotin @('disabled','starting','ready','disabling','failed') -or
        $record.publicCertificate -cnotmatch '\A[A-F0-9]{40}\z' -or
        $record.publicSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or
        $record.backendCertificate -cnotmatch '\A[A-F0-9]{64}\z') { throw 'Companion gateway enrollment differs.' }
    $null=Get-PilotFirewallClients $record 'companion'
    $gateway=@{}
    foreach ($property in $record.PSObject.Properties) { $gateway[$property.Name]=$property.Value }
    foreach ($key in 'capacityProfile','capacityPending') {
        if ($gateway.ContainsKey($key) -and ($gateway[$key] -isnot [string] -or $gateway[$key] -cnotin @('16-10','48-32'))) {
            throw 'Unknown enrolled Companion gateway capacity.'
        }
    }
    if ($gateway.ContainsKey('capacityPending') -and
        $gateway.capacityPending -ceq (Get-OwnedIisCapacity 'companion' $gateway.capacityProfile).name) {
        throw 'Invalid pending Companion gateway capacity change.'
    }
    $preparations=@{}
    if ($null -ne $record.preparations) {
        foreach ($property in $record.preparations.PSObject.Properties) {
            if ($property.Name -cnotin @('app','database')) { throw 'Unknown Companion gateway preparation.' }
            Assert-PilotUuid $property.Value 'N'
            $preparations[$property.Name]=$property.Value
        }
    }
    $gateway.preparations=$preparations
    return $gateway
}

# The shared IIS probes throw text, including native errors. Only their exact
# known integrity failures refine a category; the text never leaves this boundary.
function Get-CompanionIisFailureCategory([string]$Stage,[string]$Detail) {
    switch -CaseSensitive ($Detail) {
        'Existing IIS configuration changed.' { return 'iis-layout' }
        'Pilot IIS ownership differs from enrollment.' { return 'iis-site-or-binding' }
        'Pilot IIS certificate belongs to a different enrollment.' { return 'iis-tls-binding' }
        'Pilot public TLS binding differs from enrollment.' { return 'iis-tls-binding' }
        'Pilot pool identity differs from enrollment.' { return 'iis-pool-ownership' }
        'Pilot pool is shared with another site.' { return 'iis-pool-ownership' }
        'Ambiguous pilot firewall name.' { return 'firewall-policy' }
        'Pilot firewall ownership differs from enrollment.' { return 'firewall-policy' }
        'Pilot firewall persistent and effective policies differ.' { return 'firewall-policy' }
    }
    if ($Stage -ceq 'configuration') { return 'gateway-configuration' }
    return 'iis-state'
}

function Read-CompanionGatewayStatus($Owner, $Gateway) {
    $errors=[Collections.Generic.List[string]]::new()
    $iis=$null;$ready=@{};$stopped=@{}
    try { Assert-CompanionGatewayConfiguration $Owner $Gateway }
    catch { $errors.Add((Get-CompanionIisFailureCategory 'configuration' $_.Exception.Message)) }
    try { $iis=Read-PilotIisState $Owner.root $Gateway 'companion' }
    catch { $errors.Add((Get-CompanionIisFailureCategory 'iis' $_.Exception.Message)) }
    foreach ($profile in @('database','app')) {
        try {
            $service=Get-CompanionOwnedService $Owner.root $profile
            if ($null -ne $service -and $service.State -ceq 'Running') {
                $ready[$profile]=Read-CompanionReady $Owner.root $profile $Owner.ids $Gateway.backendCertificate
            } else {
                $preparation=$Gateway.preparations[$profile]
                if (-not $preparation) { $preparation=$Owner.state.preparations.$profile }
                $stopped[$profile]=Read-CompanionStoppedState $Owner.root $profile $Owner.ids $preparation
            }
        } catch { $errors.Add($profile+'-readiness') }
    }
    return @{
        phase=$Gateway.phase;readyVerified=($errors.Count -eq 0 -and $ready.Count -eq 2 -and
            $iis.siteState -ceq 'Started' -and $iis.poolState -ceq 'Started' -and $iis.publicAdmitted -and $iis.blockEffective);
        disabledVerified=($errors.Count -eq 0 -and $stopped.Count -eq 2 -and
            $iis.stopped -and $iis.publicWithdrawn -and $iis.blockEffective);
        iis=$iis;ready=$ready;stopped=$stopped;errors=$errors.ToArray();
        endpoint=('https://'+$Gateway.address+':18449');certificateSha256=$Gateway.publicSha256;
        instanceId=$Owner.ids.app;sourceInstanceId=$Owner.ids.source
    }
}

# The administrative caller holds the gateway operation lock throughout.
function Set-CompanionGatewayCapacity($Owner,$Gateway,[ValidateSet('16-10','48-32')][string]$Target) {
    $ErrorActionPreference='Stop'
    if ($Gateway.phase -cne 'disabled') { throw 'Disable the Companion gateway before changing capacity.' }
    $directory=Join-Path $Owner.root 'admin/gateway'
    $saved=Get-OwnedIisCapacity 'companion' $Gateway.capacityProfile
    $wanted=Get-OwnedIisCapacity 'companion' $Target
    # If a previous attempt stopped between its two commits, the actual pair
    # must match either the retained source or the recorded destination.
    $iis=Read-PilotIisState $Owner.root $Gateway 'companion'
    $observed=[string]$iis.maxConnections+'-'+[string]$iis.queueLength
    if ($observed -cne $saved.name -and $observed -cne $Gateway.capacityPending) {
        throw 'IIS capacity differs from the retained Companion enrollment.'
    }
    $current=$Gateway.Clone()
    $current.Remove('capacityPending')
    $current.capacityProfile=$observed
    if (-not (Read-CompanionGatewayStatus $Owner $current).disabledVerified) {
        throw 'Verify both stopped services and withdrawn Companion gateway before changing capacity.'
    }
    if ($observed -ceq $Target -and !$Gateway.capacityPending) {
        return @{verified=$true;changed=$false;maxConnections=$wanted.maxConnections;queueLength=$wanted.queueLength}
    }
    if (!$Gateway.capacityPending) {
        $intent=$Gateway.Clone()
        $intent.capacityPending=$Target
        Save-OwnedHostState $directory $intent
    }
    if ($observed -cne $Target) {
        $manager=New-PilotIisManager
        try {
            Assert-PilotIisConfiguration $manager $Owner.root $current 'companion'
            $name=(Get-OwnedGatewayProfile 'companion').name
            $site=$manager.Sites[$name]
            $pool=$manager.ApplicationPools[$name]
            if ($site.State -ne 'Stopped' -or $pool.State -ne 'Stopped') {
                throw 'The enrolled Companion site and pool must both be stopped.'
            }
            $site.Limits.MaxConnections=$wanted.maxConnections
            $pool.QueueLength=$wanted.queueLength
            $manager.CommitChanges()
        } finally { $manager.Dispose() }
    }
    $current.capacityProfile=$Target
    if (-not (Read-CompanionGatewayStatus $Owner $current).disabledVerified) {
        throw 'The stopped Companion gateway did not verify at the requested capacity.'
    }
    # Preserve the original serialized enrollment on rollback. Source-schedule
    # rebinds compare gateway ownership against the verified worker journal.
    if ($Target -ceq '16-10') { $current.Remove('capacityProfile') }
    Save-OwnedHostState $directory $current
    $retained=Read-CompanionGatewayEnrollment $Owner
    if ((Get-OwnedIisCapacity 'companion' $retained.capacityProfile).name -cne $Target -or $retained.capacityPending) {
        throw 'Companion capacity enrollment readback failed.'
    }
    return @{verified=$true;changed=$true;maxConnections=$wanted.maxConnections;queueLength=$wanted.queueLength}
}

function Add-CompanionGatewayClient($Owner, $Gateway, [string]$ClientAddress) {
    Assert-PilotIpv4 $ClientAddress
    $next=$Gateway.Clone()
    if ($ClientAddress -cnotin @($Gateway.client)) { $next.client=@($Gateway.client)+$ClientAddress }
    return Set-CompanionGatewayAdmission $Owner $Gateway $next
}

function Set-CompanionGatewayStaffNetworks($Owner,$Gateway,[string[]]$StaffNetworks) {
    foreach ($network in $StaffNetworks) { $null=Read-CompanionStaffNetwork $network }
    $next=$Gateway.Clone()
    $next.staffNetworks=@($StaffNetworks | Sort-Object -Unique)
    return Set-CompanionGatewayAdmission $Owner $Gateway $next
}

function Get-CompanionAdmissionIdentity($Gateway) {
    return (@($Gateway.client) -join ',')+'|'+(@($Gateway.staffNetworks) -join ',')
}

function Set-CompanionGatewayAdmission($Owner,$Gateway,$Next) {
    $ErrorActionPreference='Stop'
    $clients=@(Get-PilotFirewallClients $Gateway 'companion')
    $nextClients=@(Get-PilotFirewallClients $next 'companion')
    if ($Gateway.phase -cne 'ready' -or -not (Read-CompanionGatewayStatus $Owner $Gateway).readyVerified) {
        throw 'A verified ready Companion gateway is required to update staff admission.'
    }
    if ((Get-CompanionAdmissionIdentity $Gateway) -ceq (Get-CompanionAdmissionIdentity $next)) { return @{added=$false;clients=$clients} }
    $directory=Join-Path $Owner.root 'admin/gateway'
    $profile=Get-OwnedGatewayProfile 'companion'
    $allow=$profile.name+'-Allow'
    $block=$profile.name+'-BlockOthers'
    try {
        # Explicit blocks override allows. Add the exact allow before shrinking
        # the complement so existing workstations keep their connection.
        Set-NetFirewallRule -Name $allow -PolicyStore PersistentStore -RemoteAddress $nextClients -ErrorAction Stop | Out-Null
        Set-NetFirewallRule -Name $block -PolicyStore PersistentStore -RemoteAddress @(Get-PilotOtherAddresses $nextClients) -ErrorAction Stop | Out-Null
        if (-not (Read-CompanionGatewayStatus $Owner $next).readyVerified) {
            throw 'The new workstation policy could not be verified.'
        }
        Save-OwnedHostState $directory $next
        $retained=Read-CompanionGatewayEnrollment $Owner
        if ((Get-CompanionAdmissionIdentity $retained) -cne (Get-CompanionAdmissionIdentity $next)) {
            throw 'The saved workstation policy differs from the verified policy.'
        }
        return @{added=$true;clients=$nextClients}
    } catch {
        $failure=$_.Exception.Message
        $rollbackErrors=[Collections.Generic.List[string]]::new()
        try { Set-NetFirewallRule -Name $block -PolicyStore PersistentStore -RemoteAddress @(Get-PilotOtherAddresses $clients) -ErrorAction Stop | Out-Null }
        catch { $rollbackErrors.Add('block: '+$_.Exception.Message) }
        try { Set-NetFirewallRule -Name $allow -PolicyStore PersistentStore -RemoteAddress $clients -ErrorAction Stop | Out-Null }
        catch { $rollbackErrors.Add('allow: '+$_.Exception.Message) }
        try {
            $retained=Read-CompanionGatewayEnrollment $Owner
            if ((Get-CompanionAdmissionIdentity $retained) -cne (Get-CompanionAdmissionIdentity $Gateway)) {
                Save-OwnedHostState $directory $Gateway
            }
            if (-not (Read-CompanionGatewayStatus $Owner $Gateway).readyVerified) { throw 'Original workstation policy differs.' }
        } catch { $rollbackErrors.Add('readback: '+$_.Exception.Message) }
        if ($rollbackErrors.Count) { throw ('Workstation admission and rollback need inspection. '+$failure+' '+($rollbackErrors -join ' | ')) }
        throw ('Workstation admission failed and the original policy was verified. '+$failure)
    }
}

function Disable-CompanionGateway($Owner, $Gateway) {
    $errors=[Collections.Generic.List[string]]::new()
    $directory=Join-Path $Owner.root 'admin/gateway'
    $Gateway.phase='disabling'
    try { Save-OwnedHostState $directory $Gateway }
    catch { $errors.Add('state: '+$_.Exception.Message) }
    try { foreach ($failure in @(Disable-PilotIis $Owner.root $Gateway 'companion')) { $errors.Add('IIS: '+$failure) } }
    catch { $errors.Add('IIS: '+$_.Exception.Message) }
    $preparations=@{}
    foreach ($profile in @('app','database')) {
        $preparations[$profile]=$Gateway.preparations[$profile]
        if (-not $preparations[$profile]) { $preparations[$profile]=$Owner.state.preparations.$profile }
    }
    try { $runtime=Disable-CompanionRuntime $Owner.root $Owner.ids $preparations }
    catch { $runtime=@{verified=$false;errors=@($_.Exception.Message)} }
    $iis=$null
    try {
        $watch=[Diagnostics.Stopwatch]::StartNew()
        do {
            $iis=Read-PilotIisState $Owner.root $Gateway 'companion'
            if ($iis.stopped -and $iis.publicWithdrawn -and $iis.blockEffective) { break }
            Start-Sleep -Milliseconds 250
        } while ($watch.Elapsed.TotalSeconds -lt 10)
    } catch { $errors.Add('IIS readback: '+$_.Exception.Message) }
    $verified=($errors.Count -eq 0 -and $runtime.verified -and $iis.stopped -and $iis.publicWithdrawn -and $iis.blockEffective)
    $Gateway.phase=if ($verified) { 'disabled' } else { 'failed' }
    $Gateway.cleanup=@{verified=$verified;runtime=$runtime;iis=$iis;errors=$errors.ToArray()}
    try { Save-OwnedHostState $directory $Gateway }
    catch {
        $Gateway.phase='failed';$Gateway.cleanup.verified=$false
        $errors.Add('state: '+$_.Exception.Message);$Gateway.cleanup.errors=$errors.ToArray()
    }
    return $Gateway.cleanup
}

function Start-CompanionGateway($Owner, $Gateway, [switch]$InstallUserAccess) {
    $ErrorActionPreference='Stop'
    if ($Gateway.phase -cne 'disabled') { throw 'Explicit verified Disable is required before starting retained gateway work.' }
    Assert-CompanionGatewayConfiguration $Owner $Gateway
    $before=Read-CompanionGatewayStatus $Owner $Gateway
    if (-not $before.disabledVerified) { throw 'Companion gateway is not verified disabled.' }
    $setup=Get-PilotEntryHash $Owner.manifest 'setup-host/Pcmrp.CompanionSetup.exe'
    $directory=Join-Path $Owner.root 'admin/gateway'
    # Keep verified unused requests until replaced, including if the first
    # starting-state write fails and shutdown must attest an unlaunched boot.
    $Gateway.phase='starting';$Gateway.cleanup=$null
    try {
        Save-OwnedHostState $directory $Gateway
        foreach ($profile in @('database','app')) {
            $stopped=$before.stopped[$profile]
            if ($null -ne $stopped -and $stopped.kind -ceq 'prepared-unused') {
                $request=$stopped.preparationRequest
                $null=Read-CompanionUnusedBoot $Owner.root $profile $Owner.ids $request
            } else {
                $operation=if ($profile -ceq 'database') { 'PrepareDatabaseBoot' } else { 'PrepareAppBoot' }
                $prepared=Invoke-CompanionSetup $Owner.root $operation $Owner.ids $setup
                $request=$prepared.requestId
            }
            $Gateway.preparations[$profile]=$request
            Save-OwnedHostState $directory $Gateway
            Set-PilotTreeAccess $Owner.root (Get-CompanionServiceProfile $profile).runtime $Owner.plan
            $null=Start-CompanionPrivateService $Owner.root $profile $Owner.ids $request $Gateway.backendCertificate
            if ($InstallUserAccess -and $profile -ceq 'database') {
                $null=Invoke-CompanionSetup $Owner.root 'InstallUserAccess' $Owner.ids $setup
            }
        }
        # Repeat readiness immediately before opening ingress; saved old ready
        # files alone cannot admit a stopped or replacement service.
        foreach ($profile in @('database','app')) {
            $null=Read-CompanionReady $Owner.root $profile $Owner.ids $Gateway.backendCertificate
        }
        if ($InstallUserAccess) { Set-CompanionEmployeeLocation $Owner.root $Gateway $true }
        Start-PilotIis $Owner.root $Gateway 'companion'
        $after=Read-CompanionGatewayStatus $Owner $Gateway
        if (-not $after.readyVerified) { throw 'Companion gateway did not reach verified readiness.' }
        $Gateway.phase='ready'
        Save-OwnedHostState $directory $Gateway
        $after.phase='ready'
        return $after
    } catch {
        $failure=$_.Exception.Message
        $cleanup=Disable-CompanionGateway $Owner $Gateway
        throw ('Companion activation failed; containment verified: '+$cleanup.verified+'. '+$failure)
    }
}
