# Prepare the employee installer on the release workstation, then expose it after stable promotion.
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot 'ReleaseAuthenticode.ps1')

function Get-CompanionSetupVersion([string]$Path, [string]$PublisherSha256) {
    $file = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    # OneDrive files are cloud reparse points. Reject filesystem links while allowing placeholders.
    if ($file.PSIsContainer -or $file.LinkType -in @('Junction','SymbolicLink')) { throw 'Expected a workstation setup file.' }
    Assert-CompanionAuthenticode $file.FullName $PublisherSha256
    $info = $file.VersionInfo
    if ($info.ProductName -cne 'PCMRP Companion' -or $info.FileDescription -cne 'PCMRP Companion Workstation Setup' -or
        $info.ProductVersion -cnotmatch '^\d+\.\d+\.\d+$') { throw 'Unexpected workstation setup identity.' }
    return [version]$info.ProductVersion
}

function Get-CompanionDestinationSetup($Path, $PublisherSha256, $ReleasesDirectory) {
    if (![IO.File]::Exists($Path)) { return }
    $item = Get-Item -Force -LiteralPath $Path
    if ($item.LinkType -in @('Junction','SymbolicLink')) { throw 'The workstation setup destination is a filesystem link.' }
    try {
        $version = Get-CompanionSetupVersion $Path $PublisherSha256
        return [pscustomobject]@{Version=$version; Damaged=$false}
    } catch {
        # A receipt alone does not prove that the bytes now at this path are ours.
        $original = $_
        $receiptPath = Get-CompanionDeliveryReceiptPath ([pscustomobject]@{ReleasesDirectory=$ReleasesDirectory})
        if (![IO.File]::Exists($receiptPath)) { throw $original }
        $receipt = Get-Content -Raw -LiteralPath $receiptPath | ConvertFrom-Json
        if ($receipt.destination -ine $item.FullName -or $receipt.publisher -cne $PublisherSha256 -or
            $receipt.release.channel -cne 'stable' -or $receipt.release.version -cnotmatch '^\d+\.\d+\.\d+$' -or
            $receipt.setupSha256 -cnotmatch '^[A-F0-9]{64}$' -or $receipt.bytes -le 0) { throw $original }
        $reference = Join-Path $ReleasesDirectory ($receipt.release.version+'\Workstation Setup\Setup.exe')
        Assert-CompanionReleaseFile $reference $receipt.setupSha256 $receipt.bytes
        $info = $item.VersionInfo
        $signature = Get-AuthenticodeSignature -LiteralPath $Path
        $cert = $signature.SignerCertificate
        if (($cert -and (Get-CompanionCertificatePin $cert) -cne $PublisherSha256) -or
            ($info.ProductName -and $info.ProductName -cne 'PCMRP Companion') -or
            ($info.FileDescription -and $info.FileDescription -cne 'PCMRP Companion Workstation Setup') -or
            ($info.ProductVersion -and $info.ProductVersion -cne $receipt.release.version)) { throw $original }
        if (!($cert -and $info.ProductName -and $info.FileDescription -and $info.ProductVersion)) {
            # Truncation can remove the certificate table. Prove the remaining file is
            # exactly a prefix of the last delivered signed wrapper, not another executable.
            if ($item.Length -lt 4096 -or $item.Length -ge $receipt.bytes) { throw $original }
            $stream = [IO.File]::OpenRead($reference)
            $sha = [Security.Cryptography.SHA256]::Create()
            try {
                $buffer = New-Object byte[] 65536
                $remaining = $item.Length
                while ($remaining -gt 0) {
                    $count = $stream.Read($buffer,0,[int][Math]::Min($remaining,$buffer.Length))
                    if ($count -eq 0) { throw $original }
                    $null = $sha.TransformBlock($buffer,0,$count,$buffer,0)
                    $remaining -= $count
                }
                $null = $sha.TransformFinalBlock($buffer,0,0)
                if (([BitConverter]::ToString($sha.Hash)).Replace('-','') -cne (Get-FileHash -LiteralPath $Path).Hash) { throw $original }
            } finally { $sha.Dispose(); $stream.Dispose() }
        }
        return [pscustomobject]@{Version=[version]$receipt.release.version; Damaged=$true}
    }
}

