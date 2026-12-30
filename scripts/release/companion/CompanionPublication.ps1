# Shared by the release publishers and the release laptop's recovery task.
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
. (Join-Path $PSScriptRoot 'ReleaseFeedTls.ps1')

function Get-CompanionPublicationConfiguration([string]$Path, [string]$Publisher) {
    if (!$Path) { $Path=Join-Path $env:LOCALAPPDATA 'PCMRPCompanion/ReleasePublishing/stable-workstation.json' }
    if (![IO.File]::Exists($Path)) { throw 'Configure the stable workstation destination on the release machine before publishing.' }
    $config=Get-Content -Raw -LiteralPath $Path | ConvertFrom-Json
    if ($config.PublisherSha256 -cnotmatch '^[A-F0-9]{64}$' -or ($Publisher -and $config.PublisherSha256 -cne $Publisher)) { throw 'The stable publisher does not match the workstation configuration.' }
    foreach ($key in 'InstallersDirectory','ReleasesDirectory','AuthorityManifest') {
        if (!$config.$key -or ![IO.Path]::IsPathRooted($config.$key)) { throw "Missing absolute workstation configuration path: $key" }
    }
    if ($null -ne $config.RequireCloudSync -and $config.RequireCloudSync -isnot [bool]) { throw 'RequireCloudSync must be a boolean.' }
    if ($config.FeedBase) {
        $uri=[uri]$config.FeedBase
        if (!$uri.IsAbsoluteUri -or $uri.Scheme -cne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) { throw 'The stable feed requires a fixed HTTPS directory.' }
    }
    return $config
}

function Invoke-WithCompanionPublicationLock($Configuration, [scriptblock]$Operation) {
    $destination=[IO.Path]::GetFullPath($Configuration.InstallersDirectory).TrimEnd('\','/').ToUpperInvariant()
    $sha=[Security.Cryptography.SHA256]::Create()
    try { $digest=[BitConverter]::ToString($sha.ComputeHash([Text.Encoding]::UTF8.GetBytes($destination))).Replace('-','') }
    finally { $sha.Dispose() }
    $mutex=[Threading.Mutex]::new($false,('Global\PCMRPCompanionStableSetup-'+$digest))
    $held=$false
    try {
        try { $held=$mutex.WaitOne([TimeSpan]::FromMinutes(10)) } catch [Threading.AbandonedMutexException] { $held=$true }
        if (!$held) { throw 'Another stable publication is still running. The shared installer will be checked again.' }
        & $Operation
    } finally { if ($held) { $mutex.ReleaseMutex() }; $mutex.Dispose() }
}

function Get-CompanionLiveStableRelease($Configuration,[string]$OutFile) {
    if (!$Configuration.FeedBase) { throw 'A stable feed URL is required for automatic recovery.' }
    $uri=[uri]($Configuration.FeedBase.TrimEnd('/')+'/stable/current.json')
    $null=Receive-CompanionFile $uri $OutFile 65536 -CertificateSha256 $Configuration.FeedCertificateSha256
    Read-CompanionSignedRelease ([IO.File]::ReadAllText($OutFile)) $Configuration.PublisherSha256 stable
}


function Complete-CompanionWorkstationPublication($Configuration,$Release,$Stage) {
    $null=Publish-StableWorkstationSetup -Stage $Stage
    $target=Join-Path $Configuration.InstallersDirectory 'Setup.exe'
    if ($Configuration.RequireCloudSync) {
        $options=@{}
        if ($null -ne $Configuration.CloudSyncTimeoutSeconds) { $options.TimeoutSeconds=$Configuration.CloudSyncTimeoutSeconds }
        $null=Wait-CompanionSetupSync -Path $target -ExpectedSha256 $Stage.Sha256 @options
    }
    $info=Get-Item -LiteralPath $target -Force
    $receipt=[ordered]@{publisher=$Configuration.PublisherSha256;release=$Release;destination=$info.FullName;setupSha256=$Stage.Sha256;
        bytes=$info.Length;lastWriteUtcTicks=$info.LastWriteTimeUtc.Ticks.ToString();cloudSync=[bool]$Configuration.RequireCloudSync;verifiedUtc=[datetime]::UtcNow.ToString('o')}
    $path=Get-CompanionDeliveryReceiptPath $Configuration
    $partial=$path+'.'+[guid]::NewGuid().ToString('N')+'.tmp'
    try {
        [IO.File]::WriteAllText($partial,($receipt|ConvertTo-Json -Depth 4),[Text.UTF8Encoding]::new($false))
        if ([IO.File]::Exists($path)) { [IO.File]::Replace($partial,$path,[Management.Automation.Language.NullString]::Value) }
        else { [IO.File]::Move($partial,$path) }
    } finally { [IO.File]::Delete($partial) }
    return $receipt
}

function Invoke-CompanionPublication([string]$SignedRelease,[string]$Installer,[string]$Channel,[string]$PublisherSha256,[string]$SetupConfigurationPath,[scriptblock]$WriteFeed) {
    $release=Read-CompanionSignedRelease ([IO.File]::ReadAllText([IO.Path]::GetFullPath($SignedRelease))) $PublisherSha256 $Channel
    Assert-CompanionReleaseFile $Installer $release.installerSha256 $release.installerBytes
    if ($Channel -ceq 'candidate') { & $WriteFeed; return }
    . (Join-Path $PSScriptRoot 'StableWorkstationSetup.ps1')
    . (Join-Path $PSScriptRoot 'Wait-CompanionSetupSync.ps1')
    $config=Get-CompanionPublicationConfiguration $SetupConfigurationPath $PublisherSha256
    Invoke-WithCompanionPublicationLock $config {
        $stage=New-StableWorkstationSetupStage -SignedRelease $SignedRelease -Installer $Installer -PublisherSha256 $PublisherSha256 -Configuration $config
        $published=((& $WriteFeed) -join [Environment]::NewLine) | ConvertFrom-Json
        Assert-CompanionPublicationMatches $release $published
        if ($config.FeedBase) {
            $proof=Join-Path ([IO.Path]::GetTempPath()) ('companion-stable-'+[guid]::NewGuid().ToString('N')+'.json')
            try { Assert-CompanionPublicationMatches $release (Get-CompanionLiveStableRelease $config $proof) }
            finally { [IO.File]::Delete($proof) }
        }
        $delivery=Complete-CompanionWorkstationPublication $config $release $stage
        $published | Add-Member -NotePropertyName workstationSetupSha256 -NotePropertyValue $delivery.setupSha256
        $published | ConvertTo-Json
    }
}
