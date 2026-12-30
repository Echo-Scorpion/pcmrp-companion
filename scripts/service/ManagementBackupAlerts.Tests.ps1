# Exercise the real rule protocol, state file and card serialization without a host or webhook.
. (Join-Path $PSScriptRoot 'ManagementBackupAlerts.ps1')

Describe 'Management backup Teams delivery' {
    BeforeEach {
        $alerts = [IO.Directory]::CreateDirectory((Join-Path $TestDrive ([guid]::NewGuid().ToString('N')))).FullName
        $ok = [pscustomobject]@{severity='Healthy';conditions=@()}
        $warning = [pscustomobject]@{severity='Warning';conditions=@('Wal job is stale or failed')}
        $incident = [pscustomobject]@{severity='Incident';conditions=@('Oldest pending delivery is at least 10 minutes old')}
        $sent = [Collections.Generic.List[object]]::new()
        $sender = { param($event) $sent.Add($event) }
    }
    It 'uses the producer exit code, urgent flag and recognized reasons, handling health-check failure separately' {
        $profile = Join-Path $alerts 'profile.txt'
        $rule = Join-Path $alerts 'rule.ps1'
        @'
param($Profile)
$health=Get-Content -LiteralPath $Profile -Raw | ConvertFrom-Json
$health.result | ConvertTo-Json -Compress
exit $health.code
'@ | Set-Content -LiteralPath $rule
        foreach ($case in @(
            @(0,$true,$false,'Healthy'), @(1,$false,$false,'Warning'), @(1,$false,$true,'Incident'), @(2,$false,$true,'Unavailable')
        )) {
            $conditions = if ($case[1]) { @() } else { @('Wal job is stale or failed','synthetic private diagnostic') }
            @{code=$case[0];result=@{healthy=$case[1];urgent=$case[2];conditions=@($conditions | Where-Object { $_ })}} |
                ConvertTo-Json -Depth 3 | Set-Content -LiteralPath $profile
            $health = Read-ManagementBackupHealth $rule $profile
            $health.severity | Should Be $case[3]
            ($health.conditions -contains 'synthetic private diagnostic') | Should Be $false
        }
        (Read-ManagementBackupHealth (Join-Path $alerts 'absent.ps1') $profile).severity | Should Be 'Unavailable'
    }
    It 'sends first failure, escalation and recovery once across repeated polls' {
        foreach ($health in $ok,$ok,$warning,$warning,$incident,$incident,$ok,$ok) {
            Invoke-BackupAlertDelivery $alerts $health $sender
        }
        ($sent.severity -join ',') | Should Be 'Warning,Incident,Healthy'
        (@($sent.id | Sort-Object -Unique)).Count | Should Be 3
        ($sent[2].conditions -join '') | Should Be 'The backup health check passed.'
    }
    It 'preserves a failed first delivery then delivers the same event and subsequent recovery in order' {
        $failed = [Collections.Generic.List[string]]::new()
        { Invoke-BackupAlertDelivery $alerts $warning {param($event) $failed.Add($event.id); throw 'connection interrupted'} } | Should Throw
        (Read-BackupAlertState (Join-Path $alerts 'delivery.json')).pending.Count | Should Be 1
        Invoke-BackupAlertDelivery $alerts $ok $sender
        Invoke-BackupAlertDelivery $alerts $ok $sender
        ($sent.severity -join ',') | Should Be 'Warning,Healthy'
        $sent[0].id | Should Be $failed[0]
    }
    It 'submits the independent labeled test through the same sender and preserves the observed state' {
        Invoke-BackupAlertDelivery $alerts $warning $sender
        $stateFile = Join-Path $alerts 'delivery.json'
        $before = (Get-FileHash -LiteralPath $stateFile).Hash
        $id = [guid]::NewGuid()
        Request-BackupAlertTest $alerts $id
        Request-BackupAlertTest $alerts $id
        Invoke-BackupAlertTests $alerts $sender
        Request-BackupAlertTest $alerts $id
        Invoke-BackupAlertTests $alerts $sender
        $sent.Count | Should Be 2
        $sent[1].id | Should Be $id.ToString('D')
        $receipt = Get-Content -Raw -LiteralPath (Join-Path $alerts ('test-'+$id+'.json')) | ConvertFrom-Json
        $receipt.senderSid | Should Be ([Security.Principal.WindowsIdentity]::GetCurrent().User.Value)
        $receipt.id | Should Be $id.ToString('D')
        (Get-FileHash -LiteralPath $stateFile).Hash | Should Be $before
        $card = New-BackupWorkflowCard $sent[1]
        $card.type | Should Be 'message'
        $card.attachments[0].contentType | Should Be 'application/vnd.microsoft.card.adaptive'
        $card.attachments[0].content.body[0].text | Should Match '^TEST'
        ($card | ConvertTo-Json -Depth 8) | Should Match $id.ToString('D')
    }
    It 'rejects two concurrent senders without corrupting pending events' {
        Invoke-BackupAlertDelivery $alerts $ok $sender
        $lock = [IO.File]::Open((Join-Path $alerts 'delivery.lock'),'Open','ReadWrite','None')
        try { { Invoke-BackupAlertDelivery $alerts $warning $sender } | Should Throw }
        finally { $lock.Dispose() }
        Invoke-BackupAlertDelivery $alerts $warning $sender
        $sent.Count | Should Be 1
    }
    It 'refuses unrelated callback hosts, redirects embedded as paths and unexpected query formats' {
        $hostName='company.environment.api.powerplatform.com'
        $part='/powerautomate/automations/direct/workflows/abc123/triggers/manual/paths/invoke'
        (Confirm-BackupWorkflowUri ("https://"+$hostName+$part+'?api-version=1&sig=fixture')).DnsSafeHost | Should Be $hostName
        foreach ($url in @(
            ('http://'+$hostName+$part+'?sig=fixture')
            ('https://example.org'+$part+'?sig=fixture')
            ('https://'+$hostName+'/other?sig=fixture')
            ('https://'+$hostName+$part+'?other=fixture')
        )) {
            { Confirm-BackupWorkflowUri $url } | Should Throw
        }
    }
}
