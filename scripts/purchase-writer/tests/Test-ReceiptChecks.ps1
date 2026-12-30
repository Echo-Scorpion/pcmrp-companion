# Run isolated order, proof and receipt checks. Only the in-memory test store
# is compiled. No provider, database path or enrollment is used.
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$writer = Split-Path -Parent $PSScriptRoot
$common = Join-Path (Split-Path -Parent $writer) 'bom-writer'
. (Join-Path $common 'Framework451.ps1')
$references = Get-BomFramework451Arguments @('mscorlib','System','System.Core','System.Data','System.Web.Extensions','System.Xml')
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework\v4.0.30319\csc.exe'
$sources = @(
    (Join-Path $common 'FileGuards.cs'),
    (Join-Path $common 'WriterModel.cs'),
    (Join-Path $writer 'Row.cs'),
    (Join-Path $writer 'Document.cs'),
    (Join-Path $writer 'OrderEffects.cs'),
    (Join-Path $writer 'Proof.cs'),
    (Join-Path $writer 'ReceiptChecks.cs'),
    (Join-Path $writer 'Receiving.cs'),
    (Join-Path $PSScriptRoot 'OrderChecks.cs'),
    (Join-Path $PSScriptRoot 'ReceiptChecks.cs')
)
$binary = Join-Path ([IO.Path]::GetTempPath()) ("Companion-ReceiptChecks-" + [Guid]::NewGuid().ToString('N') + '.exe')
try {
    & $compiler @references /nologo /target:exe /platform:x86 "/out:$binary" @sources
    if ($LASTEXITCODE -ne 0) { throw 'Could not compile the synthetic receipt checks.' }
    & $binary
    if ($LASTEXITCODE -ne 0) { throw 'Synthetic receipt checks failed.' }
} finally {
    if (Test-Path -LiteralPath $binary -PathType Leaf) {
        Remove-Item -LiteralPath $binary -Force
    }
}
