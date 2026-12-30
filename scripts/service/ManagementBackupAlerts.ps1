# Management backup notification helpers for Windows PowerShell 5.1.
function Write-BackupAlertFile([string]$Path, [byte[]]$Bytes) {
    $temp = "$Path.$([guid]::NewGuid().ToString('N')).tmp"
    try {
        [IO.File]::WriteAllBytes($temp,$Bytes)
        if ([IO.File]::Exists($Path)) { [IO.File]::Replace($temp,$Path,[Management.Automation.Language.NullString]::Value) }
        else { [IO.File]::Move($temp,$Path) }
    } finally { [IO.File]::Delete($temp) }
}

function Confirm-BackupWorkflowUri([string]$Value) {
    $uri = $null
    if (![uri]::TryCreate($Value,[UriKind]::Absolute,[ref]$uri) -or $uri.Scheme -ne 'https' -or
        !$uri.IsDefaultPort -or $uri.UserInfo -or $uri.Fragment -or
        $uri.DnsSafeHost -notmatch '^[a-z0-9.-]+\.(environment\.api\.powerplatform\.com|logic\.azure\.com)$' -or
        $uri.AbsolutePath -notmatch '/workflows/[a-f0-9-]+/triggers/[^/]+/paths/invoke/?$' -or $uri.Query -notmatch '(?i)(?:^\?|&)sig=[^&]+') {
        throw 'A signed HTTPS Teams Workflow callback is required.'
    }
    return $uri
}

function Read-ManagementBackupHealth([string]$Rule, [string]$Profile) {
    try {
        $engine = Join-Path $env:WINDIR 'System32\WindowsPowerShell\v1.0\powershell.exe'
        if (![IO.File]::Exists($Rule) -or ![IO.File]::Exists($Profile)) { throw 'Missing rule or profile.' }
        $output = & $engine -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File $Rule -Profile $Profile 2>$null
        $exitCode = $LASTEXITCODE
        $result = ($output -join [Environment]::NewLine) | ConvertFrom-Json -ErrorAction Stop
        if ($result.healthy -isnot [bool] -or $result.urgent -isnot [bool] -or $result.conditions -isnot [array] -or
            ($result.healthy -and ($exitCode -ne 0 -or $result.urgent -or $result.conditions.Count)) -or
            (!$result.healthy -and ($exitCode -ne 1 -or $result.conditions.Count -eq 0))) { throw 'Invalid health result.' }
        $knownConditions = foreach ($condition in $result.conditions) {
            if ($condition -cin @('Base job has no completion status','Wal job has no completion status',
                'Base job is stale or failed','Wal job is stale or failed','Oldest pending delivery is at least 10 minutes old',
                'SharePoint authentication certificate is due for rotation')) { $condition }
            else { 'Additional backup health condition reported. Check the backup host.' }
        }
        $severity = if ($result.healthy) { 'Healthy' } elseif ($result.urgent) { 'Incident' } else { 'Warning' }
        return [pscustomobject]@{severity=$severity;conditions=@($knownConditions | Sort-Object -Unique)}
    } catch {
        return [pscustomobject]@{severity='Unavailable';conditions=@('The backup host could not evaluate its health check.')}
    }
}

function New-BackupWorkflowCard($Event) {
    $title = switch ($Event.severity) {
        'Healthy' {'Management backups recovered'}
        'Warning' {'Management backup warning'}
        'Incident' {'Management backup incident'}
        'Unavailable' {'Management backup health check unavailable'}
        'Test' {'TEST - Management backup alert delivery'}
        default { throw 'Unexpected Management backup alert state.' }
    }
    $body = @(@{type='TextBlock';text=$title;weight='Bolder';wrap=$true})
    foreach ($condition in $Event.conditions) { $body += @{type='TextBlock';text=$condition;wrap=$true} }
    $body += @{type='TextBlock';text=("Observed {0} UTC | Event {1}" -f $Event.observedUtc,$Event.id);wrap=$true;isSubtle=$true}
    return @{type='message';attachments=@(@{contentType='application/vnd.microsoft.card.adaptive';contentUrl=$null;
        content=@{'$schema'='https://adaptivecards.io/schemas/adaptive-card.json';type='AdaptiveCard';version='1.2';body=$body}})}
}

