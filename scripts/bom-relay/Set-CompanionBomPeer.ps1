#requires -Version 5.1
[CmdletBinding(DefaultParameterSetName='Stage')]
param(
    [Parameter(Mandatory,ParameterSetName='Stage')][switch]$Stage,
    [Parameter(Mandatory,ParameterSetName='Open')][switch]$Open,
    [Parameter(Mandatory,ParameterSetName='Routine')][switch]$EnableRoutine,
    [Parameter(Mandatory,ParameterSetName='Close')][switch]$Close,
    [Parameter(Mandatory,ParameterSetName='Stage')][ValidatePattern('^[a-zA-Z0-9][a-zA-Z0-9.-]{0,252}$')][string]$DataHost,
    [Parameter(Mandatory,ParameterSetName='Stage')][ValidateRange(1,65535)][int]$Port,
    [Parameter(Mandatory,ParameterSetName='Stage')][string]$ServerCertificate,
    [Parameter(Mandatory,ParameterSetName='Stage')][ValidatePattern('^[A-F0-9]{64}$')][string]$ServerCertificateSha256,
    [Parameter(Mandatory,ParameterSetName='Stage')][guid]$CompanyTargetId,
    [Parameter(Mandatory,ParameterSetName='Open')][string]$DataHostWindow,
    [Parameter(Mandatory,ParameterSetName='Open')][ValidatePattern('^[A-F0-9]{64}$')][string]$WindowSha256,
    [Parameter(Mandatory,ParameterSetName='Routine')][string]$DataHostPolicy,
    [Parameter(Mandatory,ParameterSetName='Routine')][ValidatePattern('^[A-F0-9]{64}$')][string]$PolicySha256
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot '../bom-writer/ExistingBomHost.ps1')
$backend=Join-Path $env:ProgramData 'PCMRPCompanionService\backend'
Assert-BomBackend $backend $false
foreach ($directory in @($backend,(Split-Path -Parent $backend))) {
    $acl=Get-Acl -LiteralPath $directory
    $administrators=@('S-1-5-18','S-1-5-32-544')
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $administrators) {
        throw 'The shared-service enrollment must be owned by Administrators or SYSTEM.'
    }
    $write=[Security.AccessControl.FileSystemRights]'Write,Delete,DeleteSubdirectoriesAndFiles,ChangePermissions,TakeOwnership'
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $administrators -and ($rule.FileSystemRights -band $write)) {
            throw 'The shared-service enrollment allows another identity to replace its controls.'
        }
    }
}
$service=Get-CimInstance Win32_Service -Filter "Name='PCMRPCompanion'"
if (-not $service -or $service.StartName -ne 'NT SERVICE\PCMRPCompanion') { throw 'Run on the shared Companion host.' }
$sid=([Security.Principal.NTAccount]::new($service.StartName)).Translate([Security.Principal.SecurityIdentifier]).Value
$peer=Join-Path $backend 'bom-peer'
$route=Join-Path $backend 'bom-release-remote.json'
$grants=@{$sid='ReadAndExecute'}
. (Join-Path $PSScriptRoot 'BomPeerIdentity.ps1')
if ($Close) {
    if (Test-Path -LiteralPath $route) {
        Assert-PilotSingleFile $route
        [IO.File]::Move($route,(Join-Path $backend ('bom-remote-closed-'+[guid]::NewGuid().ToString('N')+'.json')))
    }
    return
}
foreach ($name in @('bom-release-production.json','bom-release-practice.json','bom-release-remote.json')) {
    if (Test-Path -LiteralPath (Join-Path $backend $name)) { throw 'Close the current writer before enrolling a route.' }
}
if ($Stage) {
    if (Test-Path -LiteralPath $peer) { throw 'An existing data host enrollment is present.' }
    Assert-PilotSingleFile $ServerCertificate
    $cert=[Security.Cryptography.X509Certificates.X509Certificate2]::new($ServerCertificate)
    if ((Get-BytesHash $cert.RawData) -cne $ServerCertificateSha256 -or $CompanyTargetId -eq [guid]::Empty) { throw 'Unexpected data host certificate or company ID.' }
    $staging=Join-Path $backend ('bom-peer-'+[guid]::NewGuid().ToString('N'))
    New-PilotDirectory $staging (New-PilotDescriptor $true $grants)
    $pin=New-ClientLeaf $staging
    Write-Pem (Join-Path $staging 'server.pem') 'CERTIFICATE' $cert.RawData
    $settings=[ordered]@{host=$DataHost;port=$Port;server_certificate_sha256=$ServerCertificateSha256;target_id=$CompanyTargetId.ToString('D')}
    [IO.File]::WriteAllText((Join-Path $staging 'peer.json'),($settings|ConvertTo-Json -Compress))
    foreach($file in (Get-ChildItem -LiteralPath $staging -File)) {
        Assert-PilotDescriptor (Get-Acl -LiteralPath $file.FullName) $false $grants $true $true
    }
    [IO.Directory]::Move($staging,$peer)
    return [pscustomobject]@{client_certificate_sha256=$pin;state='enrolled_closed'}
}
Assert-PilotDescriptor (Get-Acl -LiteralPath $peer) $true $grants
$settings=Get-Content -Raw -LiteralPath (Join-Path $peer 'peer.json') | ConvertFrom-Json
if ($EnableRoutine) { $sourceFile=$DataHostPolicy; $expectedHash=$PolicySha256 }
else { $sourceFile=$DataHostWindow; $expectedHash=$WindowSha256 }
Assert-PilotSingleFile $sourceFile
$raw=[IO.File]::ReadAllBytes($sourceFile)
if ($raw.Length -gt 8192 -or (Get-BytesHash $raw) -cne $expectedHash) { throw 'Data host enrollment changed.' }
$window=[Text.Encoding]::UTF8.GetString($raw) | ConvertFrom-Json
if ($window.target_id -cne $settings.target_id) { throw 'Unenrolled company.' }
$binding=[ordered]@{host=$settings.host;port=$settings.port;server_certificate_sha256=$settings.server_certificate_sha256}
if ($EnableRoutine) {
    $required=@('schema','instance_id','source_instance_id','target_id','writer_sha256','data_path','data_identity','service_sid','company_label','release_scope')
    if ($window.schema -cne 'companion-bom-routine-production-1' -or $window.release_scope -cne 'existing_bom' -or
        (Compare-Object $required @($window.PSObject.Properties.Name) -CaseSensitive)) {
        throw 'Expected a routine existing-BOM policy for the enrolled company.'
    }
    $dest=Join-Path $peer 'routine.json'
    $binding.schema='companion-bom-routine-remote-1'
    $binding.policy_sha256=$expectedHash
} else {
    $knownWindow = $window.schema -ceq 'companion-bom-release-production-1' -or ($window.schema -ceq 'companion-ecn-release-production-1' -and
        $window.release_scope -cin @('first_bom','new_bom','create_part','edit_part','edit_part_identity','convert_first_bom'))
    if (-not $knownWindow) { throw 'Expected an enrolled maintenance window.' }
    $dest=Join-Path $peer 'window.json'
    $binding.schema='companion-bom-remote-1'
    $binding.window_sha256=$expectedHash
}
$temp=Join-Path $peer ([guid]::NewGuid().ToString('N')+'.new')
[IO.File]::WriteAllBytes($temp,$raw)
if ([IO.File]::Exists($dest)) { [IO.File]::Replace($temp,$dest,[Management.Automation.Language.NullString]::Value) } else { [IO.File]::Move($temp,$dest) }
$temp=Join-Path $backend ([guid]::NewGuid().ToString('N')+'.new')
[IO.File]::WriteAllText($temp,($binding|ConvertTo-Json -Compress))
[IO.File]::Move($temp,$route)
if ($EnableRoutine) { [pscustomobject]@{state='routine';scope='existing_bom';company=$window.company_label} }
else { [pscustomobject]@{state='bound';parent=$window.allowed_parent;company=$window.company_label;expires=$window.window_end_utc} }
