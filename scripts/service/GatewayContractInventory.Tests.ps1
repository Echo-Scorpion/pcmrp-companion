# Offline check against the actual generated contract. Run with the reviewed
# Framework build, without an installed gateway, credentials or a server.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Library,
    [Parameter(Mandatory)][ValidatePattern('^[A-F0-9]{64}$')][string]$Sha256
)
$ErrorActionPreference = 'Stop'
$contract = Join-Path $PSScriptRoot '../../contracts/service/openapi.json'
$document = Get-Content -LiteralPath $contract -Raw -Encoding UTF8 | ConvertFrom-Json
$expected = @(foreach ($path in $document.paths.PSObject.Properties) {
    foreach ($op in $path.Value.PSObject.Properties) {
        $op.Name.ToUpperInvariant() + ' ' + $path.Name
    }
})
$verify = Join-Path $PSScriptRoot 'Test-CompanionGatewayContract.ps1'
$output = & "$env:SystemRoot\System32\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -File $verify -Library $Library -Sha256 $Sha256
if ($LASTEXITCODE -ne 0) { throw 'Gateway verifier rejected the reviewed contract' }
$result = ($output -join [Environment]::NewLine) | ConvertFrom-Json
$seen = @($result.routes | Where-Object expectedAccepted | ForEach-Object { $_.method + ' ' + $_.path })
if ($result.passed -ne $true -or $result.networkOrInstalledOperations -ne $false -or
    $result.gatewaySha256 -cne $Sha256 -or $result.contractSha256 -cne (Get-FileHash -LiteralPath $contract).Hash -or
    $seen.Count -ne $expected.Count -or (Compare-Object ($expected | Sort-Object) ($seen | Sort-Object) -CaseSensitive) -or
    @($result.routes | Where-Object { !$_.expectedAccepted -and !$_.accepted -and $_.passed }).Count -lt 8) {
    throw 'Verify every published operation and the negative cases'
}
"Verified $($seen.Count) service operations and the rejected requests."
