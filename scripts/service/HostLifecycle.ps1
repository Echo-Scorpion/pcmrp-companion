# Import after shared package/security/runtime and Companion runtime/setup.
# Caller serializes administrative operations, verifies ACL/package authority,
# and withdraws public IIS access before invoking these private service helpers.
function Read-CompanionDocumentBootBinding([string]$Root, [hashtable]$Enrollment) {
    $path=Join-Path $Root 'backend/document-worker.json'
    $work=Join-Path $Root 'runtime/documents'
    if(-not(Test-Path -LiteralPath $path)){
        if(Test-Path -LiteralPath $work){throw 'Unenrolled Report runtime requires inspection.'}
        return $null
    }
    Assert-PilotSingleFile $path
    $value=(Read-PilotText $path 4096) | ConvertFrom-Json
    Assert-CompanionFields $value @('schema','instance_id')
    if($value.schema -cne 'companion-document-worker-1' -or $value.instance_id -cne $Enrollment.app){
        throw 'Report boot configuration differs from enrollment.'
    }
    Assert-PilotPath $work
    if(-not(Get-Item -LiteralPath $work).PSIsContainer){throw 'Report runtime directory is missing.'}
    return (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()
}

function Assert-CompanionInitialDocumentEmpty([string]$Root) {
    if(@(Get-ChildItem -LiteralPath (Join-Path $Root 'runtime/documents') -Force).Count){
        throw 'Initial Report runtime contains retained work.'
    }
}

function Read-CompanionBookChecklistBootBinding([string]$Root,[hashtable]$Enrollment) {
    $path=Join-Path $Root 'backend/book-checklist.json'
    $work=Join-Path $Root 'runtime/book-render'
    if(-not(Test-Path -LiteralPath $path)){
        if(Test-Path -LiteralPath $work){throw 'Unenrolled Book render workspace requires inspection.'}
        return $null
    }
    Assert-PilotSingleFile $path
    $value=(Read-PilotText $path 4096) | ConvertFrom-Json
    Assert-CompanionFields $value @('schema','instance_id','renderer_sha256')
    if($value.schema -cne 'companion-book-checklist-1' -or $value.instance_id -cne $Enrollment.app -or
        $value.renderer_sha256 -cnotmatch '\A[a-f0-9]{64}\z'){throw 'Book checklist boot configuration differs.'}
    Assert-PilotPath $work
    if(-not(Get-Item -LiteralPath $work).PSIsContainer){throw 'Book render workspace is missing.'}
    return (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()
}

function Read-CompanionLibraryBootBinding([string]$Root, [hashtable]$Enrollment) {
    $path=Join-Path $Root 'backend/library-worker.json'
    $work=Join-Path $Root 'runtime/library'
    if(-not(Test-Path -LiteralPath $path)){
        if(Test-Path -LiteralPath $work){throw 'Unenrolled library runtime requires inspection.'}
        return $null
    }
    Assert-PilotSingleFile $path
    if((Get-Item -LiteralPath $path).Length -gt 8192){throw 'Library boot configuration exceeds its bound.'}
    $value=Read-PilotJson $path
    Assert-CompanionFields $value @('schema','instance_id','resource_id','drive_id','folder_id','download_host','tenant_id',
        'application_id','certificate_thumbprint','certificate_sha256','deadline_seconds')
    if($value.schema -cne 'companion-library-worker-1' -or $value.instance_id -cne $Enrollment.app){throw 'Library boot configuration differs from enrollment.'}
    foreach($name in @('','attempts','commands')){
        $directory=if($name){Join-Path $work $name}else{$work}
        Assert-PilotPath $directory
        if(-not(Get-Item -LiteralPath $directory).PSIsContainer){throw 'Library runtime directory is missing.'}
    }
    foreach($item in Get-ChildItem -LiteralPath $work -Force){
        Assert-PilotPath $item.FullName
        if($item.PSIsContainer -and $item.Name -cin @('attempts','commands')){continue}
        if($item.PSIsContainer -or $item.Name -cnotin @('pending.json','halted.json') -or $item.Length -gt 8192){throw 'Unexplained library runtime member.'}
        Assert-PilotSingleFile $item.FullName
    }
    return (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()
}

function Assert-CompanionInitialLibraryEmpty([string]$Root) {
    $work=Join-Path $Root 'runtime/library'
    foreach($name in @('attempts','commands')){
        if(@(Get-ChildItem -LiteralPath (Join-Path $work $name) -Force).Count){throw 'Initial library runtime contains retained work.'}
    }
    foreach($name in @('pending.json','halted.json')){
        if(Test-Path -LiteralPath (Join-Path $work $name)){throw 'Initial library runtime contains retained work.'}
    }
}

function Read-CompanionUnusedBoot([string]$Root, [string]$Profile, [hashtable]$Enrollment, [string]$PreparationRequest) {
    $ErrorActionPreference='Stop'
    $spec=Get-CompanionServiceProfile $Profile
    Assert-CompanionIdentities $Root $Profile $Enrollment
    $operation=if ($Profile -ceq 'app') { 'PrepareAppBoot' } else { 'PrepareDatabaseBoot' }
    $null=Read-CompanionSetupCompletion $Root $operation $PreparationRequest
    $path=Join-Path $Root ('admin/operations/'+$PreparationRequest+'/operation.json')
    $text=Read-PilotText $path 16384
    $prepared=$text | ConvertFrom-Json
    $expected=@('schema','instanceId','profile','previousBoot','bootToken','files')
    if ($Profile -ceq 'app') { $expected+=@('sourceInstanceId') }
    $library=if($Profile -ceq 'app'){Read-CompanionLibraryBootBinding $Root $Enrollment}else{$null}
    if($library){$expected+=@('libraryConfigurationSha256')}
    $documents=if($Profile -ceq 'app'){Read-CompanionDocumentBootBinding $Root $Enrollment}else{$null}
    if($documents){$expected+=@('documentConfigurationSha256')}
    $checklist=if($Profile -ceq 'app'){Read-CompanionBookChecklistBootBinding $Root $Enrollment}else{$null}
    if($checklist){$expected+=@('bookChecklistConfigurationSha256')}
    Assert-CompanionFields $prepared $expected
    if ($prepared.schema -cne 'companion-boot-prepared-1' -or $prepared.instanceId -cne $Enrollment[$Profile] -or
        $prepared.profile -cne $Profile -or ($Profile -ceq 'app' -and $prepared.sourceInstanceId -cne $Enrollment.source)) {
        throw 'Prepared Companion boot differs from enrollment.'
    }
    if($library){
        if($prepared.libraryConfigurationSha256 -cne $library){throw 'Prepared library configuration changed.'}
        if($null -eq $prepared.previousBoot){Assert-CompanionInitialLibraryEmpty $Root}
    }
    if($documents){
        if($prepared.documentConfigurationSha256 -cne $documents){throw 'Prepared Report configuration changed.'}
        if($null -eq $prepared.previousBoot){Assert-CompanionInitialDocumentEmpty $Root}
    }
    if($checklist){
        if($prepared.bookChecklistConfigurationSha256 -cne $checklist){throw 'Prepared Book checklist configuration changed.'}
        if($null -eq $prepared.previousBoot -and @(Get-ChildItem -LiteralPath (Join-Path $Root 'runtime/book-render') -Force).Count){
            throw 'Initial Book render workspace contains retained work.'
        }
    }
    if ($prepared.bootToken -isnot [string]) { throw 'Invalid prepared Companion boot.' }
    Assert-PilotUuid $prepared.bootToken 'N'
    $prior='initial'
    if ($null -ne $prepared.previousBoot) {
        if ($prepared.previousBoot -isnot [string]) { throw 'Invalid previous Companion boot.' }
        Assert-PilotUuid $prepared.previousBoot 'N'
        $prior=$prepared.previousBoot
    }
    foreach ($name in @('preparation.json','complete.json')) {
        if ((Read-PilotText (Join-Path $Root ('admin/boots/'+$Profile+'/'+$prior+'/'+$name)) 16384) -cne $text) {
            throw 'Companion boot archive differs from its verified preparation.'
        }
    }
    $runtime=Join-Path $Root $spec.runtime
    if ((Read-PilotText (Join-Path $runtime 'boot.id') 32) -cne $prepared.bootToken) { throw 'Current Companion boot differs from preparation.' }
    foreach ($item in Get-ChildItem -LiteralPath $runtime -Force -ErrorAction Stop) {
        Assert-PilotPath $item.FullName
        if ($item.Name -ceq 'boot.id' -and -not $item.PSIsContainer) { continue }
        if ($item.PSIsContainer -and $item.Name -ceq 'temp' -and -not @(Get-ChildItem -LiteralPath $item.FullName -Force).Count) { continue }
        if ($Profile -ceq 'app' -and $item.PSIsContainer -and $item.Name -ceq 'views' -and
            ($null -ne $prepared.previousBoot -or -not @(Get-ChildItem -LiteralPath $item.FullName -Force).Count)) { continue }
        if($library -and $item.PSIsContainer -and $item.Name -ceq 'library'){continue}
        if($documents -and $item.PSIsContainer -and $item.Name -ceq 'documents'){continue}
        if($checklist -and $item.PSIsContainer -and $item.Name -ceq 'book-render'){continue}
        throw 'Prepared Companion runtime contains prior or unexplained evidence.'
    }
    $intent=Join-Path $Root ('admin/start-intents/'+$Profile+'-'+$prepared.bootToken+'.json')
    if (Test-Path -LiteralPath $intent) { throw 'Companion boot already has a start attempt; inspect retained evidence.' }
    return $prepared
}

function Read-CompanionStoppedState([string]$Root, [string]$Profile, [hashtable]$Enrollment, [string]$PreparationRequest = '') {
    $ErrorActionPreference='Stop'
    $spec=Get-CompanionServiceProfile $Profile
    $service=Get-CompanionOwnedService $Root $Profile
    if ($null -eq $service -or $service.State -cne 'Stopped' -or $service.StartMode -cne 'Disabled' -or $service.ProcessId -ne 0) {
        throw 'Companion service is not verified stopped and disabled.'
    }
    $runtime=Join-Path $Root $spec.runtime
    if (Test-Path -LiteralPath (Join-Path $runtime 'supervisor.launch')) {
        return @{kind='terminal';terminal=(Read-CompanionCleanup $Root $Profile $Enrollment)}
    }
    if ($PreparationRequest) {
        $prepared=Read-CompanionUnusedBoot $Root $Profile $Enrollment $PreparationRequest
        return @{kind='prepared-unused';instanceId=$Enrollment[$Profile];bootToken=$prepared.bootToken;preparationRequest=$PreparationRequest}
    }
    # New registration before boot preparation has no child lifetime to attest.
    # SCM's ERROR_SERVICE_NEVER_STARTED is required; absence of files alone is
    # never promoted to successful process cleanup.
    Assert-CompanionIdentities $Root 'database' $Enrollment
    if ($service.ExitCode -ne 1077 -or $service.ServiceSpecificExitCode -ne 0 -or
        (Test-Path -LiteralPath (Join-Path $Root ('admin/boots/'+$Profile)))) {
        throw 'Companion never-started state has prior or incomplete lifetime evidence.'
    }
    $intents=Join-Path $Root 'admin/start-intents'
    if (Test-Path -LiteralPath $intents) {
        Assert-PilotPath $intents
        if (@(Get-ChildItem -LiteralPath $intents -Force | Where-Object Name -like ($Profile+'-*')).Count) {
            throw 'Companion start history requires native cleanup evidence.'
        }
    }
    Assert-PilotPath $runtime
    $library=if($Profile -ceq 'app'){Read-CompanionLibraryBootBinding $Root $Enrollment}else{$null}
    if($library){Assert-CompanionInitialLibraryEmpty $Root}
    $documents=if($Profile -ceq 'app'){Read-CompanionDocumentBootBinding $Root $Enrollment}else{$null}
    if($documents){Assert-CompanionInitialDocumentEmpty $Root}
    $checklist=if($Profile -ceq 'app'){Read-CompanionBookChecklistBootBinding $Root $Enrollment}else{$null}
    foreach ($item in Get-ChildItem -LiteralPath $runtime -Force -ErrorAction Stop) {
        Assert-PilotPath $item.FullName
        if($library -and $item.PSIsContainer -and $item.Name -ceq 'library'){continue}
        if($documents -and $item.PSIsContainer -and $item.Name -ceq 'documents'){continue}
        if($checklist -and $item.PSIsContainer -and $item.Name -ceq 'book-render' -and
            -not @(Get-ChildItem -LiteralPath $item.FullName -Force).Count){continue}
        if (-not $item.PSIsContainer -or $item.Name -cnotin @('temp','views') -or
            ($Profile -ceq 'database' -and $item.Name -ceq 'views') -or @(Get-ChildItem -LiteralPath $item.FullName -Force).Count) {
            throw 'Companion never-started runtime contains unexplained evidence.'
        }
    }
    return @{kind='never-started';instanceId=$Enrollment[$Profile]}
}

function Start-CompanionPrivateService([string]$Root, [string]$Profile, [hashtable]$Enrollment, [string]$PreparationRequest, [string]$CertificateSha256 = '') {
    $ErrorActionPreference='Stop'
    $spec=Get-CompanionServiceProfile $Profile
    $service=Get-CompanionOwnedService $Root $Profile
    if ($null -eq $service -or $service.State -cne 'Stopped' -or $service.StartMode -cne 'Disabled' -or $service.ProcessId -ne 0) {
        throw 'Companion start requires its stopped disabled service.'
    }
    $prepared=Read-CompanionUnusedBoot $Root $Profile $Enrollment $PreparationRequest
    if ($Profile -ceq 'app') {
        if ($CertificateSha256 -cnotmatch '\A[A-F0-9]{64}\z') { throw 'Companion app start requires its enrolled certificate pin.' }
        $null=Read-CompanionReady $Root 'database' $Enrollment ''
    }
    $controller=New-PilotServiceController $spec.name
    try {
        if (@($controller.ServicesDependedOn).Count) { throw 'Companion service has unowned startup dependencies.' }
        $directory=Join-Path $Root 'admin/start-intents'
        if (-not (Test-Path -LiteralPath $directory)) { New-PilotDirectory $directory (New-PilotDescriptor $true) }
        Assert-PilotPath $directory
        Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
        Write-PilotNewJson (Join-Path $directory ($Profile+'-'+$prepared.bootToken+'.json')) @{
            schema='companion-start-intent-1';profile=$Profile;instanceId=$Enrollment[$Profile];sourceInstanceId=$Enrollment.source;
            bootToken=$prepared.bootToken;preparationRequest=$PreparationRequest
        }
        Set-Service -Name $spec.name -StartupType Manual -ErrorAction Stop
        $controller.Start()
        $controller.WaitForStatus([ServiceProcess.ServiceControllerStatus]::Running,[TimeSpan]::FromSeconds($spec.startSeconds))
    } finally { $controller.Dispose() }
    return Read-CompanionReady $Root $Profile $Enrollment $CertificateSha256
}

function Disable-CompanionRuntime([string]$Root, [hashtable]$Enrollment, [hashtable]$PreparationRequests = @{}) {
    $ErrorActionPreference='Stop'
    if (@($PreparationRequests.Keys | Where-Object { $_ -cnotin @('app','database') }).Count) { throw 'Unknown Companion preparation profile.' }
    $errors=[Collections.Generic.List[object]]::new()
    $receipts=@{}
    foreach ($profile in @('app','database')) {
        $spec=Get-CompanionServiceProfile $profile
        try {
            $service=Get-CompanionOwnedService $Root $profile
            if ($null -eq $service) { throw 'Owned Companion service is missing.' }
        } catch { $errors.Add(@{profile=$profile;stage='ownership';message=$_.Exception.Message}); continue }
        foreach ($failure in @(Disable-OwnedService $spec $service $spec.stopSeconds)) {
            $errors.Add(@{profile=$profile;stage=$failure.stage;message=$failure.message})
        }
        try { $receipts[$profile]=Read-CompanionStoppedState $Root $profile $Enrollment $PreparationRequests[$profile] }
        catch { $errors.Add(@{profile=$profile;stage='evidence';message=$_.Exception.Message}) }
    }
    return @{verified=($errors.Count -eq 0 -and $receipts.Count -eq 2);receipts=$receipts;errors=$errors.ToArray()}
}
