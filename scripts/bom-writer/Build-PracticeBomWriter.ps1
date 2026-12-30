[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $ProviderDll,
    [Parameter(Mandatory)][string] $OutputDirectory,
    [switch] $DetachedPreview
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Get-LocalBuildPath([string] $Path) {
    $full = [System.IO.Path]::GetFullPath($Path)
    $systemRoot = [System.IO.Path]::GetPathRoot($env:SystemRoot)
    if (-not $full.StartsWith($systemRoot, [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The practice writer must be built on the system drive.'
    }
    $item = $full
    while ($item) {
        if ((Test-Path -LiteralPath $item) -and
            ((Get-Item -Force -LiteralPath $item).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'The practice build cannot traverse a reparse point.'
        }
        $item = [IO.Path]::GetDirectoryName($item)
    }
    return $full
}

$provider = Get-LocalBuildPath $ProviderDll
$output = Get-LocalBuildPath $OutputDirectory
# Microsoft Visual FoxPro 9.0 SP2, extracted from the signed 1.2 MSI.
$providerHash = '6C246C39A0DE062C6E238B788B050B226B8B1E03EDFD834C9010F3A1E5727BD5'
if ((Get-FileHash -LiteralPath $provider -Algorithm SHA256).Hash -ne $providerHash) {
    throw 'The provider differs from the qualified Microsoft DLL.'
}

$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
$source = @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.cs' -File | Sort-Object Name)
if (-not $source.Count) { throw 'Missing BOM writer source.' }
[IO.Directory]::CreateDirectory($output) | Out-Null
$binary = Get-LocalBuildPath (Join-Path $output 'Pcmrp.BomWriter.exe')
$library = Get-LocalBuildPath (Join-Path $output 'vfpoledb.dll')
$manifest = Join-Path $PSScriptRoot 'app.manifest'
. (Join-Path $PSScriptRoot 'Framework451.ps1')
$references = Get-BomFramework451Arguments @('mscorlib','System','System.Core','System.Data','System.Web.Extensions','System.Xml')
$options = @()
if ($DetachedPreview) { $options += '/define:COMPANION_DETACHED_PREVIEW' }
& $compiler @references @options /nologo /target:exe /optimize+ /platform:x86 "/win32manifest:$manifest" "/out:$binary" @($source.FullName)
if ($LASTEXITCODE -ne 0) { throw "BOM writer compilation failed ($LASTEXITCODE)." }
if (-not $provider.Equals($library, [StringComparison]::OrdinalIgnoreCase)) {
    Copy-Item -LiteralPath $provider -Destination $library -Force
}
[pscustomobject]@{
    writer = $binary
    writer_sha256 = (Get-FileHash -LiteralPath $binary -Algorithm SHA256).Hash
    provider_sha256 = (Get-FileHash -LiteralPath $library -Algorithm SHA256).Hash
}