function Read-CompanionSetupPayload($Path, $PublisherSha256, $SevenZip, $Temporary) {
    $guard = [IO.File]::Open($Path, 'Open', 'Read', 'Read')
    try {
        $version = Get-CompanionSetupVersion $Path $PublisherSha256
        $names = @('DesktopInstaller.exe','Setup-Companion.ps1','signed-release.json','signed-enrollment.json','package.json','server.cer')
        $members = @($names | ForEach-Object { '$PLUGINSDIR\'+$_ })
        & $SevenZip e '-y' ('-o'+$Temporary) '--' $Path @members | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'Could not read the signed workstation installer.' }
        $release = Read-CompanionSignedRelease ([IO.File]::ReadAllText((Join-Path $Temporary 'signed-release.json'))) $PublisherSha256 'stable'
        if ($version -ne [version]$release.version) { throw 'Workstation setup version differs from its signed release.' }
        $inner = Join-Path $Temporary 'DesktopInstaller.exe'
        Assert-CompanionReleaseFile $inner $release.installerSha256 $release.installerBytes
        Assert-CompanionAuthenticode $inner $PublisherSha256
        Assert-CompanionAuthenticode (Join-Path $Temporary 'Setup-Companion.ps1') $PublisherSha256
        $approval = Read-CompanionSignedPayload ([IO.File]::ReadAllText((Join-Path $Temporary 'signed-enrollment.json'))) $PublisherSha256
        if ($approval.schema -cne 'pcmrp-companion-workstation-enrollment-1') { throw 'Expected a signed workstation enrollment.' }
        $manifest = Join-Path $Temporary 'package.json'
        Assert-CompanionReleaseFile $manifest $approval.connectionSha256
        $embedded = Get-Content -Raw -LiteralPath $manifest | ConvertFrom-Json
        if ($embedded.executable.sha256 -cne $release.executableSha256) {
            throw 'The embedded enrollment does not match its signed desktop.'
        }
        Assert-CompanionReleaseFile (Join-Path $Temporary 'server.cer') $embedded.certificate.sha256
        return [pscustomobject]@{Release=$release; Enrollment=($embedded | ConvertTo-Json -Depth 20 -Compress); Sha256=(Get-FileHash -LiteralPath $Path).Hash; Bytes=$guard.Length}
    } finally { $guard.Dispose() }
}

function Copy-CompanionSetupAtomically([string]$Source, [string]$Destination, [string]$Sha256, [long]$Bytes) {
    $partial = Join-Path ([IO.Path]::GetDirectoryName($Destination)) ('companion-'+[guid]::NewGuid().ToString('N')+'.tmp')
    try {
        [IO.File]::Copy($Source, $partial, $false)
        if ((Get-Item -LiteralPath $partial).Length -ne $Bytes -or (Get-FileHash -LiteralPath $partial).Hash -cne $Sha256) {
            throw 'The staged workstation setup copy differs.'
        }
        if ([IO.File]::Exists($Destination)) {
            [IO.File]::Replace($partial, $Destination, [Management.Automation.Language.NullString]::Value)
        } else {
            [IO.File]::Move($partial, $Destination)
        }
    } finally { [IO.File]::Delete($partial) }
}

function New-StableWorkstationSetupStage {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$SignedRelease,
        [Parameter(Mandatory)][string]$Installer,
        [Parameter(Mandatory)][ValidatePattern('^[A-F0-9]{64}$')][string]$PublisherSha256,
        [Parameter(Mandatory)]$Configuration
    )
    $ErrorActionPreference = 'Stop'
    $release = Read-CompanionSignedRelease ([IO.File]::ReadAllText([IO.Path]::GetFullPath($SignedRelease))) $PublisherSha256 'stable'
    Assert-CompanionReleaseFile $Installer $release.installerSha256 $release.installerBytes
    Assert-CompanionAuthenticode $Installer $PublisherSha256
    $authorityPath = [IO.Path]::GetFullPath($Configuration.AuthorityManifest)
    Assert-CompanionReleaseFile $authorityPath $Configuration.AuthoritySha256
    $authority = Get-Content -Raw -LiteralPath $authorityPath | ConvertFrom-Json
    if ($authority.schema -cne 'companion-desktop-1' -or $authority.synthetic -isnot [bool] -or $authority.synthetic -or
        $authority.executable.file -cne 'PCMRP-Companion.exe' -or $authority.certificate.file -cne 'server.cer') { throw 'Invalid workstation enrollment authority.' }
    $authority.executable.sha256 = $release.executableSha256
    $expectedEnrollment = $authority | ConvertTo-Json -Depth 20 -Compress
    $certificate = Join-Path ([IO.Path]::GetDirectoryName($authorityPath)) 'server.cer'
    Assert-CompanionReleaseFile $certificate $authority.certificate.sha256
    $tls = [Security.Cryptography.X509Certificates.X509Certificate2]::new([IO.File]::ReadAllBytes($certificate))
    try {
        if ($tls.HasPrivateKey -or $tls.NotBefore -gt (Get-Date) -or $tls.NotAfter -le (Get-Date)) {
            throw 'The stable workstation installer needs a current public company server certificate.'
        }
    } finally { $tls.Dispose() }

    $directory = Get-Item -LiteralPath $Configuration.InstallersDirectory -Force
    if (-not $directory.PSIsContainer -or $directory.LinkType -in @('Junction','SymbolicLink')) { throw 'Expected the configured Installers folder.' }
    $destination = Join-Path $directory.FullName 'Setup.exe'
    $current = Get-CompanionDestinationSetup $destination $PublisherSha256 $Configuration.ReleasesDirectory
    if ($current -and $current.Version -gt [version]$release.version) {
        throw 'The Installers folder already has a newer stable setup.'
    }
    $archiveDirectory = [IO.Directory]::CreateDirectory((Join-Path $Configuration.ReleasesDirectory ($release.version+'\Workstation Setup'))).FullName
    $archive = Join-Path $archiveDirectory 'Setup.exe'
    $pending = Join-Path $archiveDirectory 'pending-Setup.exe'
    $sevenZip = if ($Configuration.SevenZip) { $Configuration.SevenZip } else { Join-Path $env:ProgramFiles '7-Zip\7z.exe' }
    $privateRoot = [IO.Path]::GetFullPath([IO.Path]::GetTempPath())
    $name = 'companion-stable-'+[guid]::NewGuid().ToString('N')
    $work = [IO.Directory]::CreateDirectory((Join-Path $privateRoot $name)).FullName
    try {
        $proof = $null
        $sources = @($archive)
        if ($current -and !$current.Damaged -and $current.Version -eq [version]$release.version) { $sources += $destination }
        $sources += $pending
        foreach ($source in $sources) {
            if (![IO.File]::Exists($source)) { continue }
            $extraction = [IO.Directory]::CreateDirectory((Join-Path $work ([guid]::NewGuid().ToString('N')))).FullName
            try {
                $proof = Read-CompanionSetupPayload $source $PublisherSha256 $sevenZip $extraction
            } catch { Write-Verbose ('Could not reuse workstation setup: '+$_.Exception.Message); continue }
            try {
                Assert-CompanionPublicationMatches $release $proof.Release
            } catch {
                # Only a tentative artifact from an interrupted preflight may belong to
                # a different release. Published archives and shared copies own the version.
                if ($source -ine $pending) { throw }
                $proof = $null
                continue
            }
            if ($proof.Enrollment -cne $expectedEnrollment) { $proof = $null; continue }
            $stagePath = $source
            if ($source -ieq $destination) {
                Copy-CompanionSetupAtomically $source $pending $proof.Sha256 $proof.Bytes
                $stagePath = $pending
            }
            break
        }
        if (-not $proof) {
            $signers = @(Get-ChildItem -LiteralPath Cert:\CurrentUser\My | Where-Object { $_.HasPrivateKey -and (Get-CompanionCertificatePin $_) -ceq $PublisherSha256 })
            if ($signers.Count -ne 1) { throw 'The company setup signing key is required on the release workstation.' }
            $innerName = Get-CompanionInstallerName $release.version
            $desktopDirectory = [IO.Path]::GetDirectoryName([IO.Path]::GetFullPath($Installer))
            if ([IO.Path]::GetFileName($Installer) -ine $innerName) {
                $desktopDirectory = $work
                [IO.File]::Copy($Installer, (Join-Path $desktopDirectory $innerName))
            }
            $kit = & (Join-Path $PSScriptRoot 'New-CompanionWorkstationKit.ps1') -DesktopDirectory $desktopDirectory -SignedRelease $SignedRelease -Channel stable -AuthorityManifest $authorityPath -AuthoritySha256 $Configuration.AuthoritySha256 -PublisherThumbprint $signers[0].Thumbprint -OutputDirectory (Join-Path $work 'kit')
            $build = Join-Path $work 'build'
            $options = @{}
            if ($Configuration.MakeNsis) { $options.MakeNsis = $Configuration.MakeNsis }
            $null = & (Join-Path $PSScriptRoot 'New-CompanionSetup.ps1') -Archive $kit.archive -ExpectedSha256 $kit.kitSha256 -PublisherThumbprint $signers[0].Thumbprint -OutputDirectory $build @options
            $built = Join-Path $build 'Setup.exe'
            $extraction = [IO.Directory]::CreateDirectory((Join-Path $work 'assembled')).FullName
            $proof = Read-CompanionSetupPayload $built $PublisherSha256 $sevenZip $extraction
            Assert-CompanionPublicationMatches $release $proof.Release
            if ($proof.Enrollment -cne $expectedEnrollment) { throw 'The embedded enrollment differs from the approved company connection.' }
            Copy-CompanionSetupAtomically $built $pending $proof.Sha256 $proof.Bytes
            $stagePath = $pending
        }
        return [pscustomobject]@{
            Version=$release.version; Path=$stagePath; Archive=$archive; Destination=$destination; PublisherSha256=$PublisherSha256
            ReleasesDirectory=$Configuration.ReleasesDirectory
            Sha256=$proof.Sha256; Bytes=$proof.Bytes
        }
    } finally {
        if ([IO.Path]::GetFullPath($work) -ine [IO.Path]::GetFullPath((Join-Path $privateRoot $name))) { throw 'Unexpected temporary workspace.' }
        Remove-Item -LiteralPath $work -Recurse -Force
    }
}

