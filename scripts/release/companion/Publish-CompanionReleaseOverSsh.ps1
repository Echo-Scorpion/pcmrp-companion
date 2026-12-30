# Publish from the release laptop using its existing, host-key-pinned Windows SSH profile.
[CmdletBinding()]
param(
    [Parameter(Mandatory)][string]$SignedRelease,
    [Parameter(Mandatory)][string]$Installer,
    [Parameter(Mandatory)][string]$SshConfig,
    [Parameter(Mandatory)][ValidatePattern('^[A-Za-z0-9][A-Za-z0-9.-]+$')][string]$HostAlias,
    [Parameter(Mandatory)][ValidatePattern('^[A-Z]:\\(?:[A-Za-z0-9._ -]+\\)*companion$')][string]$RemoteFeedDirectory,
    [Parameter(Mandatory)][ValidateSet('candidate','stable')][string]$Channel,
    [Parameter(Mandatory)][ValidatePattern('^[A-F0-9]{64}$')][string]$PublisherSha256,
    [string]$SetupConfigurationPath
)
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'CompanionPublication.ps1')
if ($RemoteFeedDirectory.Split('\') -contains '..' -or $RemoteFeedDirectory.Split('\') -contains '.') { throw 'Supply a canonical feed directory.' }
$sshOptions=@('-F',(Get-Item -LiteralPath $SshConfig).FullName,'-o','StrictHostKeyChecking=yes','-o','BatchMode=yes','-o','ConnectTimeout=10')
function Invoke-ReleaseServer([string]$Command) {
    $body = '$ErrorActionPreference="Stop"; $ProgressPreference="SilentlyContinue"' + [Environment]::NewLine + $Command
    $bytes=[Text.Encoding]::UTF8.GetBytes($body)
    if ($bytes.Length -gt 65536) { throw 'Release command exceeds transport limit.' }
    $sha=[Security.Cryptography.SHA256]::Create()
    try { $pin=[BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','') } finally { $sha.Dispose() }
    # OpenSSH on Windows starts through cmd.exe, whose argument limit is 8,191 characters.
    $reader=@'
$ErrorActionPreference='Stop'
$raw=[Convert]::FromBase64String([Console]::In.ReadLine())
$sha=[Security.Cryptography.SHA256]::Create()
try { if($raw.Length -ne BYTECOUNT -or [BitConverter]::ToString($sha.ComputeHash($raw)).Replace('-','') -cne 'DIGEST'){throw 'Incomplete release transfer command.'} } finally { $sha.Dispose() }
& ([ScriptBlock]::Create([Text.Encoding]::UTF8.GetString($raw)))
'@
    $reader=$reader.Replace('BYTECOUNT',[string]$bytes.Length).Replace('DIGEST',$pin)
    $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($reader))
    $result=[Convert]::ToBase64String($bytes) | & ssh.exe @sshOptions $HostAlias powershell.exe -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -EncodedCommand $encoded
    if ($LASTEXITCODE) { throw "Release server operation returned $LASTEXITCODE" }
    return $result
}
function Write-CompanionSshFeed {
    $id=[guid]::NewGuid().ToString('N')
    $prefix=@'
$base=Join-Path $env:ProgramData 'PCMRPCompanionPackages'
$stage=Join-Path $base 'feed-ID'
$feed='FEED_DIRECTORY'
function Assert-OrdinaryDirectory([string]$Path) {
    $item=Get-Item -LiteralPath $Path -Force
    while ($item) {
        if ($item -isnot [IO.DirectoryInfo] -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) { throw 'Unexpected publication directory.' }
        $item=$item.Parent
    }
}
function Assert-ReleaseAccess([string]$Path, [bool]$Private) {
    $acl=Get-Acl -LiteralPath $Path
    $trusted=@('S-1-5-18','S-1-5-32-544','S-1-5-80-956008885-3418522649-1831038044-1853292631-2271478464')
    if($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted){throw 'Unrecognized release directory owner.'}
    foreach($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        $sid=$rule.IdentityReference.Value
        if($rule.AccessControlType -ne 'Allow' -or $sid -in $trusted){continue}
        if(-not $Private -and $sid -eq 'S-1-3-0' -and ($rule.PropagationFlags -band [Security.AccessControl.PropagationFlags]::InheritOnly)){continue}
        # 0x500D0156 includes generic write/all, delete, write DAC/owner, and all file mutation rights.
        if($Private -or (([int]$rule.FileSystemRights -band 0x500D0156) -ne 0)){throw 'Release directory permits an unexpected principal to change distribution.'}
    }
}
Assert-OrdinaryDirectory $base
Assert-OrdinaryDirectory (Split-Path -Parent $feed)
Assert-ReleaseAccess $base $true
Assert-ReleaseAccess (Split-Path -Parent $feed) $false
'@
    $prefix=$prefix.Replace('feed-ID','feed-'+$id).Replace('FEED_DIRECTORY',$RemoteFeedDirectory)
    $remote=Invoke-ReleaseServer ($prefix+[Environment]::NewLine+@'
if(Test-Path -LiteralPath $stage){throw 'Release staging name is in use.'}
$null=New-Item -ItemType Directory -Path $stage -ErrorAction Stop
Assert-ReleaseAccess $stage $true
$stage
'@)
    if ($remote -isnot [string] -or $remote -cnotmatch ('^[A-Z]:\\ProgramData\\PCMRPCompanionPackages\\feed-'+$id+'$')) { throw 'Unverified private transfer directory.' }
    $files=[ordered]@{'setup.exe'=$Installer;'signed.json'=$SignedRelease;'ReleaseManifest.ps1'=(Join-Path $PSScriptRoot 'ReleaseManifest.ps1');'Write-CompanionReleaseFeed.ps1'=(Join-Path $PSScriptRoot 'Write-CompanionReleaseFeed.ps1')}
    $pins=@()
    foreach ($name in $files.Keys) {
        $source=Get-Item -LiteralPath $files[$name] -Force
        $hash=(Get-FileHash -LiteralPath $source.FullName).Hash
        $destination=$HostAlias+':'+$remote.Replace('\','/')+'/'+$name
        & scp.exe -O @sshOptions $source.FullName $destination
        if ($LASTEXITCODE) { throw "Private release transfer returned $LASTEXITCODE" }
        $pins+="if((Get-FileHash -LiteralPath (Join-Path `$stage '$name')).Hash -cne '$hash'){throw 'Transferred release bytes differ.'}"
    }
    $finish=@'
Assert-OrdinaryDirectory $stage
Assert-ReleaseAccess $stage $true
foreach($file in @(Get-ChildItem -LiteralPath $stage -Force)){
    if($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint)){throw 'Unexpected transfer member.'}
    Assert-ReleaseAccess $file.FullName $true
}
HASH_CHECKS
if(-not (Test-Path -LiteralPath $feed)){ $null=New-Item -ItemType Directory -Path $feed -ErrorAction Stop }
Assert-OrdinaryDirectory $feed
Assert-ReleaseAccess $feed $false
$channelDir=Join-Path $feed 'CHANNEL'
if(Test-Path -LiteralPath $channelDir){Assert-OrdinaryDirectory $channelDir;Assert-ReleaseAccess $channelDir $false}
& (Join-Path $stage 'Write-CompanionReleaseFeed.ps1') -SignedRelease (Join-Path $stage 'signed.json') -Installer (Join-Path $stage 'setup.exe') -FeedDirectory $feed -Channel 'CHANNEL' -PublisherSha256 'PUBLISHER'
foreach($file in @('setup.exe','signed.json','ReleaseManifest.ps1','Write-CompanionReleaseFeed.ps1')) { [IO.File]::Delete((Join-Path $stage $file)) }
[IO.Directory]::Delete($stage,$false)
'@
    $finish=$finish.Replace('HASH_CHECKS',($pins -join [Environment]::NewLine)).Replace('CHANNEL',$Channel).Replace('PUBLISHER',$PublisherSha256)
    Invoke-ReleaseServer ($prefix+[Environment]::NewLine+$finish)
}

Invoke-CompanionPublication -SignedRelease $SignedRelease -Installer $Installer -Channel $Channel -PublisherSha256 $PublisherSha256 -SetupConfigurationPath $SetupConfigurationPath -WriteFeed ${function:Write-CompanionSshFeed}
