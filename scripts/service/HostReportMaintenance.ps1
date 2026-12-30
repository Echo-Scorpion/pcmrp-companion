# Explicit protected maintenance controller. Caller owns gateway operation.lock.
# Only the existing private database is started; application/IIS remain stopped.
function Read-CompanionReportMaintenanceRefresh($Owner,[string[]]$UpdateJournals) {
    $record=Read-PilotRuntimeJson (Join-Path $Owner.root 'admin/source-schedule/enrollment.json')
    $previous=$record.manifestSha256
    $chain=Read-CompanionScheduleRebindChain $Owner $previous $UpdateJournals
    $schedule=Read-CompanionSourceSchedule $chain.previousOwner
    if($schedule.task.Enabled -or (Get-CompanionSourceScheduleRunningCount $schedule.task) -ne 0){
        throw 'Report maintenance requires the existing refresh controller disabled and idle.'
    }
    $null=Read-CompanionSourceCycleState $Owner
    Assert-CompanionReaderDisabled (Read-CompanionSourceReader $Owner)
    return @{previous=$previous;journals=$chain.journals;enrollmentSha256=(Get-FileHash -LiteralPath (Join-Path $Owner.root 'admin/source-schedule/enrollment.json')).Hash}
}

function Invoke-CompanionReportMaintenance([string]$Mode,[string]$Address,[string]$ManifestSha256,[string[]]$UpdateJournals,
    [string]$CommandId,[string]$PreviousSchemaSha256,[string]$NextSchemaSha256,[string]$JournalId) {
    $ErrorActionPreference='Stop'
    if($Mode -notin @('Upgrade','Reconcile')){throw 'Unknown fixed Report maintenance operation.'}
    $operation=if($Mode -ieq 'Upgrade'){'UpgradeReports'}else{'ReconcileReports'}
    Assert-PilotUuid $CommandId 'D';Assert-PilotUuid $JournalId 'N'
    if($PreviousSchemaSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or $NextSchemaSha256 -cnotmatch '\A[a-f0-9]{64}\z' -or
        $PreviousSchemaSha256 -ceq $NextSchemaSha256){throw 'Exact reviewed Report migration digests required.'}
    $hostState=Read-CompanionWorkerUpdateHost $Address $ManifestSha256
    $owner=$hostState.owner;$gateway=$hostState.gateway;$root=$owner.root
    $refresh=Read-CompanionReportMaintenanceRefresh $owner $UpdateJournals
    $selection=@{schema='companion-report-upgrade-1';instance_id=$owner.ids.app;source_instance_id=$owner.ids.source;cluster_id=$owner.ids.database;
        command_id=$CommandId;previous_sha256=$PreviousSchemaSha256;next_sha256=$NextSchemaSha256;manifest_sha256=$ManifestSha256.ToLowerInvariant()}
    $path=Join-Path $root 'admin/report-upgrade.json';$claim=Join-Path $root 'admin/report-upgrade.launch'
    $selectionExists=Test-Path -LiteralPath $path
    if($selectionExists){
        $raw=Read-PilotText $path 4096;$saved=$raw | ConvertFrom-Json
        Assert-CompanionFields $saved @($selection.Keys)
        foreach($name in $selection.Keys){if($saved.$name -cne $selection[$name]){throw 'Retained Report maintenance selection differs.'}}
        $selectionSha256=(Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant()
    }else{
        if($operation -ceq 'ReconcileReports'){throw 'No protected Report selection to reconcile.'}
        $selectionBytes=[Text.Encoding]::UTF8.GetBytes(($selection | ConvertTo-Json -Depth 8 -Compress))
        $digest=[Security.Cryptography.SHA256]::Create()
        try{$selectionSha256=[BitConverter]::ToString($digest.ComputeHash($selectionBytes)).Replace('-','').ToLowerInvariant()}finally{$digest.Dispose()}
    }
    if($operation -ceq 'UpgradeReports'){
        if((Test-Path -LiteralPath $claim) -or (Test-Path -LiteralPath (Join-Path $root 'backend/document-worker.json'))){
            throw 'Report upgrade retains a claim; inspect or explicitly reconcile without retrying DDL.'
        }
    }elseif((Read-PilotText $claim 64) -cne $selectionSha256){throw 'Report reconciliation differs from its retained claim.'}
    $work=Join-Path $root 'runtime/documents'
    if(Test-Path -LiteralPath $work){
        Assert-PilotTreeAccess $root 'runtime/documents' $owner.plan
        if($operation -ceq 'UpgradeReports' -and @(Get-ChildItem -LiteralPath $work -Force).Count){throw 'Unclaimed Report workspace retains work.'}
    }
    $history=Join-Path $root 'admin/report-maintenance'
    if(Test-Path -LiteralPath $history){
        Assert-PilotStagePermissions $history
        if(@(Get-ChildItem -LiteralPath $history -Force).Count -ge 64){throw 'Report maintenance history requires inspection.'}
    }else{New-PilotDirectory $history (New-PilotDescriptor $true)}
    $journal=Join-Path $history $JournalId
    if(Test-Path -LiteralPath $journal){throw 'Report maintenance retains this controller attempt; inspect instead of repeating.'}
    New-PilotDirectory $journal (New-PilotDescriptor $true)
    Write-PilotNewJson (Join-Path $journal 'intent.json') @{schema='companion-report-maintenance-1';instanceId=$owner.ids.app;commandId=$CommandId;
        operation=$operation;manifestSha256=$ManifestSha256;selectionSha256=$selectionSha256;refresh=$refresh;observedAtUtc=[DateTime]::UtcNow.ToString('o')}
    if(-not $selectionExists){
        $selectedStream=[IO.MemoryStream]::new($selectionBytes,$false)
        try{Copy-PilotStream $selectedStream $path $selectionBytes.Length}finally{$selectedStream.Dispose()}
    }
    if(-not(Test-Path -LiteralPath $work)){
        $access=$owner.plan['runtime/documents']
        New-PilotDirectory $work (New-PilotDescriptor $true $access.grants $access.inherit)
    }
    $setup=Get-PilotEntryHash $owner.manifest 'setup-host/Pcmrp.CompanionSetup.exe'
    $failure=$null;$phase='database-preparation';$schemaResult=$null;$configuration=$null
    try{
        $before=Read-CompanionGatewayStatus $owner $gateway
        if(-not $before.disabledVerified){throw 'Report maintenance lost its stopped gateway admission.'}
        if($before.stopped.database.kind -ceq 'prepared-unused'){
            $request=$before.stopped.database.preparationRequest
            $null=Read-CompanionUnusedBoot $root 'database' $owner.ids $request
        }else{
            $prepared=Invoke-CompanionSetup $root 'PrepareDatabaseBoot' $owner.ids $setup
            $request=$prepared.requestId
        }
        $native=Read-CompanionSetupCompletion $root 'PrepareDatabaseBoot' $request
        Write-PilotNewJson (Join-Path $journal 'database-prepared.json') $native
        # Retain the unused preparation before any service start, so normal
        # containment can attest it even if start acknowledgement is lost.
        $gateway.preparations['database']=$request
        Save-OwnedHostState (Join-Path $root 'admin/gateway') $gateway
        Set-PilotTreeAccess $root 'database-runtime' $owner.plan
        $phase='database-start'
        $null=Start-CompanionPrivateService $root 'database' $owner.ids $request $gateway.backendCertificate
        Write-PilotNewJson (Join-Path $journal 'database-started.json') @{schema='companion-report-database-started-1';instanceId=$owner.ids.database;preparationRequest=$request;readinessVerified=$true}
        $phase='schema-maintenance'
        $schemaResult=Invoke-CompanionSetup $root $operation $owner.ids $setup
        $null=Read-CompanionSetupCompletion $root $operation $schemaResult.requestId
        $configuration=Read-CompanionDocumentBootBinding $root $owner.ids
        if(-not $configuration -or (Get-FileHash -LiteralPath $path).Hash.ToLowerInvariant() -cne $selectionSha256){
            throw 'Report configuration or selected command changed after native maintenance.'
        }
        Write-PilotNewJson (Join-Path $journal 'schema-result.json') $schemaResult
    }catch{$failure=$phase}
    finally{
        $cleanup=$null
        try{$cleanup=Disable-CompanionGateway $owner $gateway}catch{$cleanup=@{verified=$false}}
        Write-PilotNewJson (Join-Path $journal 'containment.json') @{schema='companion-report-maintenance-containment-1';verified=($cleanup.verified -eq $true);failedPhase=$failure;observedAtUtc=[DateTime]::UtcNow.ToString('o')}
        if($cleanup.verified -ne $true){throw ('Report maintenance containment is unverified; inspect retained journal '+$JournalId+' without another Apply.')}
    }
    if($failure){throw ('Report maintenance failed or is uncertain at '+$failure+'; retain journal '+$JournalId+' and inspect before explicit reconciliation.')}
    $result=@{schema='companion-report-maintenance-complete-1';instanceId=$owner.ids.app;commandId=$CommandId;operation=$operation;
        manifestSha256=$ManifestSha256;selectionSha256=$selectionSha256;nativeRequest=$schemaResult.requestId;operationSha256=$schemaResult.operationSha256;
        documentConfigurationSha256=$configuration;disabledVerified=$true;observedAtUtc=[DateTime]::UtcNow.ToString('o')}
    Write-PilotNewJson (Join-Path $journal 'complete.json') $result
    return $result
}