function Publish-StableWorkstationSetup {
    [CmdletBinding()]
    param([Parameter(Mandatory)]$Stage)
    $ErrorActionPreference = 'Stop'
    $path = $Stage.Path
    $adopted = $false
    $guard = [IO.File]::Open($path, 'Open', 'Read', 'Read')
    try {
        Assert-CompanionReleaseFile $Stage.Path $Stage.Sha256 $Stage.Bytes
        if ((Get-CompanionSetupVersion $Stage.Path $Stage.PublisherSha256) -ne [version]$Stage.Version) { throw 'The prepared workstation setup changed.' }
        $changed = $true
        $current = Get-CompanionDestinationSetup $Stage.Destination $Stage.PublisherSha256 $Stage.ReleasesDirectory
        if ($current) {
            if ($current.Version -gt [version]$Stage.Version) { throw 'The Installers folder already has a newer stable setup.' }
            $changed = $current.Damaged -or (Get-FileHash -LiteralPath $Stage.Destination).Hash -cne $Stage.Sha256
        }
        if ($path -ine $Stage.Archive) {
            # The stable feed has accepted this exact release. Commit the canonical archive
            # before shared delivery so retries use byte-identical signed bytes.
            Copy-CompanionSetupAtomically $path $Stage.Archive $Stage.Sha256 $Stage.Bytes
            $adopted = $true
        }
        if ($changed) { Copy-CompanionSetupAtomically $Stage.Path $Stage.Destination $Stage.Sha256 $Stage.Bytes }
        if ((Get-Item -Force -LiteralPath $Stage.Destination).Length -ne $Stage.Bytes -or
            ($changed -and (Get-FileHash -LiteralPath $Stage.Destination).Hash -cne $Stage.Sha256)) { throw 'Published Setup.exe differs from the verified release.' }
        return [pscustomobject]@{Version=$Stage.Version; Path=$Stage.Destination; Sha256=$Stage.Sha256; Bytes=$Stage.Bytes; Changed=$changed}
    } finally {
        $guard.Dispose()
        if ($adopted) { $Stage.Path = $Stage.Archive; [IO.File]::Delete($path) }
    }
}
