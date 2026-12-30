[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$Directory,
    [ValidateRange(1, 512)][int]$Limit = 256,
    [ValidatePattern('^(|companion-production-[A-Za-z0-9_.-]+\.cloud\.json)$')][string]$After = '',
    [ValidatePattern('^(\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{7}Z)?$')][string]$CutoffUtc = ''
)

$ErrorActionPreference = 'Stop'
$folder = Get-Item -LiteralPath $Directory
if (!$folder.PSIsContainer -or ($folder.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'Expected a local receipt directory'
}
$cutoff = if ($CutoffUtc) { [DateTimeOffset]::Parse($CutoffUtc).UtcDateTime } else { [DateTime]::UtcNow }
$next = New-Object 'System.Collections.Generic.SortedSet[string]' ([StringComparer]::Ordinal)
foreach ($path in [IO.Directory]::EnumerateFiles($folder.FullName, 'companion-production-*.cloud.json')) {
    $name = [IO.Path]::GetFileName($path)
    if ([StringComparer]::Ordinal.Compare($name, $After) -le 0) { continue }
    if ($next.Count -eq $Limit -and [StringComparer]::Ordinal.Compare($name, $next.Max) -ge 0) { continue }
    if ([IO.File]::GetLastWriteTimeUtc($path) -gt $cutoff) { continue }
    [void]$next.Add($name)
    if ($next.Count -gt $Limit) { [void]$next.Remove($next.Max) }
}

$rows = @(foreach ($name in $next) {
    $info = Get-Item -LiteralPath (Join-Path $folder.FullName $name)
    if ($name -cnotmatch '^companion-production-[A-Za-z0-9_.-]+\.cloud\.json$' -or
        ($info.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $info.Length -gt 65536 -or $info.LastWriteTimeUtc -gt $cutoff) {
        throw 'Unexpected backup receipt file type, date or size'
    }
    $row = Get-Content -LiteralPath $info.FullName -Raw | ConvertFrom-Json
    $expected = $name.Substring(0, $name.Length - '.cloud.json'.Length) + '.pmb'
    if (![string]::Equals($row.source.file, $expected, [StringComparison]::Ordinal)) {
        throw 'Backup receipt filename differs from its encrypted object'
    }
    $row
})
[pscustomobject]@{ cutoffUtc = $cutoff.ToString('o'); rows = $rows } | ConvertTo-Json -Compress -Depth 10
