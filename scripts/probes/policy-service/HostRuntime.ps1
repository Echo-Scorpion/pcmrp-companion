# Fixed runtime ownership and evidence checks. Importing this file has no effect.
function Get-PilotServiceProfile([string]$Profile) {
    if ($Profile -ceq 'app') {
        return @{name='PCMRPPolicyPilot';executable='service\Pcmrp.PilotService.exe';runtime='runtime';instanceDirectory='backend';schema='pilot-supervisor-1';exitField='workerExitCode';stopSeconds=50}
    }
    if ($Profile -ceq 'database') {
        return @{name='PCMRPPolicyDatabase';executable='database-service\Pcmrp.PilotDatabase.exe';runtime='database-runtime';instanceDirectory='database';schema='pilot-database-supervisor-1';exitField='startExitCode';stopSeconds=45}
    }
    throw 'Unknown pilot service profile.'
}

function Read-PilotText([string]$Path, [int]$Limit) {
    $ErrorActionPreference='Stop'
    if ($Limit -lt 1 -or $Limit -gt 65536) { throw 'Invalid pilot metadata bound.' }
    Assert-PilotPath $Path
    $stream=[IO.FileStream]::new($Path,[IO.FileMode]::Open,[IO.FileAccess]::Read,([IO.FileShare]::ReadWrite -bor [IO.FileShare]::Delete))
    try {
        $bytes=[byte[]]::new($Limit+1)
        $count=0
        while ($count -lt $bytes.Length -and ($received=$stream.Read($bytes,$count,$bytes.Length-$count)) -gt 0) { $count+=$received }
        if ($count -le 0 -or $count -gt $Limit) { throw 'Invalid pilot metadata size.' }
        return [Text.UTF8Encoding]::new($false,$true).GetString($bytes,0,$count)
    } finally { $stream.Dispose() }
}

function Assert-PilotUuid([string]$Value, [string]$Format) {
    $parsed=[guid]::Empty
    if ($Format -cnotin @('N','D') -or -not [guid]::TryParseExact($Value,$Format,[ref]$parsed) -or
        $parsed -eq [guid]::Empty -or $parsed.ToString($Format) -cne $Value) { throw 'Invalid pilot lifetime identity.' }
}

function Get-PilotUptime {
    if (-not ('Pcmrp.PilotSetup.Uptime' -as [type])) {
        Add-Type -TypeDefinition @'
namespace Pcmrp.PilotSetup {
    public static class Uptime {
        [System.Runtime.InteropServices.DllImport("kernel32.dll")]
        public static extern ulong GetTickCount64();
    }
}
'@ -ErrorAction Stop
    }
    return [long][Pcmrp.PilotSetup.Uptime]::GetTickCount64()
}

function Assert-PilotDeadline([object]$Deadline, [long]$Now, [long]$Reserve = 0) {
    # Uptime is shared by both native services and does not jump with UTC.
    if (($Deadline -isnot [int] -and $Deadline -isnot [long]) -or $Now -lt 0 -or
        $Deadline -le $Now -or $Deadline-$Now -gt 1800000 -or $Deadline-$Now -le $Reserve) {
        throw 'Pilot session deadline is expired or outside its finite lifetime.'
    }
}

function Read-PilotAppDeadline([string]$Root, [string]$Instance, [string]$Boot, [long]$StartupMilliseconds = 0) {
    Assert-PilotUuid $Instance 'D'; Assert-PilotUuid $Boot 'N'
    $fields=(Read-PilotText (Join-Path $Root 'runtime/deadline.txt') 256).Split([char]10)
    if ($fields.Count -ne 5 -or $fields[0] -cne 'pilot-app-deadline-1' -or
        $fields[1] -cne $Instance -or $fields[2] -cne $Boot) { throw 'Pilot deadline differs from its prepared boot.' }
    Assert-PilotUuid $fields[3] 'N'
    if ($fields[3] -cne (Read-PilotText (Join-Path $Root 'database-runtime/boot.id') 32)) { throw 'Pilot deadline database boot differs.' }
    $deadline=0L
    if (-not [long]::TryParse($fields[4],[Globalization.NumberStyles]::None,[Globalization.CultureInfo]::InvariantCulture,[ref]$deadline) -or
        $deadline.ToString([Globalization.CultureInfo]::InvariantCulture) -cne $fields[4]) { throw 'Invalid pilot deadline value.' }
    # Ninety seconds covers the app's 40-second graceful drain, bounded forced
    # cleanup, SCM polling and margin before PostgreSQL's independent stop.
    Assert-PilotDeadline $deadline (Get-PilotUptime) (90000+$StartupMilliseconds)
    return $deadline
}

