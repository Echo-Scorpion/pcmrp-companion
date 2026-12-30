# The caller supplies only synthetic diagnostic and history files in its pytest directory.
$ErrorActionPreference = 'Stop'
$scripts = Join-Path $PSScriptRoot '../../../scripts'
foreach ($name in @('HostPackage', 'HostSecurity', 'HostRuntime')) {
    . (Join-Path $scripts "probes/policy-service/$name.ps1")
}
foreach ($name in @('HostRuntime', 'HostSourceObservation', 'HostSourceFailure')) {
    . (Join-Path $scripts "service/$name.ps1")
}

$base = (Get-Location).Path
$inputs = Read-PilotJson (Join-Path $base 'inputs.json')
$decisions = @{}
foreach ($case in $inputs.cases) {
    $root = Join-Path $base $case.name
    $owner = @{ root = $root; ids = $inputs.ids }
    $reader = @{ captures = (Join-Path $root 'captures'); configuration = @{ sid = $inputs.sid } }
    $path = Join-Path $reader.captures $case.diagnostic
    $evidence = @{
        previousStateSha256 = $case.checkpoint
        entries = @(@{
            directory = $false
            name = $case.diagnostic
            files = @(@{ sha256 = (Get-FileHash -LiteralPath $path).Hash })
        })
    }
    try {
        Assert-CompanionScheduledCaptureFailure $owner $reader $evidence (Join-Path $root 'admin/source-failures')
        $decisions[$case.name] = 'permitted'
    } catch {
        # The test checks the exact refusal. An unrelated exception cannot count as a safe stop.
        $decisions[$case.name] = $_.Exception.Message
    }
}
ConvertTo-Json -InputObject $decisions -Compress
