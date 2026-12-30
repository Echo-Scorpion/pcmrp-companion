#requires -Version 5.1
$ErrorActionPreference = 'Stop'
$output = Join-Path $PSScriptRoot 'build'
New-Item -ItemType Directory -Path $output -Force | Out-Null
$compiler = Join-Path $env:windir 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$source = Join-Path $PSScriptRoot 'ProbeHandler.cs'
& $compiler /nologo /target:library /warnaserror /r:System.Web.dll /r:System.Configuration.dll ("/out:" + (Join-Path $output 'Pcmrp.AuthProof.dll')) $source
if ($LASTEXITCODE -ne 0) { throw 'Handler compile failed.' }
& $compiler /nologo /target:exe /warnaserror /r:System.Web.dll /r:System.Configuration.dll ("/out:" + (Join-Path $output 'ProbeTests.exe')) $source (Join-Path $PSScriptRoot 'ProbeHandler.Tests.cs')
if ($LASTEXITCODE -ne 0) { throw 'Fixture compile failed.' }
& (Join-Path $output 'ProbeTests.exe')
if ($LASTEXITCODE -ne 0) { throw 'Handler fixture checks failed.' }
