[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$ManifestPath)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'Start-WordProofIsolation.ps1') -ManifestPath $ManifestPath -ValidateOnly

$checkDirectory = Join-Path ([IO.Path]::GetTempPath()) ('PCMRP-Isolation-Diagnostics-' + [Guid]::NewGuid().ToString('N'))
New-Item -Path $checkDirectory -ItemType Directory | Out-Null
$failureFile = Join-Path $checkDirectory 'failure.json'
try {
    $reported = $false
    try {
        # Invalid SIDs fail security-descriptor parsing before any station or
        # desktop is created. Exercise the real constructor/error-report path.
        Invoke-WordProofSetup -Nonce 'synthetic-diagnostics' -NormalLogonSid 'invalid-sid' -ElevatedLogonSid 'invalid-sid' -FailureFile $failureFile
    } catch {
        $reported = $true
    }
    if (-not $reported -or -not (Test-Path -LiteralPath $failureFile)) {
        throw 'Setup failure did not retain its underlying Windows error.'
    }
    $record = Get-Content -LiteralPath $failureFile -Raw | ConvertFrom-Json
    $native = @($record.errors | Where-Object { $_.type -eq 'System.ComponentModel.Win32Exception' })
    if ($record.nonce -ne 'synthetic-diagnostics' -or $native.Count -ne 1 -or
        $native[0].nativeErrorCode -le 0 -or $native[0].message -ne 'Create scoped security descriptor') {
        throw 'Setup failure lost the native operation or Windows error code.'
    }
    [pscustomobject]@{
        setupFailureRethrown = $true
        nestedWindowsErrorSaved = $true
        nativeOperation = $native[0].message
        nativeErrorCode = $native[0].nativeErrorCode
        objectsCreated = $false
    } | ConvertTo-Json
} finally {
    if (Test-Path -LiteralPath $failureFile) { Remove-Item -LiteralPath $failureFile }
    Remove-Item -LiteralPath $checkDirectory
}
