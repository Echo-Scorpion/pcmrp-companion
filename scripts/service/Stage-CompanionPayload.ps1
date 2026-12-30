param(
    [Parameter(Mandatory=$true)][string]$Bundle,
    [Parameter(Mandatory=$true)][string]$ManifestSha256,
    [Parameter(Mandatory=$true)][string]$ExpectedAddress
)
# Run only from reviewed, hash-verified controls. This enrolls an administrator-
# owned package area and stages inputs; it never installs or starts services.

function Get-CompanionPackageBasePath {
    return Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'PCMRPCompanionPackages'
}

function Assert-CompanionPackageBase([string]$Path) {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Path
    Assert-PilotDescriptor (Get-Acl -LiteralPath $Path) $true
    $record=Join-Path $Path 'ownership.json'
    Assert-PilotSingleFile $record
    Assert-PilotDescriptor (Get-Acl -LiteralPath $record) $false @{} $true $true
    $value=Read-PilotRuntimeJson $record
    if (@($value.PSObject.Properties).Count -ne 3 -or $value.schema -cne 'companion-package-base-1' -or $value.path -cne $Path) {
        throw 'Companion package base differs from its retained ownership.'
    }
    Assert-PilotUuid $value.token 'N'
}

function Invoke-CompanionPayloadStage([string]$Bundle, [string]$ManifestSha256, [string]$ExpectedAddress) {
    $ErrorActionPreference='Stop'
    Assert-PilotAdministrator
    Assert-PilotAssignedAddress $ExpectedAddress
    Assert-PilotPath $Bundle
    if ($ManifestSha256 -cnotmatch '\A[A-F0-9]{64}\z') { throw 'Invalid selected Companion manifest identity.' }
    # Check the selected manifest before enrolling a fresh package area. The
    # stage owner then checks every payload byte before creating its destination.
    $manifest=Join-Path $Bundle 'payload-manifest.json'
    Assert-PilotSingleFile $manifest
    if ((Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash -cne $ManifestSha256) { throw 'Selected Companion manifest changed.' }
    $base=Get-CompanionPackageBasePath
    if (-not (Test-Path -LiteralPath $base)) {
        New-PilotDirectory $base (New-PilotDescriptor $true)
        Write-PilotNewJson (Join-Path $base 'ownership.json') @{schema='companion-package-base-1';path=$base;token=[guid]::NewGuid().ToString('N')}
    }
    Assert-CompanionPackageBase $base
    $destination=Join-Path $base $ManifestSha256
    $result=New-CompanionPayloadStage $Bundle $ManifestSha256 $destination
    return @{staged=$true;receipt=$result;scope='Administrator-protected package files only; no service, IIS, database or source access'}
}

$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot '../probes/policy-service/HostPackage.ps1')
. (Join-Path $PSScriptRoot '../probes/policy-service/HostSecurity.ps1')
. (Join-Path $PSScriptRoot '../probes/policy-service/HostRuntime.ps1')
. (Join-Path $PSScriptRoot 'HostPackage.ps1')
Invoke-CompanionPayloadStage $Bundle $ManifestSha256 $ExpectedAddress | ConvertTo-Json -Depth 5
