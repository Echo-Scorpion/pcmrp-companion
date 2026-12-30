# Exercise the real traversal in isolated pytest trees. Model the archivist by
# retiring synthetic files between enumeration and metadata lookup. No service,
# database, installed ACL, scheduled task or user profile is inspected.
$ErrorActionPreference = 'Stop'
$scripts = Join-Path $PSScriptRoot '../../../scripts/probes/policy-service'
. (Join-Path $scripts 'HostPackage.ps1')
. (Join-Path $scripts 'HostSecurity.ps1')

$base = (Get-Location).Path
$normalPlan = @{ '' = @{ grants = @{}; inherit = $true } }
$decisions = @{}

function Assert-PilotPath([string]$Path) {
    if ($Path -ceq $script:marker -and $script:rotations -lt $script:trial.turns) {
        if (-not $Path.StartsWith($script:tree + '\', [StringComparison]::OrdinalIgnoreCase)) {
            throw 'Unexpected test marker'
        }
        $script:rotations++
        $retired = Join-Path $base ($script:trial.key + '-old-' + $script:rotations)
        [IO.File]::Move($Path, $retired)
        if (-not $script:trial.omit) {
            $next = $script:rotations.ToString('X24')
            if ($Path.EndsWith('.ready') -or $Path.EndsWith('.done')) { $next += '.done' }
            $script:marker = Join-Path ([IO.Path]::GetDirectoryName($Path)) $next
            [IO.File]::WriteAllText($script:marker, '')
        }
    }
    $null = Get-Item -LiteralPath $Path -ErrorAction Stop
}

# Model only the answer of the descriptor check. Count an accepted replacement
# only if traversal actually looked at the new file.
function Assert-PilotSingleFile([string]$Path) {
    if (-not [IO.File]::Exists($Path)) { throw 'Missing test file' }
}
function Get-Acl($LiteralPath) { return $LiteralPath }
function Assert-PilotDescriptor($Acl) {
    if ([IO.Path]::GetFileName($Acl) -ceq 'kept') { $script:neighbour = $true }
    if ($Acl -ceq $script:marker -and $script:rotations -gt 0) {
        if ($script:trial.reject) { throw 'Unverified replacement' }
        $script:seen = $true
    }
}

foreach ($script:trial in (Get-Content -LiteralPath (Join-Path $base 'inputs.json') -Raw | ConvertFrom-Json)) {
    if ($trial.key -cnotmatch '^tree-[0-9]+$') { throw 'Invalid test key' }
    $script:tree = Join-Path $base $trial.key
    $files = @(Get-ChildItem -LiteralPath $tree -Recurse -File | Where-Object { $_.Name -cne 'kept' })
    if ($files.Count -ne 1 -or $files[0].Length -ne 0) { throw 'Expected one new test marker' }
    $script:marker = $files[0].FullName
    $script:seen = $false
    $script:neighbour = $false
    $script:rotations = 0
    try {
        $n = Assert-PilotTreeAccess $tree '' $normalPlan -CountEntries -AllowWalTurnover:$trial.enabled
        $decisions[$trial.key] = @($n, $neighbour, $seen, $rotations)
    } catch [System.Management.Automation.ItemNotFoundException] {
        $decisions[$trial.key] = 'missing'
    } catch {
        if ($_.Exception.Message -cne 'Unverified replacement') { throw }
        $decisions[$trial.key] = 'refused'
    }
}
ConvertTo-Json -InputObject $decisions -Compress
