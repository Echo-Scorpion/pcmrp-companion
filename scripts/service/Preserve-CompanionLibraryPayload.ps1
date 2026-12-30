param(
    [Parameter(Mandatory=$true)][string]$ExpectedAddress,
    [Parameter(Mandatory=$true)][string]$PreviousSha256,
    [Parameter(Mandatory=$true)][string]$NextSha256,
    [Parameter(Mandatory=$true)][string]$Journal,
    [Parameter(Mandatory=$true)][string]$Recovery
)
$ErrorActionPreference='Stop';$ProgressPreference='SilentlyContinue'
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')){
    . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1'))
}
foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
    'HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostLibraryPayload','HostLibraryPayloadRecovery')){
    . (Join-Path $PSScriptRoot ($name+'.ps1'))
}
$owner=Read-CompanionInstalledIdentity $ExpectedAddress $PreviousSha256
$directory=Join-Path $owner.root 'admin/gateway'
Assert-PilotPath $directory;Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
$path=Join-Path $directory 'operation.lock'
Assert-PilotSingleFile $path
$lock=[IO.FileStream]::new($path,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
try{Preserve-CompanionLibraryPayload $Journal $Recovery $ExpectedAddress $PreviousSha256 $NextSha256 | ConvertTo-Json -Depth 6}
finally{$lock.Dispose()}
