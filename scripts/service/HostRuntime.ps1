# Companion SCM/receipt admission. Import after shared HostPackage/HostRuntime.
# No mutation on import or by these readers. The installer must separately
# establish protected paths and pin the enrollment; receipts are not ACL proof.
function Get-CompanionServiceProfile([string]$Profile) {
    if ($Profile -ceq 'app') {
        return @{name='PCMRPCompanion';executable='service\Pcmrp.CompanionService.exe';runtime='runtime';instanceDirectory='backend';schema='companion-supervisor-1';exitField='workerExitCode';startSeconds=50;stopSeconds=50}
    }
    if ($Profile -ceq 'database') {
        return @{name='PCMRPCompanionDatabase';executable='database-service\Pcmrp.CompanionDatabase.exe';runtime='database-runtime';instanceDirectory='database';schema='companion-database-supervisor-1';exitField='startExitCode';startSeconds=35;stopSeconds=45}
    }
    throw 'Unknown Companion service profile.'
}

function Get-CompanionOwnedService([string]$Root, [string]$Profile) {
    return Get-OwnedWindowsService $Root (Get-CompanionServiceProfile $Profile)
}

function Assert-CompanionIdentities([string]$Root, [string]$Profile, [hashtable]$Enrollment) {
    $ErrorActionPreference='Stop'
    if ($Enrollment.Count -ne 3 -or @($Enrollment.Keys | Where-Object { $_ -cnotin @('app','database','source') }).Count) {
        throw 'Expected the three selected Companion identities.'
    }
    $spec=Get-CompanionServiceProfile $Profile
    $paths=@{app=@('admin/service.id');database=@('admin/cluster.id');source=@('admin/source-instance.id')}
    $paths[$Profile]+=($spec.instanceDirectory+'/instance.id')
    if ($Profile -ceq 'app') { $paths.source+=@('backend/source-instance.id') }
    foreach ($key in $paths.Keys) {
        if ($Enrollment[$key] -isnot [string]) { throw 'Invalid Companion enrollment identity.' }
        Assert-PilotUuid $Enrollment[$key] 'D'
        foreach ($path in $paths[$key]) {
            if ((Read-PilotText (Join-Path $Root $path) 36) -cne $Enrollment[$key]) { throw 'Companion identity differs from selected enrollment.' }
        }
    }
    if (@($Enrollment.Values | Select-Object -Unique).Count -ne 3) { throw 'Companion identities must be distinct.' }
}

function Read-CompanionBoot([string]$Root, [string]$Profile, [hashtable]$Enrollment) {
    $spec=Get-CompanionServiceProfile $Profile
    Assert-CompanionIdentities $Root $Profile $Enrollment
    $runtime=Join-Path $Root $spec.runtime
    $boot=Read-PilotText (Join-Path $runtime 'boot.id') 32
    Assert-PilotUuid $boot 'N'
    if ((Read-PilotText (Join-Path $runtime 'supervisor.launch') 32) -cne $boot) { throw 'Companion launch differs from current boot.' }
    return $boot
}

function Assert-CompanionFields($Value, [string[]]$Names) {
    $actual=@($Value.PSObject.Properties.Name)
    if ($actual.Count -ne $Names.Count -or @($Names | Where-Object { $_ -cnotin $actual }).Count) {
        throw 'Unexpected Companion receipt fields.'
    }
}