function Write-PilotAppDeadline([string]$Root, [string]$Instance) {
    $ready=Read-PilotReady $Root 'database' $Instance ''
    $boot=Read-PilotText (Join-Path $Root 'runtime/boot.id') 32
    Assert-PilotUuid $boot 'N'
    Assert-PilotDeadline $ready.deadlineTick (Get-PilotUptime) 110000
    $text=@('pilot-app-deadline-1',$Instance,$boot,$ready.bootToken,$ready.deadlineTick.ToString([Globalization.CultureInfo]::InvariantCulture)) -join "`n"
    $bytes=[Text.Encoding]::ASCII.GetBytes($text)
    $stream=[IO.MemoryStream]::new($bytes,$false)
    try { Copy-PilotStream $stream (Join-Path $Root 'runtime/deadline.txt') $bytes.Length }
    finally { $stream.Dispose() }
    $null=Read-PilotAppDeadline $Root $Instance $boot 20000
}

function Read-PilotRuntimeJson([string]$Path) {
    $ErrorActionPreference='Stop'
    return ConvertFrom-PilotRuntimeJson (Read-PilotText $Path 16384)
}

function ConvertFrom-PilotRuntimeJson([string]$Text) {
    $ErrorActionPreference='Stop'
    if ([Text.Encoding]::UTF8.GetByteCount($Text) -gt 16384) { throw 'Invalid pilot metadata size.' }
    # Native readiness/terminal records contain only scalar values and literal
    # ASCII field names. Validate that narrow format before ConvertFrom-Json,
    # which otherwise silently keeps the last duplicate field on Windows 5.1.
    $scalar='(?:"(?:[^"\\\x00-\x1f]|\\(?:["\\/bfnrt]|u[0-9a-fA-F]{4}))*"|true|false|null|-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?(?:[eE][+-]?[0-9]+)?)'
    $field='\s*"(?<field>[A-Za-z_][A-Za-z0-9_]*)"\s*:\s*'+$scalar+'\s*'
    $match=[regex]::Match($text,('\A\s*\{'+$field+'(?:,'+$field+')*\}\s*\z'),[Text.RegularExpressions.RegexOptions]::CultureInvariant,[TimeSpan]::FromSeconds(1))
    if (-not $match.Success) { throw 'Invalid pilot metadata fields.' }
    $names=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    foreach ($fieldName in $match.Groups['field'].Captures) {
        if (-not $names.Add($fieldName.Value)) { throw 'Duplicate pilot metadata fields.' }
    }
    return $text | ConvertFrom-Json
}

function New-PilotServiceController([string]$Name) {
    # A fresh Windows PowerShell 5.1 process has not loaded this assembly.
    # Do not rely on Get-Service or the test runner loading it incidentally.
    Add-Type -AssemblyName System.ServiceProcess -ErrorAction Stop
    return [ServiceProcess.ServiceController]::new($Name)
}

