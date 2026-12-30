# Fixed Companion installation commands. Import after shared package/security/runtime
# and Companion runtime helpers. The caller owns package/ACL/IIS admission.
# No automatic retry, permission repair, service start or database adoption.
function Assert-CompanionReportMaintenanceState([string]$Root, [hashtable]$Enrollment, [ValidateSet('disabled','starting')][string]$ExpectedPhase='disabled') {
    # This operation is available only inside a fully enrolled gateway host.
    # Read all current package/ACL/IIS/SCM evidence again immediately before the
    # native child. A ready database alone cannot authorize maintenance.
    $record=Read-PilotJson (Join-Path $Root 'ownership.json')
    $owner=Read-CompanionInstalledOwner $record.address $record.packageIdentity
    if($owner.root -cne $Root -or $owner.ids.app -cne $Enrollment.app -or
        $owner.ids.database -cne $Enrollment.database -or $owner.ids.source -cne $Enrollment.source){
        throw 'Report maintenance host enrollment differs.'
    }
    $gateway=Read-CompanionGatewayEnrollment $owner
    $state=Read-CompanionGatewayStatus $owner $gateway
    if($gateway.phase -cne $ExpectedPhase -or $state.errors.Count -ne 0 -or
        -not $state.iis.stopped -or -not $state.iis.publicWithdrawn -or -not $state.iis.blockEffective -or
        $null -eq $state.stopped.app -or $null -eq $state.ready.database -or $null -ne $state.ready.app){
        throw 'Report maintenance requires a drained app, withdrawn IIS and the existing ready database.'
    }
}

function Assert-CompanionSetupState([string]$Root, [string]$Operation, [hashtable]$Enrollment) {
    if ($Operation -cnotin @('Prepare','Initialize','Enroll','PublishInitial','PrepareSource','PublishLibrary','PrepareAppBoot','PrepareDatabaseBoot','UpgradeReports','ReconcileReports','InstallUserAccess')) {
        throw 'Unknown fixed Companion preparation operation.'
    }
    if ($Operation -ceq 'Prepare') {
        if ($null -ne $Enrollment -and $Enrollment.Count) { throw 'Initial preparation cannot reuse enrollment.' }
    } else {
        # The database profile also admits the initial phase before backend
        # enrollment files exist. Native setup checks each operation's output.
        Assert-CompanionIdentities $Root 'database' $Enrollment
        if ($Operation -cin @('PrepareSource','PublishLibrary','UpgradeReports','ReconcileReports','InstallUserAccess')) { Assert-CompanionIdentities $Root 'app' $Enrollment }
    }
    foreach ($profile in @('app','database')) {
        if ($profile -ceq 'database' -and $Operation -cin @('Enroll','PublishInitial','PrepareAppBoot','UpgradeReports','ReconcileReports','InstallUserAccess')) {
            $null=Read-CompanionReady $Root 'database' $Enrollment ''
        } else {
            $service=Get-CompanionOwnedService $Root $profile
            # Source decoding neither connects to the database nor changes a
            # lifetime. An already-ready service can keep serving last-good data.
            if ($Operation -ceq 'PrepareSource' -and $null -ne $service -and $service.State -ceq 'Running') {
                $certificate=if ($profile -ceq 'app') { Read-PilotBackendEnrollment $Root $Enrollment.app 'companion' } else { '' }
                $null=Read-CompanionReady $Root $profile $Enrollment $certificate
                continue
            }
            if ($null -eq $service -or $service.State -cne 'Stopped' -or $service.StartMode -cne 'Disabled') {
                throw 'Companion preparation requires its owned services stopped and disabled.'
            }
        }
    }
    if($Operation -cin @('UpgradeReports','ReconcileReports')){Assert-CompanionReportMaintenanceState $Root $Enrollment}
    if($Operation -ceq 'InstallUserAccess'){Assert-CompanionReportMaintenanceState $Root $Enrollment 'starting'}
}