function Read-CompanionSupervisor([string]$Root, [string]$Profile, [hashtable]$Enrollment, [string]$Boot, [bool]$Terminal) {
    $spec=Get-CompanionServiceProfile $Profile
    $value=Read-PilotRuntimeJson (Join-Path (Join-Path $Root $spec.runtime) 'supervisor.json')
    $fields=@('schema','instanceId','bootToken','phase','jobEmpty','forcedStop','observedAtUtc',$spec.exitField)
    if ($Profile -ceq 'app') { $fields+=@('sourceInstanceId') }
    Assert-CompanionFields $value $fields
    $exit=$value.($spec.exitField)
    $observed=[DateTimeOffset]::MinValue
    if ($value.schema -cne $spec.schema -or $value.instanceId -cne $Enrollment[$Profile] -or $value.bootToken -cne $Boot -or
        ($Profile -ceq 'app' -and $value.sourceInstanceId -cne $Enrollment.source) -or
        $value.jobEmpty -isnot [bool] -or $value.jobEmpty -ne $Terminal -or $value.forcedStop -isnot [bool] -or
        $value.observedAtUtc -isnot [string] -or $value.observedAtUtc -cnotmatch '\A\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z\z' -or
        -not [DateTimeOffset]::TryParse($value.observedAtUtc,[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::None,[ref]$observed)) {
        throw 'Companion supervisor differs from its enrolled lifetime.'
    }
    if ($Terminal) {
        if ($value.phase -cnotin @('stopped','startup_failed') -or
            ($null -ne $exit -and (($exit -isnot [int] -and $exit -isnot [long]) -or $exit -lt 0 -or $exit -gt 4294967295))) {
            throw 'Companion terminal cleanup is not verified.'
        }
    } elseif ($Profile -cne 'app' -or $value.phase -cne 'running' -or $value.forcedStop -or $null -ne $exit) {
        throw 'Companion application supervisor is not running.'
    }
    return $value
}

function Assert-CompanionSequence($Value, [bool]$AllowZero) {
    $parsed=0L
    $pattern=if ($AllowZero) { '\A(0|[1-9][0-9]{0,18})\z' } else { '\A[1-9][0-9]{0,18}\z' }
    if ($Value -isnot [string] -or $Value -cnotmatch $pattern -or
        -not [long]::TryParse($Value,[Globalization.NumberStyles]::None,[Globalization.CultureInfo]::InvariantCulture,[ref]$parsed)) {
        throw 'Invalid Companion generation sequence.'
    }
}

function Read-CompanionReady([string]$Root, [string]$Profile, [hashtable]$Enrollment, [string]$CertificateSha256) {
    $ErrorActionPreference='Stop'
    $spec=Get-CompanionServiceProfile $Profile
    $service=Get-CompanionOwnedService $Root $Profile
    if ($null -eq $service -or $service.State -cne 'Running' -or $service.StartMode -cne 'Manual') {
        throw 'Companion service is not running in its enrolled manual mode.'
    }
    $boot=Read-CompanionBoot $Root $Profile $Enrollment
    $runtime=Join-Path $Root $spec.runtime
    if ($Profile -ceq 'app') { $null=Read-CompanionSupervisor $Root $Profile $Enrollment $boot $false }
    elseif (Test-Path -LiteralPath (Join-Path $runtime 'supervisor.json')) { throw 'A terminal database boot cannot be ready.' }
    $ready=Read-PilotRuntimeJson (Join-Path $runtime 'ready.json')
    if ($Profile -ceq 'database') {
        Assert-CompanionFields $ready @('schema','instanceId','bootToken','port')
        if ($ready.schema -cne 'companion-database-ready-1' -or $ready.instanceId -cne $Enrollment.database -or
            $ready.bootToken -cne $boot -or $ready.port -isnot [int] -or $ready.port -ne 15434) { throw 'Companion database readiness differs.' }
    } else {
        Assert-CompanionFields $ready @('schema','contract','process_id','instance_id','source_instance_id','boot_id','endpoint','certificate_sha256','audience','generation_id','policy_revision','cursor','planning_as_of')
        if ($ready.schema -cne 'companion-runtime-1' -or $ready.contract -cne 'companion-v1' -or
            $ready.instance_id -cne $Enrollment.app -or $ready.source_instance_id -cne $Enrollment.source -or
            $ready.boot_id -cne ([guid]$boot).ToString('D') -or $ready.endpoint -cne 'https://127.0.0.1:18450/' -or
            $ready.process_id -isnot [int] -or $ready.process_id -le 0 -or
            $CertificateSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or $ready.certificate_sha256 -cne $CertificateSha256 -or
            $ready.generation_id -isnot [string] -or $ready.generation_id -cnotmatch '\A[a-f0-9]{64}\z') { throw 'Companion application readiness differs.' }
        Assert-CompanionSequence $ready.policy_revision $false
        Assert-CompanionSequence $ready.cursor $true
        $day=[DateTime]::MinValue
        if ($ready.planning_as_of -isnot [string] -or
            -not [DateTime]::TryParseExact($ready.planning_as_of,'yyyy-MM-dd',[Globalization.CultureInfo]::InvariantCulture,[Globalization.DateTimeStyles]::None,[ref]$day)) { throw 'Invalid Companion planning date.' }
        $audience='urn:pcmrp:companion:'+([guid]$Enrollment.app).ToString('N')
        if ($ready.audience -cne $audience -or (Read-PilotText (Join-Path $runtime 'audience.txt') 128) -cne $audience -or
            (Read-PilotText (Join-Path $Root 'site/audience.txt') 128) -cne $audience) { throw 'Companion audience differs from enrolled IIS audience.' }
    }
    return $ready
}

function Read-CompanionCleanup([string]$Root, [string]$Profile, [hashtable]$Enrollment) {
    $ErrorActionPreference='Stop'
    $service=Get-CompanionOwnedService $Root $Profile
    if ($null -eq $service -or $service.State -cne 'Stopped' -or $service.StartMode -cne 'Disabled') {
        throw 'Companion service is not stopped and disabled.'
    }
    $boot=Read-CompanionBoot $Root $Profile $Enrollment
    return Read-CompanionSupervisor $Root $Profile $Enrollment $boot $true
}