function Get-OwnedWindowsService([string]$Root, [hashtable]$Spec) {
    $ErrorActionPreference='Stop'
    Assert-PilotLocalPath $Root
    # Spec comes only from a fixed in-repository profile, never a user argument.
    $service=Get-CimInstance Win32_Service -Filter ("Name='"+$Spec.name+"'") -ErrorAction Stop
    if ($null -ne $service -and ($service.Name -cne $Spec.name -or
        $service.PathName -cne ('"'+(Join-Path $Root $Spec.executable)+'"') -or
        $service.StartName -ine ('NT SERVICE\'+$Spec.name))) { throw 'Windows service ownership differs from enrollment.' }
    return $service
}

function Get-PilotOwnedService([string]$Root, [string]$Profile) {
    return Get-OwnedWindowsService $Root (Get-PilotServiceProfile $Profile)
}

function Read-PilotBoot([string]$Root, [string]$Profile, [string]$Instance) {
    Assert-PilotUuid $Instance 'D'
    $spec=Get-PilotServiceProfile $Profile
    foreach ($path in @('admin/cluster.id',($spec.instanceDirectory+'/instance.id'))) {
        if ((Read-PilotText (Join-Path $Root $path) 36) -cne $Instance) { throw 'Pilot service instance differs from enrollment.' }
    }
    $runtime=Join-Path $Root $spec.runtime
    $boot=Read-PilotText (Join-Path $runtime 'boot.id') 32
    Assert-PilotUuid $boot 'N'
    if ((Read-PilotText (Join-Path $runtime 'supervisor.launch') 32) -cne $boot) { throw 'Pilot launch differs from its current boot.' }
    return $boot
}

function Read-PilotReady([string]$Root, [string]$Profile, [string]$Instance, [string]$CertificateSha256) {
    $ErrorActionPreference='Stop'
    $spec=Get-PilotServiceProfile $Profile
    $service=Get-PilotOwnedService $Root $Profile
    if ($null -eq $service -or $service.State -ne 'Running' -or $service.StartMode -ne 'Manual') { throw 'Pilot service is not running in its enrolled manual mode.' }
    $boot=Read-PilotBoot $Root $Profile $Instance
    $runtime=Join-Path $Root $spec.runtime
    $supervisorPath=Join-Path $runtime 'supervisor.json'
    if ($Profile -eq 'app') {
        # The app supervisor publishes a running record before SCM startup
        # completes, then replaces it with terminal evidence during shutdown.
        $supervisor=Read-PilotRuntimeJson $supervisorPath
        if (@($supervisor.PSObject.Properties).Count -ne 9 -or
            $supervisor.PSObject.Properties.Name -cnotcontains 'workerExitCode' -or
            $supervisor.schema -cne 'pilot-supervisor-1' -or
            $supervisor.synthetic -isnot [bool] -or -not $supervisor.synthetic -or
            $supervisor.instanceId -cne $Instance -or $supervisor.bootToken -cne $boot -or
            $supervisor.phase -cne 'running' -or
            $supervisor.jobEmpty -isnot [bool] -or $supervisor.jobEmpty -or
            $supervisor.forcedStop -isnot [bool] -or $supervisor.forcedStop -or
            $null -ne $supervisor.workerExitCode -or
            $supervisor.observedAtUtc -isnot [string] -or
            $supervisor.observedAtUtc -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$') {
            throw 'Application supervisor is not running in its enrolled lifetime.'
        }
    } elseif (Test-Path -LiteralPath $supervisorPath) { throw 'A stopped database boot cannot be admitted as ready.' }
    $ready=Read-PilotRuntimeJson (Join-Path $runtime 'ready.json')
    if ($ready.synthetic -isnot [bool] -or -not $ready.synthetic) { throw 'Invalid pilot readiness.' }
    if ($Profile -eq 'database') {
        if (@($ready.PSObject.Properties).Count -ne 6 -or $ready.schema -cne 'pilot-database-ready-2' -or
            $ready.instanceId -cne $Instance -or $ready.bootToken -cne $boot -or $ready.port -isnot [int] -or $ready.port -ne 18447) {
            throw 'Database readiness differs from enrollment.'
        }
        Assert-PilotDeadline $ready.deadlineTick (Get-PilotUptime)
    } else {
        if (@($ready.PSObject.Properties).Count -ne 8 -or $ready.schema -cne 'pilot-runtime-1' -or
            $ready.instance_id -cne $Instance -or $ready.boot_id -cne ([guid]$boot).ToString('D') -or
            $ready.endpoint -cne 'https://127.0.0.1:18446/' -or $ready.process_id -isnot [int] -or $ready.process_id -le 0 -or
            $CertificateSha256 -cnotmatch '^[A-F0-9]{64}$' -or $ready.certificate_sha256 -cne $CertificateSha256) {
            throw 'Application readiness differs from enrollment.'
        }
        $audience='urn:pcmrp:policy:'+([guid]$Instance).ToString('N')
        if ($ready.audience -cne $audience -or (Read-PilotText (Join-Path $runtime 'audience.txt') 128) -cne $audience -or
            (Read-PilotText (Join-Path $Root 'site/audience.txt') 128) -cne $audience) { throw 'Application audience differs from enrolled IIS audience.' }
        $null=Read-PilotAppDeadline $Root $Instance $boot
    }
    return $ready
}

function Read-PilotCleanup([string]$Root, [string]$Profile, [string]$Instance) {
    $ErrorActionPreference='Stop'
    $spec=Get-PilotServiceProfile $Profile
    $service=Get-PilotOwnedService $Root $Profile
    if ($null -eq $service -or $service.State -ne 'Stopped' -or $service.StartMode -ne 'Disabled') { throw 'Pilot service is not stopped and disabled.' }
    $boot=Read-PilotBoot $Root $Profile $Instance
    $terminal=Read-PilotRuntimeJson (Join-Path (Join-Path $Root $spec.runtime) 'supervisor.json')
    $exit=$terminal.($spec.exitField)
    if (@($terminal.PSObject.Properties).Count -ne 9 -or $terminal.PSObject.Properties.Name -cnotcontains $spec.exitField -or $terminal.schema -cne $spec.schema -or
        $terminal.synthetic -isnot [bool] -or -not $terminal.synthetic -or $terminal.instanceId -cne $Instance -or
        $terminal.bootToken -cne $boot -or $terminal.phase -cnotin @('stopped','startup_failed') -or
        $terminal.jobEmpty -isnot [bool] -or -not $terminal.jobEmpty -or $terminal.forcedStop -isnot [bool] -or
        ($null -ne $exit -and (($exit -isnot [int] -and $exit -isnot [long]) -or $exit -lt 0 -or $exit -gt 4294967295)) -or
        $terminal.observedAtUtc -isnot [string] -or $terminal.observedAtUtc -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$') {
        throw 'Pilot terminal cleanup differs from its enrolled lifetime.'
    }
    return $terminal
}

function Read-PilotStoppedState([string]$Root, [string]$Profile, [string]$Instance) {
    $ErrorActionPreference='Stop'
    $spec=Get-PilotServiceProfile $Profile
    $runtime=Join-Path $Root $spec.runtime
    if (Test-Path -LiteralPath (Join-Path $runtime 'boot.id')) { return @{kind='terminal';terminal=(Read-PilotCleanup $Root $Profile $Instance)} }
    # A newly installed service has no process lifetime to attest. This branch
    # is available only before any administrator-retained start intent or boot.
    Assert-PilotUuid $Instance 'D'
    foreach ($path in @('admin/cluster.id',($spec.instanceDirectory+'/instance.id'))) {
        if ((Read-PilotText (Join-Path $Root $path) 36) -cne $Instance) { throw 'Never-started instance differs from enrollment.' }
    }
    $service=Get-PilotOwnedService $Root $Profile
    if ($null -eq $service -or $service.State -ne 'Stopped' -or $service.StartMode -ne 'Disabled') { throw 'Never-started service is not stopped and disabled.' }
    $intents=Join-Path $Root 'admin/start-intents'
    if (Test-Path -LiteralPath $intents) {
        Assert-PilotPath $intents
        if (@(Get-ChildItem -LiteralPath $intents -Force -ErrorAction Stop | Where-Object Name -like ($Profile+'-*.json')).Count) {
            throw 'Prior pilot start intent requires terminal evidence.'
        }
    }
    Assert-PilotPath $runtime
    foreach ($item in Get-ChildItem -LiteralPath $runtime -Force -ErrorAction Stop) {
        Assert-PilotPath $item.FullName
        if (-not $item.PSIsContainer -or $item.Name -cnotin @('temp','reports') -or
            @(Get-ChildItem -LiteralPath $item.FullName -Force -ErrorAction Stop).Count) { throw 'Never-started runtime contains unexplained evidence.' }
    }
    return @{kind='never-started';instanceId=$Instance}
}

function Disable-OwnedService([hashtable]$Spec, $Service, [int]$StopSeconds) {
    # Called only after a fixed profile has passed exact SCM ownership checks.
    # The profile-specific caller must still verify native cleanup evidence.
    $ErrorActionPreference='Stop'
    $errors=[Collections.Generic.List[object]]::new()
    try { Set-Service -Name $Spec.name -StartupType Disabled -ErrorAction Stop }
    catch { $errors.Add(@{stage='disable';message=$_.Exception.Message}) }
    try {
        if ($Service.State -ne 'Stopped') {
            $controller=New-PilotServiceController $Spec.name
            try {
                # No Force: dependent services remain outside this authority.
                Stop-Service -Name $Spec.name -NoWait -ErrorAction Stop
                $controller.WaitForStatus([ServiceProcess.ServiceControllerStatus]::Stopped,[TimeSpan]::FromSeconds($StopSeconds))
            } finally { $controller.Dispose() }
        }
    } catch { $errors.Add(@{stage='stop';message=$_.Exception.Message}) }
    return $errors.ToArray()
}

function Disable-PilotRuntime([string]$Root, [string]$Instance, [string[]]$Profiles = @('app','database')) {
    $ErrorActionPreference='Stop'
    if (($Profiles -join ',') -cnotin @('app,database','database')) { throw 'Invalid pilot containment sequence.' }
    $errors=[Collections.Generic.List[object]]::new()
    $receipts=@{}
    foreach ($profile in $Profiles) {
        $spec=Get-PilotServiceProfile $profile
        try {
            $service=Get-PilotOwnedService $Root $profile
            if ($null -eq $service) { throw 'Owned pilot service is missing.' }
        } catch { $errors.Add(@{profile=$profile;stage='ownership';message=$_.Exception.Message}); continue }
        foreach ($failure in @(Disable-OwnedService $spec $service $spec.stopSeconds)) {
            $errors.Add(@{profile=$profile;stage=$failure.stage;message=$failure.message})
        }
        try { $receipts[$profile]=Read-PilotStoppedState $Root $profile $Instance }
        catch { $errors.Add(@{profile=$profile;stage='evidence';message=$_.Exception.Message}) }
    }
    return @{verified=($errors.Count -eq 0 -and $receipts.Count -eq $Profiles.Count);receipts=$receipts;errors=$errors.ToArray()}
}

function Assert-PilotUnusedDatabaseIntent([string]$Root, [string]$Instance, [string]$Boot) {
    $ErrorActionPreference='Stop'
    Assert-PilotUuid $Instance 'D'; Assert-PilotUuid $Boot 'N'
    $service=Get-PilotOwnedService $Root 'database'
    if ($null -eq $service -or $service.State -ne 'Stopped' -or $service.StartMode -ne 'Disabled' -or
        $service.ProcessId -ne 0 -or $service.ExitCode -ne 1077 -or $service.ServiceSpecificExitCode -ne 0) {
        throw 'Initial database resume requires the never-started disabled service.'
    }
    foreach ($name in @('admin/cluster.id','database/instance.id')) {
        if ((Read-PilotText (Join-Path $Root $name) 36) -cne $Instance) { throw 'Initial database instance differs.' }
    }
    $runtime=Join-Path $Root 'database-runtime'
    if ((Read-PilotText (Join-Path $runtime 'boot.id') 32) -cne $Boot) { throw 'Initial database boot differs.' }
    foreach ($item in Get-ChildItem -LiteralPath $runtime -Force -ErrorAction Stop) {
        Assert-PilotPath $item.FullName
        if ($item.Name -ceq 'boot.id' -and -not $item.PSIsContainer) { continue }
        if ($item.Name -cne 'temp' -or -not $item.PSIsContainer -or @(Get-ChildItem -LiteralPath $item.FullName -Force -ErrorAction Stop).Count) {
            throw 'Initial database runtime has prior or unexplained evidence.'
        }
    }
    $directory=Join-Path $Root 'admin/start-intents'
    Assert-PilotPath $directory
    Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
    $items=@(Get-ChildItem -LiteralPath $directory -Force -ErrorAction Stop)
    if ($items.Count -ne 1 -or $items[0].PSIsContainer -or $items[0].Name -cne ('database-'+$Boot+'.json')) { throw 'Initial database start history differs.' }
    Assert-PilotSingleFile $items[0].FullName
    Assert-PilotDescriptor (Get-Acl -LiteralPath $items[0].FullName) $false @{} $true $true
    $intent=Read-PilotRuntimeJson $items[0].FullName
    if (@($intent.PSObject.Properties).Count -ne 4 -or $intent.schema -cne 'pilot-start-intent-1' -or
        $intent.profile -cne 'database' -or $intent.instanceId -cne $Instance -or $intent.bootToken -cne $Boot) { throw 'Initial database start intent differs.' }
}

function Start-PilotPrivateService([string]$Root, [string]$Profile, [string]$Instance, [string]$CertificateSha256, [string]$ResumeInitialBoot = '') {
    $ErrorActionPreference='Stop'
    $spec=Get-PilotServiceProfile $Profile
    $service=Get-PilotOwnedService $Root $Profile
    if ($null -eq $service -or $service.State -ne 'Stopped' -or $service.StartMode -ne 'Disabled') { throw 'Pilot start requires the stopped disabled service.' }
    Assert-PilotUuid $Instance 'D'
    foreach ($path in @('admin/cluster.id',($spec.instanceDirectory+'/instance.id'))) {
        if ((Read-PilotText (Join-Path $Root $path) 36) -cne $Instance) { throw 'Pilot start instance differs from enrollment.' }
    }
    $runtime=Join-Path $Root $spec.runtime
    $boot=Read-PilotText (Join-Path $runtime 'boot.id') 32
    Assert-PilotUuid $boot 'N'
    foreach ($name in @('supervisor.launch','supervisor.json','ready.json')) {
        if (Test-Path -LiteralPath (Join-Path $runtime $name)) { throw 'Pilot start requires an unused prepared boot.' }
    }
    $directory=Join-Path $Root 'admin/start-intents'
    if (-not (Test-Path -LiteralPath $directory)) { New-PilotDirectory $directory (New-PilotDescriptor $true) }
    Assert-PilotPath $directory
    Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
    if ($ResumeInitialBoot) {
        if ($Profile -cne 'database' -or $boot -cne $ResumeInitialBoot) { throw 'Only the retained initial database boot can be resumed.' }
        Assert-PilotUnusedDatabaseIntent $Root $Instance $ResumeInitialBoot
    } else {
        Write-PilotNewJson (Join-Path $directory ($Profile+'-'+$boot+'.json')) @{schema='pilot-start-intent-1';profile=$Profile;instanceId=$Instance;bootToken=$boot}
    }
    $controller=New-PilotServiceController $spec.name
    try {
        if (@($controller.ServicesDependedOn).Count) { throw 'Pilot service has unowned startup dependencies.' }
        Set-Service -Name $spec.name -StartupType Manual -ErrorAction Stop
        $controller.Start()
        $controller.WaitForStatus([ServiceProcess.ServiceControllerStatus]::Running,[TimeSpan]::FromSeconds(35))
    } finally { $controller.Dispose() }
    return Read-PilotReady $Root $Profile $Instance $CertificateSha256
}

function Assert-PilotSetupState([string]$Root, [string]$Operation, [string]$Instance, [string]$CertificateSha256 = '') {
    if ($Operation -cin @('ReadPrincipal','ChangePrincipal')) {
        $null=Read-PilotReady $Root 'database' $Instance ''
        $null=Read-PilotReady $Root 'app' $Instance $CertificateSha256
        $boot=Read-PilotBoot $Root 'app' $Instance
        $null=Read-PilotAppDeadline $Root $Instance $boot 80000
        return
    }
    foreach ($profile in @('app','database')) {
        if ($profile -eq 'database' -and $Operation -cin @('Enroll','PrepareAppBoot','RecoverReport','ExportBackup')) {
            $ready=Read-PilotReady $Root 'database' $Instance ''
            if ($Operation -ceq 'ExportBackup') { Assert-PilotDeadline $ready.deadlineTick (Get-PilotUptime) 80000 }
        } else {
            $service=Get-PilotOwnedService $Root $profile
            if ($null -eq $service -or $service.State -ne 'Stopped' -or $service.StartMode -ne 'Disabled') {
                throw 'Preparation requires its owned services stopped and disabled.'
            }
        }
    }
    if ($Operation -cin @('RecoverReport','ExportBackup')) { $null=Read-PilotCleanup $Root 'app' $Instance }
}

function New-PilotSetupProcess { return [Diagnostics.Process]::new() }

function Invoke-PilotNativeOwner([string]$Executable, [string]$Arguments, [string]$Directory, [int]$Seconds) {
    $ErrorActionPreference='Stop'
    $process=New-PilotSetupProcess
    try {
        $process.StartInfo.FileName=$Executable
        $process.StartInfo.Arguments=$Arguments
        $process.StartInfo.WorkingDirectory=$Directory
        $process.StartInfo.UseShellExecute=$false
        $process.StartInfo.CreateNoWindow=$true
        if (-not $process.Start()) { throw 'Pilot preparation process did not start.' }
        # Native preparation owns its own child Job. Registration has no child.
        # A timeout never creates a cleanup receipt or authorizes a retry.
        if (-not $process.WaitForExit($Seconds*1000)) {
            $process.Kill()
            if (-not $process.WaitForExit(5000)) { throw 'Pilot preparation timed out; owned process exit remains unverified.' }
            throw 'Pilot preparation timed out; inspect retained evidence before retry.'
        }
        if ($process.ExitCode -ne 0) { throw 'Pilot preparation failed; inspect retained evidence.' }
    } finally { $process.Dispose() }
}

function Register-PilotService([string]$Root, [string]$Profile, [string]$ExecutableSha256) {
    Register-OwnedWindowsService $Root $Profile (Get-PilotServiceProfile $Profile) 'pilot-registration-intent-1' $ExecutableSha256
}

function Register-OwnedWindowsService([string]$Root, [string]$Profile, [hashtable]$Spec, [string]$Schema, [string]$ExecutableSha256) {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Root
    # Profile/spec/schema are supplied only by the two fixed wrappers above
    # and in service/HostSetup.ps1, never from an external command argument.
    if ($null -ne (Get-OwnedWindowsService $Root $Spec)) { throw 'Service registration already exists.' }
    $executable=Join-Path $Root $Spec.executable
    Assert-PilotSingleFile $executable
    if ($ExecutableSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or (Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash -cne $ExecutableSha256) {
        throw 'Pilot service executable differs from the reviewed package.'
    }
    # Kept outside admin: initial cluster Prepare permits only its reserved
    # admin/temp and admin/operations directories before producing its claim.
    Write-PilotNewJson (Join-Path $Root ($Profile+'.registration.json')) @{schema=$Schema;profile=$Profile;executableSha256=$ExecutableSha256}
    Invoke-PilotNativeOwner $executable '--register' $Root 15
    $service=Get-OwnedWindowsService $Root $Spec
    if ($null -eq $service -or $service.State -ne 'Stopped' -or $service.StartMode -ne 'Disabled') { throw 'New pilot service is not verified stopped and disabled.' }
}

function Assert-PilotPrincipalArguments([string]$Operation, [string]$Revision, [string]$Role, [string]$Enabled) {
    if ($Operation -ceq 'ChangePrincipal') {
        $parsed=0L
        if ($Revision -cnotmatch '^[1-9][0-9]{0,18}$' -or
            -not [long]::TryParse($Revision,[Globalization.NumberStyles]::None,[Globalization.CultureInfo]::InvariantCulture,[ref]$parsed) -or
            $parsed -eq [long]::MaxValue -or $Role -cnotin @('Administrator','Operator') -or $Enabled -cnotin @('true','false')) {
            throw 'Principal changes require an exact revision, role and enabled value.'
        }
    } elseif ($Revision -or $Role -or $Enabled) { throw 'Principal change inputs belong only to ChangePrincipal.' }
}

function Assert-PilotPersonSid($Sid) {
    if ($Sid -isnot [string] -or $Sid -cnotmatch '\AS-1-5-21-(?:[0-9]{1,10}-){3}[0-9]{1,10}\z' -or
        [Security.Principal.SecurityIdentifier]::new($Sid).Value -cne $Sid) { throw 'Expected a canonical Windows person SID.' }
}

function Invoke-PilotSetup([string]$Root, [string]$Operation, [string]$Instance, [string]$SetupSha256, [string]$AllowedSid,
    [string]$Revision = '', [string]$Role = '', [string]$Enabled = '', [string]$CertificateSha256 = '',
    [string]$StockroomSid = '') {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Root
    if ($Operation -cnotin @('Prepare','Initialize','Enroll','PrepareAppBoot','PrepareDatabaseBoot','RecoverReport','ReadPrincipal','ChangePrincipal','ExportBackup')) {
        throw 'Unknown fixed pilot preparation operation.'
    }
    if ($Operation -ceq 'Prepare') {
        if ($Instance) { throw 'Preparation requires a new instance.' }
        Assert-PilotPersonSid $AllowedSid
        if ($StockroomSid) {
            Assert-PilotPersonSid $StockroomSid
            if ($StockroomSid -ceq $AllowedSid) { throw 'Stockroom requires a separate Windows person.' }
        }
    } else {
        Assert-PilotUuid $Instance 'D'
        if ($AllowedSid -or $StockroomSid -or (Read-PilotText (Join-Path $Root 'admin/cluster.id') 36) -cne $Instance) { throw 'Preparation enrollment differs.' }
    }
    Assert-PilotPrincipalArguments $Operation $Revision $Role $Enabled
    Assert-PilotSetupState $Root $Operation $Instance $CertificateSha256
    $executable=Join-Path $Root 'setup-host/Pcmrp.PilotSetup.exe'
    Assert-PilotPath $executable
    if ($SetupSha256 -cnotmatch '^[A-F0-9]{64}$' -or (Get-FileHash -LiteralPath $executable -Algorithm SHA256).Hash -cne $SetupSha256) {
        throw 'Pilot setup executable differs from the reviewed package.'
    }
    $requested=$Operation -cnotin @('Initialize','Enroll')
    $request=if ($requested) { [guid]::NewGuid().ToString('N') } else { '' }
    $prefix=if ($requested) { Join-Path $Root ('admin/operations/'+$request+'/setup') } else { Join-Path $Root ('admin/'+$Operation.ToLowerInvariant()) }
    if ((Test-Path -LiteralPath ($prefix+'.launch')) -or (Test-Path -LiteralPath ($prefix+'.result.json'))) { throw 'Preparation already attempted; inspect retained evidence.' }
    $arguments='--root "'+$Root+'" --operation '+$Operation
    if ($requested) { $arguments+=' --request '+$request }
    if ($AllowedSid) { $arguments+=' --allowed-sid '+$AllowedSid }
    if ($StockroomSid) { $arguments+=' --stockroom-sid '+$StockroomSid }
    if ($Operation -ceq 'ChangePrincipal') { $arguments+=' --expected-revision '+$Revision+' --role '+$Role+' --enabled '+$Enabled }
    try {
        Invoke-PilotNativeOwner $executable $arguments $Root 80
        if ($Operation -ceq 'Prepare') {
            $Instance=Read-PilotText (Join-Path $Root 'admin/cluster.id') 36
            Assert-PilotUuid $Instance 'D'
        }
        return Read-PilotSetupCompletion $prefix $Operation $Instance $request
    }
    catch {
        if ($Operation -cin @('ReadPrincipal','ChangePrincipal')) {
            throw ('Principal operation '+$request+' failed or is uncertain. Inspect its retained evidence and read the current principal before any new change.')
        }
        throw
    }
}


function Read-PilotSetupCompletion([string]$prefix, [string]$Operation, [string]$Instance, [string]$request) {
    $ErrorActionPreference='Stop'
    $requested=$Operation -cnotin @('Initialize','Enroll')
    $claim=if ($Operation -ceq 'Prepare') { 'pilot-cluster-prepare-1' } else { $Instance }
    if ((Read-PilotText ($prefix+'.launch') 36) -cne $claim) { throw 'Pilot preparation launch differs from enrollment.' }
    $result=Read-PilotRuntimeJson ($prefix+'.result.json')
    $schema=if ($requested) { 'pilot-setup-result-2' } else { 'pilot-setup-result-1' }
    $fields=if ($requested) { 10 } else { 8 }
    if (@($result.PSObject.Properties).Count -ne $fields -or $result.schema -cne $schema -or $result.instanceId -cne $Instance -or
        $result.operation -cne $Operation -or $result.synthetic -isnot [bool] -or -not $result.synthetic -or
        $result.exitCode -isnot [int] -or $result.exitCode -ne 0 -or $result.jobEmpty -isnot [bool] -or -not $result.jobEmpty -or
        $result.forcedStop -isnot [bool] -or $result.forcedStop -or $result.observedAtUtc -isnot [string] -or
        $result.observedAtUtc -cnotmatch '^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,7})?Z$') { throw 'Pilot preparation completion differs from its owned invocation.' }
    if ($requested) {
        $operationPath=Join-Path ([IO.Path]::GetDirectoryName($prefix)) 'operation.json'
        Assert-PilotPath $operationPath
        if ($result.requestId -cne $request -or $result.operationSha256 -cnotmatch '^[A-F0-9]{64}$' -or
            (Get-FileHash -LiteralPath $operationPath -Algorithm SHA256).Hash -cne $result.operationSha256) {
            throw 'Pilot preparation result differs from its native receipt.'
        }
    }
    return $result
}