function Send-BackupWorkflowCard([string]$EndpointFile, $Event) {
    Add-Type -AssemblyName System.Security
    Add-Type -AssemblyName System.Net.Http
    $clear = [Security.Cryptography.ProtectedData]::Unprotect([IO.File]::ReadAllBytes($EndpointFile),$null,'LocalMachine')
    try { $uri = Confirm-BackupWorkflowUri ([Text.Encoding]::UTF8.GetString($clear)) }
    finally { [Array]::Clear($clear,0,$clear.Length) }
    $payload = New-BackupWorkflowCard $Event
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    $client = [Net.Http.HttpClient]::new($handler)
    $client.Timeout = [TimeSpan]::FromSeconds(20)
    $content = [Net.Http.StringContent]::new(($payload | ConvertTo-Json -Depth 8 -Compress),[Text.Encoding]::UTF8,'application/json')
    try {
        try { $reply = $client.PostAsync($uri,$content).GetAwaiter().GetResult() }
        catch { throw 'The Teams Workflow request did not receive an acknowledgement.' }
        try {
            if (!$reply.IsSuccessStatusCode) { throw ("The Teams Workflow returned HTTP {0}." -f [int]$reply.StatusCode) }
        } finally { $reply.Dispose() }
    } finally { $content.Dispose(); $client.Dispose() }
}

function Read-BackupAlertState([string]$Path) {
    if (![IO.File]::Exists($Path)) { return [pscustomobject]@{version=1;observed='';pending=@()} }
    $state = [IO.File]::ReadAllText($Path) | ConvertFrom-Json -ErrorAction Stop
    if ($state.version -ne 1 -or $state.observed -isnot [string] -or $state.pending -isnot [array]) {
        throw 'Saved backup alert state could not be verified.'
    }
    return $state
}

function Save-BackupAlertState([string]$Path,$State) {
    Write-BackupAlertFile $Path ([Text.Encoding]::UTF8.GetBytes(($State | ConvertTo-Json -Depth 6 -Compress)))
}

function Invoke-BackupAlertDelivery([string]$Directory, $Health, [scriptblock]$Send, [guid]$TestEventId=[guid]::Empty) {
    $lock = [IO.File]::Open((Join-Path $Directory 'delivery.lock'),'OpenOrCreate','ReadWrite','None')
    try {
        if ($TestEventId -ne [guid]::Empty) {
            $testReceipt = Join-Path $Directory ('test-'+$TestEventId.ToString('D')+'.json')
            if (![IO.File]::Exists($testReceipt)) {
                $event = [pscustomobject]@{id=$TestEventId.ToString('D');observedUtc=[DateTime]::UtcNow.ToString('yyyy-MM-dd HH:mm:ss');
                    severity='Test';conditions=@('Controlled delivery test. The backup jobs are operating independently of this test.')}
                & $Send $event
                $receipt = @{id=$event.id;senderSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value;
                    acknowledgedUtc=[DateTime]::UtcNow.ToString('o')}
                Write-BackupAlertFile $testReceipt ([Text.Encoding]::UTF8.GetBytes(($receipt | ConvertTo-Json -Compress)))
            }
            return
        }
        $path = Join-Path $Directory 'delivery.json'
        $state = Read-BackupAlertState $path
        $key = (@($Health.severity)+@($Health.conditions)) -join '|'
        if ($key -cne $state.observed) {
            if ($state.observed -or $Health.severity -ne 'Healthy') {
                $conditions = if ($Health.severity -eq 'Healthy') { 'The backup health check passed.' } else { $Health.conditions }
                $state.pending += [pscustomobject]@{id=[guid]::NewGuid().ToString('D');observedUtc=[DateTime]::UtcNow.ToString('yyyy-MM-dd HH:mm:ss');
                    severity=$Health.severity;conditions=@($conditions)}
            }
            $state.observed = $key
            Save-BackupAlertState $path $state
        }
        while ($state.pending.Count) {
            & $Send $state.pending[0]
            $state.pending = @($state.pending | Select-Object -Skip 1)
            Save-BackupAlertState $path $state
        }
    } finally { $lock.Dispose() }
}

function Request-BackupAlertTest([string]$Directory, [guid]$Id) {
    if ([IO.File]::Exists((Join-Path $Directory ('test-'+$Id.ToString('D')+'.json')))) { return }
    $request = Join-Path $Directory ('test-'+$Id.ToString('D')+'.request')
    if (![IO.File]::Exists($request)) {
        try { [IO.File]::Open($request,'CreateNew','Write','None').Dispose() }
        catch [IO.IOException] { if (![IO.File]::Exists($request)) { throw } }
    }
}

function Invoke-BackupAlertTests([string]$Directory, [scriptblock]$Send) {
    foreach ($request in [IO.Directory]::EnumerateFiles($Directory,'test-*.request')) {
        $id = [guid]::Empty
        $name = [IO.Path]::GetFileNameWithoutExtension($request).Substring(5)
        if (![guid]::TryParseExact($name,'D',[ref]$id) -or $id -eq [guid]::Empty) { throw 'Invalid backup alert test ID.' }
        Invoke-BackupAlertDelivery $Directory $null $Send $id
        [IO.File]::Delete($request)
    }
}
