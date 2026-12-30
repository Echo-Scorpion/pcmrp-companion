#requires -Version 5.1
[CmdletBinding()]
param(
    [Parameter(Mandatory)][ValidatePattern('^[0-9A-Fa-f]{40}$')][string]$PublisherThumbprint,
    [Parameter(Mandatory)][uri]$FeedBase,
    [ValidatePattern('^[0-9A-F]{64}$')][string]$FeedCertificateSha256,
    [Parameter(Mandatory)][string]$OutputDirectory,
    [string]$OfflinePackDirectory,
    [string]$OfflinePackSha256,
    [ValidatePattern('^[0-9]+\.[0-9]+\.[0-9]+$')][string]$RehearsalVersion
)
$ErrorActionPreference='Stop'
if ($PSVersionTable.PSEdition -eq 'Desktop') {
    foreach ($module in @('Microsoft.PowerShell.Management','Microsoft.PowerShell.Utility','Microsoft.PowerShell.Security')) {
        Import-Module "$PSHOME\Modules\$module\$module.psd1" -ErrorAction Stop
    }
}
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot 'ReleaseAuthenticode.ps1')
. (Join-Path $PSScriptRoot 'ReleaseLanguagePack.ps1')
if (-not $FeedBase.IsAbsoluteUri -or $FeedBase.Scheme -cne 'https' -or $FeedBase.UserInfo -or $FeedBase.Query -or $FeedBase.Fragment -or $FeedBase.AbsoluteUri.Contains("'")) {
    throw 'Supply a fixed company HTTPS feed directory.'
}
$modelPin = Get-CompanionLanguagePin $OfflinePackDirectory $OfflinePackSha256
$signer = Get-Item -LiteralPath "Cert:\CurrentUser\My\$PublisherThumbprint"
if (-not $signer.HasPrivateKey -or '1.3.6.1.5.5.7.3.3' -notin @($signer.EnhancedKeyUsageList.ObjectId)) { throw 'A Windows code-signing identity is required.' }
$pin = Get-CompanionCertificatePin $signer
$repo = [IO.Path]::GetFullPath((Join-Path $PSScriptRoot '../../..'))
$app = Join-Path $repo 'apps/aerial-book-builder'
$native = Join-Path $app 'src-tauri'
$production = Get-Content -Raw -LiteralPath (Join-Path $native 'tauri.conf.json') | ConvertFrom-Json
$config = Get-Content -Raw -LiteralPath (Join-Path $native 'tauri.companion.conf.json') | ConvertFrom-Json
& (Join-Path $PSScriptRoot 'Assert-CompanionDesktopIdentity.ps1') -Production $production -Companion $config
$generated = Join-Path $native 'release-build'
$null = [IO.Directory]::CreateDirectory($generated)
$output = [IO.Directory]::CreateDirectory([IO.Path]::GetFullPath($OutputDirectory)).FullName
if ($RehearsalVersion) { $config.version = $RehearsalVersion }
$name = Get-CompanionInstallerName $config.version
if (Test-Path -LiteralPath (Join-Path $output $name)) { throw 'Choose an unused release output directory.' }
$readerLock = $null
$languageStage = $null
$guard = [IO.File]::Open((Join-Path $generated 'build.lock'),'OpenOrCreate','ReadWrite','None')
try {
    if ($modelPin) {
        $OfflinePackDirectory=[IO.Path]::GetFullPath($OfflinePackDirectory)
        Assert-CompanionLanguagePack $OfflinePackDirectory $modelPin $pin
    }
    $taskHost = Join-Path $generated 'CompanionTask.exe'
    $compiler = Join-Path $env:SystemRoot 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    & $compiler /nologo /target:winexe /platform:x64 /optimize+ "/out:$taskHost" (Join-Path $PSScriptRoot 'CompanionTask.cs')
    if ($LASTEXITCODE) { throw 'The windowless scheduled-task host did not compile.' }
    $null = Set-AuthenticodeSignature -FilePath $taskHost -Certificate $signer -HashAlgorithm SHA256
    # The Tauri bundler signs every executable resource again. Preserve the
    # exact signed bytes bound to the updater's digest through packaging.
    [IO.File]::WriteAllText((Join-Path $generated 'CompanionTask.b64'),[Convert]::ToBase64String([IO.File]::ReadAllBytes($taskHost)),[Text.Encoding]::ASCII)
    $template = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'CompanionUpdate.ps1'))
    $library = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'ReleaseManifest.ps1'))
    $transport = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'ReleaseFeedTls.ps1'))
    $authenticode = [IO.File]::ReadAllText((Join-Path $PSScriptRoot 'ReleaseAuthenticode.ps1'))
    $worker = Join-Path $generated 'CompanionUpdate.ps1'
    $content = $template.Replace('__PUBLISHER_SHA256__',$pin).Replace('__COMPANION_FEED__',$FeedBase.AbsoluteUri.TrimEnd('/'))
    $content = $content.Replace('__FEED_CERTIFICATE_SHA256__',[string]$FeedCertificateSha256).Replace('# @include-manifest',$library).Replace('# @include-feed-tls',$transport)
    $hostDigest = (Get-FileHash -LiteralPath $taskHost -Algorithm SHA256).Hash
    # Direct sign-in uses the installed 2027 libraries. Never bundle Autodesk DLLs.
    # A workstation without the SDK can still build the existing add-in client.
    $readerHash = $null
    $vaultClient = Join-Path $env:ProgramW6432 'Autodesk/Vault Client 2027/Explorer/Autodesk.DataManagement.Client.Framework.Vault.Forms.dll'
    if (Test-Path -LiteralPath $vaultClient -PathType Leaf) {
        $readerOutput = Join-Path $generated 'vault'
        & (Join-Path $repo 'scripts/vault-browser/Build-VaultReader.ps1') -ArtifactsPath (Join-Path $generated 'vault-build') -OutputDirectory $readerOutput -PublisherThumbprint $PublisherThumbprint
        $reader = Join-Path $readerOutput 'UTEM.Vault.Reader.exe'
        # Keep the verified file fixed until Cargo has checked and embedded its bytes.
        $readerLock = [IO.File]::Open($reader,'Open','Read','Read')
        Assert-CompanionAuthenticode $reader $pin
        $readerHash = (Get-FileHash -InputStream $readerLock -Algorithm SHA256).Hash
    } else {
        Write-Warning 'Vault Client 2027 components are missing on this build computer. Direct Vault sign-in will be unavailable.'
    }
    $content = $content.Replace('# @include-authenticode',$authenticode).Replace('__TASK_HOST_SHA256__',$hostDigest)
    [IO.File]::WriteAllText($worker,$content,[Text.UTF8Encoding]::new($true))
    $signature = Set-AuthenticodeSignature -FilePath $worker -Certificate $signer -HashAlgorithm SHA256
    if (-not $signature.SignerCertificate -or (Get-CompanionCertificatePin $signature.SignerCertificate) -cne $pin) { throw 'Update worker was not signed by the selected publisher.' }
    $config.bundle.resources = [ordered]@{'resources/sidecar.exe'=$null;'release-build/CompanionUpdate.ps1'='CompanionUpdate.ps1'}
    $config.bundle.resources['release-build/CompanionTask.b64']='CompanionTask.b64'
    $enrollmentDirectory = Join-Path $generated 'workstation'
    & (Join-Path $PSScriptRoot 'New-CompanionEnrollmentResources.ps1') -OutputDirectory $enrollmentDirectory -PublisherThumbprint $PublisherThumbprint
    foreach ($member in @('Open-Companion.ps1','Start-Desktop.ps1','ReleaseManifest.ps1','ReleaseAuthenticode.ps1')) {
        $config.bundle.resources["release-build/workstation/$member"]="workstation/$member"
    }
    if ($modelPin) {
        $languageStage='lang-'+[Guid]::NewGuid().ToString('N')
        $resources=Invoke-CompanionPackCheck $OfflinePackDirectory $modelPin (Join-Path $generated $languageStage)
        Add-CompanionLanguageResources $config.bundle.resources $languageStage $resources
    }
    $config.bundle.windows.nsis.installerHooks = 'companion-signed-installer.nsh'
    $config.bundle.windows | Add-Member certificateThumbprint $signer.Thumbprint
    $config.bundle.windows | Add-Member digestAlgorithm 'sha256'
    $roots = @($env:WindowsSdkDir, (Get-ItemProperty 'HKLM:\SOFTWARE\Microsoft\Windows Kits\Installed Roots' -ErrorAction SilentlyContinue).KitsRoot10,
        (Join-Path ${env:ProgramFiles(x86)} 'Windows Kits/10')) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -Unique
    $tools = foreach ($kitRoot in $roots) { Get-ChildItem -Path (Join-Path $kitRoot 'bin/*/x64/signtool.exe') -ErrorAction SilentlyContinue }
    $signTool = $tools | Sort-Object { [version]$_.Directory.Parent.Name } -Descending | Select-Object -First 1
    if (-not $signTool) { throw 'Install the Windows SDK signing tools.' }
    $config.bundle.windows | Add-Member signCommand ([ordered]@{cmd=$signTool.FullName;args=@('sign','/fd','SHA256','/s','My','/sha1',$signer.Thumbprint,'%1')})
    $configFile = Join-Path $generated 'signed-config.json'
    [IO.File]::WriteAllText($configFile,($config|ConvertTo-Json -Depth 12),[Text.UTF8Encoding]::new($false))
    # Compile the exact signed files into the desktop's close-time checks.
    # A cached executable with a different, internally consistent name is not ours.
    $previousHost = $env:PCMRP_RELEASE_HOST_HASH
    $previousWorker = $env:PCMRP_RELEASE_WORKER_HASH
    $previousGuideVersion = $env:COMPANION_GUIDE_VERSION
    $previousVaultReader = $env:COMPANION_VAULT_READER_SHA256
    $previousLanguagePack = $env:COMPANION_TRANSLATION_MANIFEST_SHA256
    Push-Location $app
    try {
        $env:PCMRP_RELEASE_HOST_HASH = $hostDigest
        $env:PCMRP_RELEASE_WORKER_HASH = (Get-FileHash -LiteralPath $worker -Algorithm SHA256).Hash
        $env:COMPANION_GUIDE_VERSION = $config.version
        $env:COMPANION_VAULT_READER_SHA256 = $readerHash
        $env:COMPANION_TRANSLATION_MANIFEST_SHA256 = $modelPin
        & npm.cmd exec -- tauri build --config $configFile --bundles nsis
        if ($LASTEXITCODE) { throw "Desktop build returned $LASTEXITCODE" }
    } finally {
        $env:PCMRP_RELEASE_HOST_HASH = $previousHost
        $env:PCMRP_RELEASE_WORKER_HASH = $previousWorker
        $env:COMPANION_GUIDE_VERSION = $previousGuideVersion
        $env:COMPANION_VAULT_READER_SHA256 = $previousVaultReader
        $env:COMPANION_TRANSLATION_MANIFEST_SHA256 = $previousLanguagePack
        Pop-Location
    }
    $target = if ($env:CARGO_TARGET_DIR) { $env:CARGO_TARGET_DIR } else { Join-Path $native 'target' }
    $setup = Join-Path $target ('release/bundle/nsis/PCMRP Companion_'+$config.version+'_x64-setup.exe')
    & (Join-Path $PSScriptRoot 'Confirm-CompanionInstaller.ps1') -Setup $setup -SignedWorker $worker -OutputDirectory $output -Version $config.version -PublisherThumbprint $PublisherThumbprint -OfflinePackSha256 $modelPin
} finally {
    if ($readerLock) { $readerLock.Dispose() }
    try {
        if ($languageStage) { Remove-CompanionLanguageStage $generated $languageStage }
    } finally { $guard.Dispose() }
}