function Read-CompanionSetupCompletion([string]$Root, [string]$Operation, [string]$Request) {
    $ErrorActionPreference='Stop'
    if ($Operation -cnotin @('Prepare','Initialize','Enroll','PublishInitial','PrepareSource','PublishLibrary','PrepareAppBoot','PrepareDatabaseBoot','UpgradeReports','ReconcileReports','InstallUserAccess')) {
        throw 'Unknown fixed Companion preparation operation.'
    }
    Assert-PilotUuid $Request 'N'
    $directory=Join-Path $Root ('admin/operations/'+$Request)
    if ((Read-PilotText (Join-Path $directory 'setup.launch') 32) -cne 'companion-setup-1') {
        throw 'Companion preparation launch differs from its owned invocation.'
    }
    $result=Read-PilotRuntimeJson (Join-Path $directory 'setup.result.json')
    Assert-CompanionFields $result @('schema','requestId','operation','exitCode','jobEmpty','forcedStop','operationVerified','operationSha256','observedAtUtc')
    $observed=[DateTimeOffset]::MinValue
    if ($result.schema -cne 'companion-setup-result-1' -or $result.requestId -cne $Request -or $result.operation -cne $Operation -or
        $result.exitCode -isnot [int] -or $result.exitCode -ne 0 -or
        $result.jobEmpty -isnot [bool] -or -not $result.jobEmpty -or $result.forcedStop -isnot [bool] -or $result.forcedStop -or
        $result.operationVerified -isnot [bool] -or -not $result.operationVerified -or $result.observedAtUtc -isnot [string] -or
        $result.observedAtUtc -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z\z' -or
        -not [DateTimeOffset]::TryParse($result.observedAtUtc,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::None,[ref]$observed)) {
        throw 'Companion preparation completion differs from its owned invocation.'
    }
    if ($Operation -ceq 'Initialize') {
        if ($null -ne $result.operationSha256 -or (Test-Path -LiteralPath (Join-Path $directory 'operation.json')) -or
            (Read-PilotText (Join-Path $Root 'admin/initialize.launch') 32) -cne $Request) {
            throw 'Companion initialization differs from its create-only claim.'
        }
    } else {
        $path=Join-Path $directory 'operation.json'
        Assert-PilotSingleFile $path
        $null=Read-PilotText $path 16384
        if ($result.operationSha256 -isnot [string] -or $result.operationSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or
            (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne $result.operationSha256) {
            throw 'Companion preparation result differs from its native receipt.'
        }
    }
    return $result
}

function Invoke-CompanionSetup([string]$Root, [string]$Operation, [hashtable]$Enrollment, [string]$SetupSha256, [string]$SourceRequest='') {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Root
    Assert-CompanionSetupState $Root $Operation $Enrollment
    $executable=Join-Path $Root 'setup-host/Pcmrp.CompanionSetup.exe'
    Assert-PilotSingleFile $executable
    if ($SetupSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or (Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash -cne $SetupSha256) {
        throw 'Companion setup executable differs from the reviewed package.'
    }
    $request=[guid]::NewGuid().ToString('N')
    if ($SourceRequest) {
        if ($Operation -cne 'PrepareSource') { throw 'An acquisition request can only own source preparation.' }
        Assert-PilotUuid $SourceRequest 'N'
        if (Test-Path -LiteralPath (Join-Path $Root ('admin/operations/'+$SourceRequest))) { throw 'Source preparation already has retained work; do not repeat it.' }
        $request=$SourceRequest
    }
    $arguments='--root "'+$Root+'" --operation '+$Operation+' --request '+$request
    try {
        Invoke-PilotNativeOwner $executable $arguments $Root 80
        $result=Read-CompanionSetupCompletion $Root $Operation $request
        if ($Operation -cne 'Prepare') { Assert-CompanionIdentities $Root 'database' $Enrollment }
        return $result
    } catch {
        throw ('Companion '+$Operation+' request '+$request+' failed or is uncertain. Retain its evidence; do not retry automatically. '+$_.Exception.Message)
    }
}

function Register-CompanionService([string]$Root, [string]$Profile, [string]$ExecutableSha256) {
    Register-OwnedWindowsService $Root $Profile (Get-CompanionServiceProfile $Profile) 'companion-registration-intent-1' $ExecutableSha256
}

function Initialize-CompanionDatabase([string]$Root, [hashtable]$Enrollment, [string]$SetupSha256) {
    $ErrorActionPreference='Stop'
    Assert-CompanionSetupState $Root 'Initialize' $Enrollment
    $record=@{schema='companion-initialization-access-1';instanceId=$Enrollment.app;clusterId=$Enrollment.database;sourceInstanceId=$Enrollment.source}
    return Invoke-OwnedDatabaseInitialization $Root $record {
        Invoke-CompanionSetup $Root 'Initialize' $Enrollment $SetupSha256
    }
}
