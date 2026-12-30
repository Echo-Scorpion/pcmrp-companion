#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$ArtifactsPath,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [ValidatePattern('^[0-9A-Fa-f]{40}$')][string]$PublisherThumbprint
)
$ErrorActionPreference='Stop'
Set-StrictMode -Version Latest

# Build into an isolated publish folder. Neither a server nor a password belongs here.
$publish=[IO.Path]::GetFullPath($OutputDirectory)
$artifacts=[IO.Path]::GetFullPath($ArtifactsPath)
$leaf='UTEM.Vault.Reader.exe'
$destination=Join-Path $publish $leaf
if(Test-Path -LiteralPath $publish) {
    $root=Get-Item -LiteralPath $publish -Force
    if(-not $root.PSIsContainer -or ($root.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The reader requires an ordinary output folder.'
    }
    foreach($entry in Get-ChildItem -LiteralPath $publish -Force) {
        if($entry.Name -cne $leaf -or $entry.PSIsContainer -or ($entry.Attributes -band [IO.FileAttributes]::ReparsePoint)){
            throw 'The reader requires a dedicated output folder.'
        }
    }
}
# Sign a fresh copy on the output volume. Never sign an earlier build again or
# let an incremental publish overwrite a verified reader that may be in use.
$null=[IO.Directory]::CreateDirectory($publish)
$stage=Join-Path (Split-Path -LiteralPath $publish) ('reader-' + [Guid]::NewGuid().ToString('N'))
$program=Join-Path $stage $leaf
& dotnet publish (Join-Path $PSScriptRoot 'direct/Direct.csproj') -c Release -r win-x64 --no-self-contained --artifacts-path $artifacts --output $stage --disable-build-servers -m:1 -p:UseSharedCompilation=false -p:PublishSingleFile=true -p:DebugType=None -p:DebugSymbols=false -v:q
if($LASTEXITCODE -ne 0){ throw 'Cannot build the Vault reader.' }
$files=@(Get-ChildItem -LiteralPath $stage -Force)
if($files.Count -ne 1 -or $files[0].Name -cne $leaf -or $files[0].PSIsContainer -or
    ($files[0].Attributes -band [IO.FileAttributes]::ReparsePoint)) {
    throw 'The signed reader must be a single file without any Autodesk assemblies.'
}

function Assert-ReaderExit([string]$Argument,[int]$Expected) {
    $test=Start-Process -FilePath $program -ArgumentList $Argument -WindowStyle Hidden -Wait -PassThru
    if($test.ExitCode -ne $Expected) { throw "Unexpected offline reader result $($test.ExitCode)." }
}
Assert-ReaderExit '--check-sdk' 0
Assert-ReaderExit 'invalid' 2
Assert-ReaderExit ([string]$PID) 3

if ($PublisherThumbprint) {
    . (Join-Path $PSScriptRoot '../release/companion/ReleaseManifest.ps1')
    . (Join-Path $PSScriptRoot '../release/companion/ReleaseAuthenticode.ps1')
    $cert=Get-Item -LiteralPath "Cert:\CurrentUser\My\$PublisherThumbprint"
    if(-not $cert.HasPrivateKey) { throw 'Sign the reader on the enrolled release laptop.' }
    $null=Set-AuthenticodeSignature -FilePath $program -Certificate $cert -HashAlgorithm SHA256
    Assert-CompanionAuthenticode $program (Get-CompanionCertificatePin $cert)
    Assert-ReaderExit '--check-sdk' 0
}
if([IO.File]::Exists($destination)) {
    [IO.File]::Replace($program,$destination,[NullString]::Value)
} else {
    [IO.File]::Move($program,$destination)
}
[IO.Directory]::Delete($stage)
Write-Host 'Vault reader verified against installed SDK components. No login or server access.'
