[CmdletBinding()]
param([Parameter(Mandatory)][string]$OutputDirectory)
$ErrorActionPreference = 'Stop'
$native = Join-Path $PSScriptRoot '../bom-writer'
. (Join-Path $native 'Framework451.ps1')
$references = Get-BomFramework451Arguments @('mscorlib','System','System.Core','System.ServiceProcess','System.Web.Extensions')
$output = [IO.Directory]::CreateDirectory($OutputDirectory).FullName
$binary = Join-Path $output 'Pcmrp.BomRelay.exe'
$compiler = Join-Path $env:SystemRoot 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:exe /optimize+ /platform:x64 "/out:$binary" @references (Join-Path $PSScriptRoot 'BomRelay.cs') (Join-Path $native 'FileGuards.cs') (Join-Path $native 'WriterModel.cs')
if ($LASTEXITCODE -ne 0) { throw 'Data host relay compilation failed.' }
Get-Item -LiteralPath $binary
