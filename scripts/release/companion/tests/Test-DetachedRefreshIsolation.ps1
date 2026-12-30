# Private controller for qualify_refresh_rehearsal.py. The scheduler definition uses
# Windows' native XML parser, with no OS task registration. Machine service, key
# store, IIS manager and network acquisition adapters are limited to this directory.
[CmdletBinding()]
param([Parameter(Mandatory)][string]$Directory,
      [Parameter(Mandatory)][ValidateSet('Initialize','Tick','Disable','DriftSite','DriftPool','DriftBinding','DriftOwner')][string]$Action)
$ErrorActionPreference='Stop'
foreach ($module in 'Microsoft.PowerShell.Management','Microsoft.PowerShell.Utility','Microsoft.PowerShell.Security') {
    Import-Module (Join-Path $PSHOME "Modules/$module/$module.psd1") -ErrorAction Stop
}
$root=(Get-Item -LiteralPath $Directory).FullName
if ([IO.Path]::GetDirectoryName($root) -ine [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\') -or
    [IO.Path]::GetFileName($root) -cnotmatch '^companion-refresh-[a-zA-Z0-9_-]+$') { throw 'A private qualification directory is required.' }
$service=Join-Path $PSScriptRoot '../../../service'
foreach ($name in 'HostPackage','HostRuntime','HostSecurity','HostIis') { . (Join-Path $service "../probes/policy-service/$name.ps1") }
foreach ($name in 'HostRuntime','HostInstallation','HostGateway','HostGatewayLifecycle','HostRefresh','HostAcquisition','HostSource','HostSourceRetention','HostSourceCycle',
    'HostSourceObservation','HostSourceScheduleTask','HostSourceScheduleRebind','HostSourceSchedule') { . (Join-Path $service "$name.ps1") }
Assert-PilotPath $root
$control=Join-Path $root 'control'
$drift=$Action.StartsWith('Drift')
if ($drift) {
    $baseline=$control
    $control=Join-Path $root ('control-'+$Action)
    if (Test-Path -LiteralPath $control) { throw 'Private drift case already exists.' }
    Copy-Item -Recurse -LiteralPath $baseline -Destination $control
}
$config=Join-Path $control 'applicationHost.config'
$statePath=Join-Path $control 'state.json'
$scheduleDir=Join-Path $control 'admin/source-schedule'
$taskPath=Join-Path $scheduleDir 'task.xml'
$runner=Join-Path $control 'fixture-controller.ps1'
$baseXml='<configuration><system.applicationHost><applicationPools><add name="Existing"/></applicationPools><sites><site name="Existing"><bindings><binding protocol="https" bindingInformation="127.0.0.1:20001:"/></bindings></site></sites></system.applicationHost></configuration>'
$testGeneration='a'*64
$testPackage='B'*64
function Save-FixtureState { [IO.File]::WriteAllText($statePath,($state|ConvertTo-Json -Depth 8)) }
function Save-FixtureTask($Definition) { [IO.File]::WriteAllText($taskPath,$Definition.XmlText) }
function Read-FixtureTask {
    $definition=$scheduler.NewTask(0)
    $definition.XmlText=[IO.File]::ReadAllText($taskPath)
    if ($definition.Triggers.Item(1).Repetition.Interval -cne 'PT30M') { throw 'Fixture cadence changed.' }
    $task=[pscustomobject]@{Definition=$definition;File=$taskPath}
    $task|Add-Member ScriptProperty Enabled { $this.Definition.Settings.Enabled } {
        param($enabled)
        $this.Definition.Settings.Enabled=$enabled
        [IO.File]::WriteAllText($this.File,$this.Definition.XmlText)
    }
    return $task
}
$scheduler=Get-CompanionSourceScheduler
if ($Action -ceq 'Initialize') {
    if (Test-Path -LiteralPath $control) { throw 'Fixture already initialized.' }
    foreach ($dir in 'admin/gateway','admin/source-schedule','admin/inputs','backend','site','previous/source','reader/captures') {
        $null=New-Item -ItemType Directory -Path (Join-Path $control $dir) -Force
    }
    [IO.File]::WriteAllText($config,$baseXml)
    $state=@{app=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D');prior=[guid]::NewGuid().ToString('N');
        token=[guid]::NewGuid().ToString('N');layout=(Read-OtherIisLayout $config 'PCMRP-Companion')}
    Save-FixtureState
    foreach ($file in 'admin/gateway/operation.lock','admin/source-capture.json','server.cer','admin/inputs/signing-public.cer','fixture-controller.ps1') {
        [IO.File]::WriteAllText((Join-Path $control $file),'synthetic local fixture')
    }
    [IO.File]::WriteAllText((Join-Path $control 'site/audience.txt'),('urn:pcmrp:companion:'+([guid]$state.app).ToString('N')))
    $record=@{schema='companion-source-schedule-2';instanceId=$state.app;startBoundary=[datetime]::UtcNow.AddMinutes(1).ToString('o');runner=$runner}
    $task=New-CompanionSourceScheduleDefinition $scheduler $record
    $task.Settings.Enabled=$true
    Save-FixtureTask $task
    $served=Join-Path $control ('generations/'+$state.prior+'/source')
    $null=New-Item -ItemType Directory -Path $served -Force
    foreach ($name in 'PARTMAST.DBF','PARTMAST.FPT','BOM.DBF','BOM.FPT','SALES.DBF','INVOICE.DBF','PURCHASE.DBF') {
        $from=Join-Path $control ('previous/source/'+$name)
        [IO.File]::WriteAllText($from,('private fixture '+$name))
        if ($name -in @('BOM.DBF','BOM.FPT')) { [IO.File]::Copy($from,(Join-Path $served $name)) }
    }
    '{"initialized":true}'
    return
}
Assert-PilotPath $statePath
$state=Read-PilotJson $statePath
if ($Action -ceq 'Disable') { (Read-FixtureTask).Enabled=$false; '{"disabled":true}';return }
if ($drift) {
    (Read-FixtureTask).Enabled=$true
    $xml=switch -CaseSensitive ($Action) {
        'DriftSite' { $baseXml.Replace('</sites>','<site name="Unrelated"/></sites>') }
        'DriftPool' { $baseXml.Replace('</applicationPools>','<add name="Unrelated"/></applicationPools>') }
        'DriftBinding' { $baseXml.Replace('127.0.0.1:20001:', '127.0.0.1:20002:') }
        'DriftOwner' { $baseXml }
    }
    [IO.File]::WriteAllText($config,$xml)
}
$owner=@{root=$control;ids=@{app=$state.app;source=$state.source};backendCertificate=$testPackage;
    state=@{token=$state.token;identities=@{pool='TEST-POOL'};address='192.0.2.18';packageIdentity=$testPackage;existingLayoutSha256=$state.layout}}
$gateway=@{token=$state.token;poolSid='TEST-POOL';address=$owner.state.address;backendCertificate=$testPackage;phase='ready';preparations=@{}}
function Read-CompanionSourceScheduleTaskOwner($Owner) { @{task=(Read-FixtureTask);directory=$scheduleDir} }
function Read-CompanionSourceSchedule($Owner) { Read-CompanionSourceScheduleTaskOwner $Owner }
function Read-CompanionInstalledIdentity { $owner }
function Read-CompanionInstalledOwner { $owner }
function Read-CompanionGatewayEnrollment { $gateway }
function Assert-PilotDescriptor {}
function Assert-PilotTreeAccess {}
function New-PilotDescriptor { return $null }
function New-PilotDirectory($Path,$Descriptor) { $null=New-Item -ItemType Directory -Path $Path }
function Read-PilotHostCertificate($Kind) {
    $leaf=if($Kind -ceq 'signing'){'admin/inputs/signing-public.cer'}else{'server.cer'}
    $file=Join-Path $control $leaf
    @{keyPath=$file;sha256=(Get-FileHash -LiteralPath $file).Hash}
}
function New-PilotIisManager { [IO.MemoryStream]::new() }
function Assert-PilotIisConfiguration {}
function Get-PilotIisConfigPath { $config }
function Read-PilotIisState { @{siteState='Started';poolState='Started';publicAdmitted=$true;blockEffective=$true} }
function Get-CimInstance([string]$ClassName,[string]$Filter,[string]$ErrorAction) {
    if ($ClassName -cne 'Win32_Service') { throw 'Unexpected private CIM adapter query.' }
    foreach ($profile in 'app','database') {
        $spec=Get-CompanionServiceProfile $profile
        if ($Filter -ceq ("Name='"+$spec.name+"'")) {
            $account=if ($Action -ceq 'DriftOwner' -and $profile -ceq 'app') {'unrelated-service'}else{'NT SERVICE\'+$spec.name}
            return @{State='Running';Name=$spec.name;PathName=('"'+(Join-Path $control $spec.executable)+'"');StartName=$account}
        }
    }
    throw 'Unrecognized private service.'
}
function Read-CompanionReady { @{boot_id=$state.app;generation_id=$testGeneration} }
function Get-CompanionSourceCapacity { @{state='available'} }
function Read-CompanionSourceCycleState { @{sha256=('f'*64);state=@{cursor='14';lastRequest=$state.prior;retainedRequests=@()}} }
function Read-CompanionSourceRetentionPolicy {}
function Read-CompanionSourceReader { @{captures=(Join-Path $control 'reader/captures');status=@{enabled=$false;running=0}} }
function Open-CompanionReaderLock { [IO.MemoryStream]::new() }
function Read-CompanionPreparedSource {
    $previous=Join-Path $control 'previous/source'
    $files=@(Get-ChildItem -LiteralPath $previous -File | ForEach-Object {
        @{name=$_.Name;bytes=$_.Length;sha256=(Get-FileHash -LiteralPath $_.FullName).Hash;lastWriteUtcTicks=$_.LastWriteTimeUtc.Ticks}
    })
    @{source=(Join-Path $control 'previous');prepared=@{generationId=$testGeneration};sealed=@{metadata=@{
        partMasterProjection='partmast-native-revision-v3';receipt=@{files=$files;storedByteIdentityVerified=$true;receiptSha256=('e'*64)}}}}
}
function Invoke-CompanionSourceAcquisition($Owner,$Request) {
    $working=Join-Path $control ('reader/captures/'+$Request)
    $acq=Join-Path $control ('admin/source-acquisitions/'+$Request)
    foreach($dir in $working,$acq){$null=New-Item -ItemType Directory -Path $dir -Force}
    $old=Read-CompanionPreparedSource
    foreach($row in $old.sealed.metadata.receipt.files) {
        [IO.File]::Copy((Join-Path $control ('previous/source/'+$row.name)),(Join-Path $working $row.name))
    }
    Write-PilotNewJson (Join-Path $working 'complete.json') @{schema='pcmrp-source-capture-2';files=$old.sealed.metadata.receipt.files;
        capturedAtUtc=[DateTime]::UtcNow.ToString('o');sourceWriteAccessRequested=$false;twoReadPassesMatched=$true;captureId=$Request;instanceId=$state.source}
    foreach ($name in 'intent.json','reader-stopped.json','acquired.json') {Write-PilotNewJson (Join-Path $acq $name) @{synthetic=$true}}
}
function Read-CompanionSourceAcquisition($Owner,$Request) {
    $file=Join-Path $control ('reader/captures/'+$Request+'/complete.json')
    @{captureId=$Request;receiptSha256=(Get-FileHash -LiteralPath $file).Hash.ToLowerInvariant()}
}
$observation=Join-Path $control 'admin/source-last-checked.json'
$before=if(Test-Path -LiteralPath $observation){(Get-FileHash -LiteralPath $observation).Hash}
try {
    $result=Invoke-CompanionSourceScheduleTick $owner
    if ($drift) { throw 'Unexpectedly admitted drift.' }
    $outcome=if($result.status -ceq 'skipped'){$result.reason}else{$result.status}
    if ($outcome -ceq 'unchanged' -and ((Read-PilotJson $observation).requestId -cne $result.requestId -or
        (Get-FileHash -LiteralPath $observation).Hash -ceq $before)) { throw 'No fresh capture observation.' }
} catch {
    if (-not $drift -or (Read-FixtureTask).Enabled -or -not (Test-Path -LiteralPath (Join-Path $scheduleDir 'failure.json'))) { throw }
    $category=if ($Action -ceq 'DriftOwner') {'app-readiness'}else{'iis-layout'}
    if ((Read-PilotJson (Join-Path $scheduleDir 'failure.json')).error -cne ('Scheduled source refresh requires verified backend readiness ('+$category+').')) { throw 'Unexpected retained readiness category.' }
    if ((Get-FileHash -LiteralPath $observation).Hash -cne $before) { throw 'Drift was allowed to acquire.' }
    $outcome='failed-closed'
}
@{outcome=$outcome;enabled=(Read-FixtureTask).Enabled}|ConvertTo-Json -Compress
