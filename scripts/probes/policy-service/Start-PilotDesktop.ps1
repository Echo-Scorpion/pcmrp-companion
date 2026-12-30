#requires -Version 5.1
# Separate synthetic desktop enrollment; the password is handled only by Windows runas.
[CmdletBinding()]
param(
    [ValidateSet('CheckOnly','Launch','Worker')][string]$Mode='Launch',
    [ValidateSet('pilot','companion')][string]$Profile='pilot',
    [Parameter(Mandatory)][string]$ManifestPath,
    [Parameter(Mandatory)][string]$ExpectedManifestSha256,
    [Parameter(Mandatory)][string]$WrapperPath,
    [ValidateSet('default','software')][string]$Rendering='default',
    [string]$InstalledCompanionPublisher='',
    [string]$InstalledKitDirectory=''
)
$ErrorActionPreference='Stop'
# Start-Process can inherit PowerShell 7's module path. Use this engine's
# built-in modules in both the initial process and the Windows runas worker.
foreach ($module in @('Microsoft.PowerShell.Utility','Microsoft.PowerShell.Management','Microsoft.PowerShell.Security')) {
    Import-Module "$PSHOME\Modules\$module\$module.psd1" -ErrorAction Stop
}
Set-StrictMode -Version Latest
if ($InstalledCompanionPublisher) {
    if ($Profile -cne 'companion' -or $InstalledCompanionPublisher -cnotmatch '^[A-F0-9]{64}$') { throw 'Invalid installed Companion publisher.' }
    . (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
    . (Join-Path $PSScriptRoot 'ReleaseAuthenticode.ps1')
}

function Read-CompanionSignInAccount([string]$ServerName) {
    $name=([string](Read-Host "Your Windows account (for example $ServerName\username), or Enter to cancel")).Trim()
    if (!$name) { return }
    if (!$name.Contains('\')) { $name=$ServerName+'\'+$name }
    $parts=$name.Split('\')
    if ($name.Length -gt 256 -or $parts.Count -ne 2 -or $name -match '[\p{C}/:@*?"<>|;]' -or $name.EndsWith('$')) {
        throw 'Enter a personal Windows account in SERVER\username or DOMAIN\username form.'
    }
    foreach($part in $parts) {
        if (!$part -or $part -cne $part.Trim() -or $part -in @('.','..')) { throw 'Enter a qualified Windows account.' }
    }
    $name
}

function Assert-InstalledCompanionExecutable([string]$Path,[string]$Publisher) {
    $file=Get-Item -LiteralPath $Path -Force
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or $file.Name -cne 'PCMRP-Companion.exe') { throw 'Invalid Companion desktop executable.' }
    Assert-CompanionAuthenticode $file.FullName $Publisher
    $installed=Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCMRP Companion'
    if ($installed.InstallLocation.Trim('"') -ine $file.DirectoryName -or $file.VersionInfo.ProductName -cne 'PCMRP Companion' -or
        $file.VersionInfo.ProductVersion -cne $installed.DisplayVersion) { throw 'Companion executable does not match its installed product and version.' }
}

function Get-OwnedDesktopProfile([string]$Profile,[string]$Schema='') {
    if ($Profile -ceq 'pilot') {
        $pilot=@{schema='pilot-desktop-1';synthetic=$true;port=18448;version=1;trustSchema='pilot-desktop-trust-1';
            subject='CN=PCMRP isolated pilot TLS';days=31;identifier='com.compass.pcmrp-synthetic-pilot';
            folder='pilot';argument='--pcmrp-pilot';label='synthetic pilot'}
        if ($Schema -ceq 'pilot-desktop-2') {
            $pilot.schema=$Schema
            $pilot.trustSchema='pilot-desktop-trust-2'
        }
        return $pilot
    }
    if ($Profile -ceq 'companion') {
        return @{schema='companion-desktop-1';synthetic=$false;port=18449;version=2;trustSchema='companion-desktop-trust-1';
            subject='CN=PCMRP Companion TLS';days=91;identifier='com.compass.pcmrp-companion-preview';
            folder='service';argument='--pcmrp-service';label='Companion preview'}
    }
    throw 'Unknown fixed desktop profile.'
}

function Assert-PilotDesktopFile([string]$Path,[string]$Hash) {
    $file=Get-Item -LiteralPath $Path -Force
    if ($file.PSIsContainer -or ($file.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        $Hash -cnotmatch '^[A-F0-9]{64}$' -or (Get-FileHash -LiteralPath $Path -Algorithm SHA256).Hash -cne $Hash) {
        throw 'Desktop package bytes changed.'
    }
}

function Read-PilotDesktopPackage([string]$Path,[string]$Hash,[string]$Profile='pilot',[string]$Publisher='') {
    Assert-PilotDesktopFile $Path $Hash
    $config=Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json
    if ($config.schema -isnot [string] -or
        ($config.schema -cne 'pilot-desktop-2' -and $config.PSObject.Properties.Name -contains 'profileSid')) {
        throw 'Unexpected desktop identity field.'
    }
    $selected=Get-OwnedDesktopProfile $Profile $config.schema
    if ($selected.schema -ceq 'pilot-desktop-2') {
        # Only the local Windows profile is checked here. The remote SID and
        # authority still come exclusively from Windows authentication at IIS.
        $keys=@('schema','synthetic','instanceId','serverAddress','port','vmAccount','profileSid','certificate','executable')
        if (@($config.PSObject.Properties).Count -ne $keys.Count -or
            @($config.PSObject.Properties.Name | Where-Object { $_ -cnotin $keys }).Count -or
            $config.instanceId -isnot [string] -or $config.serverAddress -isnot [string] -or
            ($config.port -isnot [int] -and $config.port -isnot [long]) -or
            $config.profileSid -isnot [string] -or $config.profileSid -cnotmatch '\AS-1-5-21-(?:[0-9]{1,10}-){3}[0-9]{1,10}\z' -or
            [Security.Principal.SecurityIdentifier]::new($config.profileSid).Value -cne $config.profileSid -or
            $config.vmAccount -isnot [string] -or $config.vmAccount -cnotmatch '\A[A-Za-z0-9_.-]+\\[A-Za-z0-9_.-]+\z' -or
            @($config.vmAccount.Split('\') | Where-Object { $_ -in @('.','..') }).Count) {
            throw 'Invalid personal pilot desktop package.'
        }
    }
    $address=[ipaddress]$config.serverAddress; $bytes=$address.GetAddressBytes()
    $instance=[guid]$config.instanceId
    if ($config.schema -cne $selected.schema -or $config.synthetic -isnot [bool] -or $config.synthetic -ne $selected.synthetic -or
        $instance -eq [guid]::Empty -or $instance.ToString('D') -cne $config.instanceId -or
        $config.port -ne $selected.port -or $address.AddressFamily -ne 'InterNetwork' -or
        $address.IPAddressToString -cne $config.serverAddress -or
        -not ($bytes[0] -eq 10 -or ($bytes[0] -eq 172 -and $bytes[1] -ge 16 -and $bytes[1] -le 31) -or ($bytes[0] -eq 192 -and $bytes[1] -eq 168)) -or
        $config.vmAccount -cnotmatch '^[A-Za-z0-9_.-]+\\[A-Za-z0-9_.-]+$') { throw 'Unexpected synthetic desktop package.' }
    $bundle=Split-Path -Parent (Resolve-Path -LiteralPath $Path).Path
    foreach ($name in @('certificate','executable')) {
        $member=$config.$name
        if ($member.file -cnotmatch '^[A-Za-z0-9_.-]+$' -or $member.file -in @('.','..')) { throw 'Unexpected desktop member path.' }
        if ($name -ceq 'executable' -and $Publisher) {
            $installed=Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCMRP Companion'
            $install=[IO.Path]::GetFullPath($installed.InstallLocation.Trim('"'))
            $member | Add-Member -NotePropertyName path -NotePropertyValue (Join-Path $install $member.file)
            Assert-InstalledCompanionExecutable $member.path $Publisher
        } else {
            $member | Add-Member -NotePropertyName path -NotePropertyValue (Join-Path $bundle $member.file)
            Assert-PilotDesktopFile $member.path $member.sha256
        }
    }
    $certificate=Read-PilotDesktopCertificate $config $Profile
    $certificate.Dispose()
    return $config
}

function Assert-PilotDesktopProfile($Config,[string]$Sid,[string]$Root) {
    if ($Config.profileSid -cne $Sid) { throw 'This pilot package belongs to a different Windows profile.' }
    if (Test-Path -LiteralPath $Root) {
        $null=Read-PilotDesktopOwner $Root $Config (Get-OwnedDesktopProfile 'pilot' $Config.schema)
    }
}

function Read-PilotDesktopCertificate($Config,[string]$Profile='pilot') {
    $selected=Get-OwnedDesktopProfile $Profile
    $bytes=[IO.File]::ReadAllBytes($Config.certificate.path)
    $sha=[Security.Cryptography.SHA256]::Create()
    try { $hash=[BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','') } finally { $sha.Dispose() }
    if ($hash -cne $Config.certificate.sha256) { throw 'Pilot certificate bytes changed.' }
    $certificate=[Security.Cryptography.X509Certificates.X509Certificate2]::new($bytes)
    if ($certificate.HasPrivateKey -or $certificate.Subject -cne $selected.subject -or
        $certificate.Issuer -cne $certificate.Subject -or $certificate.NotBefore -gt (Get-Date) -or
        $certificate.NotAfter -le (Get-Date) -or $certificate.NotAfter -gt (Get-Date).AddDays($selected.days)) {
        $certificate.Dispose()
        throw 'Expected the current public pilot certificate.'
    }
    return $certificate
}

function Assert-PilotDesktopOwnership([string]$Path) {
    if ((Get-Item -LiteralPath $Path -Force).Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Desktop enrollment is redirected.' }
    $acl=Get-Acl -LiteralPath $Path
    $user=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $allowed=@($user,'S-1-5-18','S-1-5-32-544')
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $allowed) { throw 'Unexpected desktop enrollment owner.' }
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $allowed) { throw 'Desktop enrollment admits another identity.' }
    }
}

function Write-PilotDesktopNewJson([string]$Path,$Value) {
    $bytes=[Text.UTF8Encoding]::new($false).GetBytes(($Value | ConvertTo-Json -Compress))
    $stream=[IO.FileStream]::new($Path,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try { $stream.Write($bytes,0,$bytes.Length); $stream.Flush($true) } finally { $stream.Dispose() }
}

function New-PilotDesktopTrustStore {
    return [Security.Cryptography.X509Certificates.X509Store]::new('Root','CurrentUser')
}

function Get-PilotDesktopTrust($Config,[string]$Profile='pilot') {
    $certificate=Read-PilotDesktopCertificate $Config $Profile
    $store=$null; $certificates=@()
    try {
        # Reopen the same Windows store API used by the writer. A provider
        # handle opened before import must not decide the import's readback.
        $store=New-PilotDesktopTrustStore
        $store.Open('ReadOnly')
        $certificates=$store.Certificates
        $present=$false
        foreach ($trusted in $certificates) {
            if ($trusted.Thumbprint -ceq $certificate.Thumbprint) {
                if ($trusted.HasPrivateKey -or [Convert]::ToBase64String($trusted.RawData) -cne [Convert]::ToBase64String($certificate.RawData)) { throw 'Existing pilot trust differs.' }
                $present=$true
            }
        }
        return $present
    } finally {
        foreach ($trusted in $certificates) { $trusted.Dispose() }
        if ($null -ne $store) { $store.Dispose() }
        $certificate.Dispose()
    }
}

function Add-PilotDesktopTrust($Config,[string]$Profile='pilot') {
    $certificate=Read-PilotDesktopCertificate $Config $Profile
    $store=$null
    try {
        $store=New-PilotDesktopTrustStore
        $store.Open('ReadWrite'); $store.Add($certificate)
    } finally {
        if ($null -ne $store) { $store.Dispose() }
        $certificate.Dispose()
    }
}

function Read-PilotDesktopOwner([string]$Root,$Config,$Selected) {
    $trustPath=Join-Path $Root 'trust.json'
    Assert-PilotDesktopOwnership $Root
    Assert-PilotDesktopOwnership $trustPath
    try { $ownership=Get-Content -LiteralPath $trustPath -Raw | ConvertFrom-Json -ErrorAction Stop }
    catch { throw 'Cannot read retained desktop ownership.' }
    if ($ownership.schema -isnot [string] -or $ownership.schema -cne $Selected.trustSchema -or $ownership.instanceId -cne $Config.instanceId -or
        $ownership.host -cne $Config.serverAddress -or $ownership.port -ne $Selected.port -or
        $ownership.certificateSha256 -cne $Config.certificate.sha256 -or $ownership.added -isnot [bool] -or
        ($Selected.schema -ceq 'pilot-desktop-2' -and
            (@($ownership.PSObject.Properties).Count -ne 8 -or
             $ownership.profileSid -isnot [string] -or $ownership.profileSid -cne $Config.profileSid -or
             $ownership.vmAccount -isnot [string] -or $ownership.vmAccount -cne $Config.vmAccount))) {
        throw 'Retained desktop ownership differs.'
    }
    return $ownership
}

function New-PilotDesktopDirectory([string]$Root) {
    New-Item -ItemType Directory -Path $Root -Force | Out-Null
    $user=[Security.Principal.WindowsIdentity]::GetCurrent().User
    $acl=[Security.AccessControl.DirectorySecurity]::new()
    $acl.SetAccessRuleProtection($true,$false); $acl.SetOwner($user)
    foreach ($sid in @($user.Value,'S-1-5-18','S-1-5-32-544')) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new($sid),'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
    }
    Set-Acl -LiteralPath $Root -AclObject $acl
    Assert-PilotDesktopOwnership $Root
}

function Enable-PilotDesktop($Config,[string]$Root,[string]$Profile='pilot') {
    $selected=Get-OwnedDesktopProfile $Profile $Config.schema
    $trustPath=Join-Path $Root 'trust.json'; $enrollmentPath=Join-Path $Root 'enrollment.json'
    $expected=[ordered]@{version=$selected.version;instanceId=$Config.instanceId;host=$Config.serverAddress;port=$selected.port;certificateSha256=$Config.certificate.sha256}
    if ($Profile -ceq 'companion') { $expected['contract']='companion-v1' }
    if (Test-Path -LiteralPath $Root) {
        $ownership=Read-PilotDesktopOwner $Root $Config $selected
        if (Test-Path -LiteralPath $enrollmentPath) {
            Assert-PilotDesktopOwnership $enrollmentPath
            if ([IO.File]::ReadAllText($enrollmentPath) -cne ($expected | ConvertTo-Json -Compress)) { throw 'Retained native enrollment differs.' }
        }
    } else {
        $present=Get-PilotDesktopTrust $Config $Profile
        New-PilotDesktopDirectory $Root
        $ownership=[ordered]@{schema=$selected.trustSchema;instanceId=$Config.instanceId;host=$Config.serverAddress;port=$selected.port;certificateSha256=$Config.certificate.sha256;added=(-not $present)}
        if ($selected.schema -ceq 'pilot-desktop-2') {
            $ownership['profileSid']=$Config.profileSid
            $ownership['vmAccount']=$Config.vmAccount
        }
        # Record ownership before adding trust, including after a partial failure.
        Write-PilotDesktopNewJson $trustPath $ownership
    }
    if (-not (Get-PilotDesktopTrust $Config $Profile)) {
        if (-not $ownership.added) { throw 'Preexisting pilot trust is missing; inspect it before continuing.' }
        Add-PilotDesktopTrust $Config $Profile
    }
    if (-not (Get-PilotDesktopTrust $Config $Profile)) { throw 'Pilot certificate trust could not be verified.' }
    if (-not (Test-Path -LiteralPath $enrollmentPath)) { Write-PilotDesktopNewJson $enrollmentPath $expected }
    Assert-PilotDesktopOwnership $enrollmentPath
    if ([IO.File]::ReadAllText($enrollmentPath) -cne ($expected | ConvertTo-Json -Compress)) { throw 'Native enrollment readback failed.' }
    return @{enrollmentVerified=$true;certificateTrusted=$true;trustAddedByEnrollment=$ownership.added;instanceId=$Config.instanceId}
}

function Get-PilotDesktopLaunchCommand([string]$Wrapper,[ValidateSet('default','software')][string]$Rendering='default',[string]$KitDirectory='') {
    if ($KitDirectory) {
        # The runas network-logon session must reopen the installed script with the same data-only kit.
        $command='powershell.exe -NoProfile -ExecutionPolicy RemoteSigned -File "'+$Wrapper+'" -KitDirectory "'+$KitDirectory.TrimEnd('\')+'" -Mode Worker'
        if ($Rendering -ieq 'software') { $command+=' -Rendering software' }
        if ($command.Length -ge 1024) { throw 'Windows sign-in command exceeds its length limit.' }
        return $command
    }
    $bootstrap="& '"+$Wrapper.Replace("'","''")+"' -Mode Worker"
    if ($Rendering -ieq 'software') { $bootstrap+=' -Rendering software' }
    $command='powershell.exe -NoProfile -NoExit -ExecutionPolicy RemoteSigned -EncodedCommand '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($bootstrap))
    if ($command.Length -ge 1024) { throw 'Windows sign-in command exceeds its length limit.' }
    return $command
}

function New-PilotDesktopSignInStartInfo([string]$Account,[string]$WorkerCommand) {
    # runas needs the entire worker command as one argument, including its quoted paths.
    # Windows PowerShell 5.1's native argument binder loses those inner quotes.
    $arguments='/netonly "/user:'+$Account+'" "'+$WorkerCommand.Replace('"','\"')+'"'
    $start=[Diagnostics.ProcessStartInfo]::new("$env:windir\System32\runas.exe",$arguments)
    $start.UseShellExecute=$false
    return $start
}

function Start-PilotDesktopProcess([Diagnostics.ProcessStartInfo]$StartInfo) {
    $process=[Diagnostics.Process]::Start($StartInfo)
    try { return $process.Id } finally { $process.Dispose() }
}

function Get-PilotDesktopRenderingArguments([ValidateSet('default','software')][string]$Rendering,[string]$Profile) {
    if ($Rendering -ieq 'default') { return $null }
    if ($Profile -cne 'companion') { throw 'Software rendering is available only for Companion.' }
    if ($env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS) { throw 'Software rendering cannot replace inherited browser arguments.' }
    return '--disable-gpu'
}

function Start-PilotDesktopPair([string]$Executable,[string]$SecondaryUserDataFolder,[string]$Profile='pilot',[ValidateSet('default','software')][string]$Rendering='default') {
    $selected=Get-OwnedDesktopProfile $Profile
    $browserArguments=Get-PilotDesktopRenderingArguments $Rendering $Profile
    # A concurrent cold start against one WebView2 folder can leave a process
    # without a window. Preserve the original client's cache and retain a
    # separate cache for the second client, including across later launches.
    $secondary=[IO.Path]::GetFullPath($SecondaryUserDataFolder).TrimEnd('\')
    if ($env:WEBVIEW2_USER_DATA_FOLDER -and
        [IO.Path]::GetFullPath($env:WEBVIEW2_USER_DATA_FOLDER).TrimEnd('\') -ieq $secondary) {
        throw 'Both pilot clients would use the same browser cache. Inspect the inherited WebView2 override.'
    }
    foreach ($index in 1..2) {
        $start=[Diagnostics.ProcessStartInfo]::new($Executable,$selected.argument)
        $start.UseShellExecute=$false
        if ($browserArguments) { $start.EnvironmentVariables['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']=$browserArguments }
        if ($index -eq 2) { $start.EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER']=$secondary }
        # CreateProcess inherits this worker's existing Windows network token.
        # Rendering and cache overrides apply only to children, never global settings.
        Start-PilotDesktopProcess $start
    }
}

$Profile=$Profile.ToLowerInvariant()
$Rendering=$Rendering.ToLowerInvariant()
$selected=Get-OwnedDesktopProfile $Profile
$null=Get-PilotDesktopRenderingArguments $Rendering $Profile
$config=Read-PilotDesktopPackage $ManifestPath $ExpectedManifestSha256 $Profile $InstalledCompanionPublisher
$command=Get-PilotDesktopLaunchCommand (Resolve-Path -LiteralPath $WrapperPath).Path $Rendering $InstalledKitDirectory
if ($Mode -eq 'CheckOnly') {
    @{packageVerified=$true;commandCharacters=$command.Length;rendering=$Rendering;networkCalls=0;trustChanges=0;passwordPrompts=0} | ConvertTo-Json
    return
}
$identity=[Security.Principal.WindowsIdentity]::GetCurrent()
$principal=[Security.Principal.WindowsPrincipal]::new($identity)
if ($principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Run from ordinary laptop PowerShell.' }
if ($env:COMPUTERNAME -ieq ($config.vmAccount -split '\\')[0]) { throw 'Run the desktop on the laptop, not the VM.' }
$root=Join-Path ([Environment]::GetFolderPath('ApplicationData')) ($selected.identifier+'\'+$selected.folder)
if ($Profile -ceq 'pilot' -and $config.schema -ceq 'pilot-desktop-2') {
    Assert-PilotDesktopProfile $config $identity.User.Value $root
}
if ($Mode -eq 'Launch') {
    $account=$config.vmAccount
    if ($InstalledCompanionPublisher) {
        $account=Read-CompanionSignInAccount ($config.vmAccount.Split('\')[0])
        if (!$account) { return }
    }
    Write-Host ('Enter the password for '+$account+' at the Windows prompt. Windows hides it as you type.')
    $signIn=[Diagnostics.Process]::Start((New-PilotDesktopSignInStartInfo $account $command))
    try {
        $signIn.WaitForExit()
        if ($signIn.ExitCode -ne 0) { throw 'Windows did not launch the desktop. Report the error without your password.' }
    } finally { $signIn.Dispose() }
    return
}
$receipt=Enable-PilotDesktop $config $root $Profile
if ($InstalledCompanionPublisher) {
    Assert-InstalledCompanionExecutable $config.executable.path $InstalledCompanionPublisher
    $start=[Diagnostics.ProcessStartInfo]::new($config.executable.path,$selected.argument)
    $start.UseShellExecute=$false
    $extra=Get-PilotDesktopRenderingArguments $Rendering $Profile
    if ($extra) { $start.EnvironmentVariables['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS']=$extra }
    $receipt['processId']=Start-PilotDesktopProcess $start
    $receipt | ConvertTo-Json
    return
}
# The same Windows network-logon context owns both actual native app processes.
Assert-PilotDesktopFile $config.executable.path $config.executable.sha256
$secondary=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) ($selected.identifier+'-secondary')
$processes=@(Start-PilotDesktopPair $config.executable.path $secondary $Profile $Rendering)
$receipt['processIds']=$processes
$receipt['rendering']=$Rendering
$receipt['independentBrowserCaches']=$true
$receipt['observedAtUtc']=[DateTime]::UtcNow.ToString('o')
$receipt['scope']='Two '+$selected.label+' desktop instances; authentication and workflow acceptance still require observed app results.'
$json=$receipt | ConvertTo-Json
$resultPath=Join-Path (Split-Path -Parent $ManifestPath) ('launch-'+[guid]::NewGuid().ToString('N')+'.json')
[IO.File]::WriteAllText($resultPath,$json,[Text.UTF8Encoding]::new($false))
$json
'Two '+$selected.label+' processes started; window readiness and authentication still need verification. Connection trust is retained; Windows credentials were not saved. Close this PowerShell window when finished.'
