[CmdletBinding()]
param([Parameter(Mandatory)][string]$OutputDirectory)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$build = [IO.Path]::GetFullPath($OutputDirectory)
function Build-VaultProject([string]$Name) {
    $path = Join-Path $PSScriptRoot $Name
    & dotnet build $path -c Release --artifacts-path $build --disable-build-servers -m:1 -p:UseSharedCompilation=false -v:q
    if ($LASTEXITCODE -ne 0) { throw "Could not build $Name" }
}
Build-VaultProject 'tests/Check.csproj'
& (Join-Path $build 'bin/Check/release/Check.exe')
if ($LASTEXITCODE -ne 0) {throw 'The offline library scenarios failed.'}
Build-VaultProject 'Companion.Vault.csproj'
Build-VaultProject 'host/Host.csproj'
& (Join-Path $build 'bin/Host/release/Host.exe') (Join-Path $build 'bin/Companion.Vault/release')
if ($LASTEXITCODE -ne 0) {throw 'The installed Vault Client did not resolve the manifest.'}
Build-VaultProject 'model-tests/Models.csproj'
& (Join-Path $build 'bin/Models/release/Models.exe')
if ($LASTEXITCODE -ne 0) {throw 'Vault model projection checks failed.'}
& (Join-Path $PSScriptRoot 'Build-VaultReader.ps1') -ArtifactsPath $build -OutputDirectory (Join-Path $build 'standalone-reader')
