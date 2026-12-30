# Build the practice-only writer with the same x86 provider and reference set as BOM release.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string] $ProviderDll,
    [Parameter(Mandatory)][string] $OutputDirectory
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

function Get-PurchaseBuildPath([string] $Value) {
    $path = [IO.Path]::GetFullPath($Value)
    if (-not $path.StartsWith([IO.Path]::GetPathRoot($env:SystemRoot), [StringComparison]::OrdinalIgnoreCase)) {
        throw 'The build requires a local system drive path.'
    }
    for ($p = $path; $p; $p = [IO.Path]::GetDirectoryName($p)) {
        if ((Test-Path -LiteralPath $p) -and
            ((Get-Item -LiteralPath $p -Force).Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'The build cannot traverse a redirected directory.'
        }
    }
    return $path
}

$provider = Get-PurchaseBuildPath $ProviderDll
$output = Get-PurchaseBuildPath $OutputDirectory
if ((Get-FileHash -LiteralPath $provider).Hash -cne '6C246C39A0DE062C6E238B788B050B226B8B1E03EDFD834C9010F3A1E5727BD5') {
    throw 'Use the qualified Microsoft Visual FoxPro OLE DB provider.'
}
[void][IO.Directory]::CreateDirectory($output)
$binary = Get-PurchaseBuildPath (Join-Path $output 'Pcmrp.PurchaseWriter.exe')
$library = Get-PurchaseBuildPath (Join-Path $output 'vfpoledb.dll')
$common = Join-Path (Split-Path $PSScriptRoot -Parent) 'bom-writer'
. (Join-Path $common 'Framework451.ps1')
$references = Get-BomFramework451Arguments @('mscorlib','System','System.Core','System.Data','System.Web.Extensions','System.Xml')
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
$source = @((Join-Path $common 'FileGuards.cs'), (Join-Path $common 'WriterModel.cs')) +
    @(Get-ChildItem -LiteralPath $PSScriptRoot -Filter '*.cs' -File | Sort-Object Name | Select-Object -ExpandProperty FullName)
$manifest = Join-Path $PSScriptRoot 'app.manifest'
& $compiler @references /nologo /target:exe /optimize+ /platform:x86 "/win32manifest:$manifest" "/out:$binary" @source
if ($LASTEXITCODE -ne 0) { throw 'Purchase writer compilation failed.' }
if (-not $provider.Equals($library, [StringComparison]::OrdinalIgnoreCase)) {
    Copy-Item -LiteralPath $provider -Destination $library -Force
}
[pscustomobject]@{ writer = $binary; writer_sha256 = (Get-FileHash -LiteralPath $binary).Hash }
