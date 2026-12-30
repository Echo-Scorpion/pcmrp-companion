#requires -Version 5.1
<#
.SYNOPSIS
Creates restricted Windows OpenSSH access, recovers owned setup failures, or disables access.
.DESCRIPTION
Run locally in elevated 64-bit Windows PowerShell on the intended VM.
Existing SSH installations/configuration and existing accounts are never adopted.
Supply a public key only. Private keys stay on the connecting workstation.
RepairHostKeys preserves existing host key bytes and completes the owned disabled enrollment.
An explicit PreviousClientAddress permits refreshing the enrolled workstation address during that repair.
#>
[CmdletBinding()]
param(
    [ValidateSet('Install', 'Resume', 'RepairHostKeys', 'Disable')][string]$Mode = 'Install',
    [Parameter(Mandatory)][ipaddress]$ExpectedAddress,
    [ipaddress]$ClientAddress,
    [ipaddress]$PreviousClientAddress,
    [string]$PublicKey
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$accountName = 'pcmrp-agent'
$ruleName = 'PCMRP-Pilot-SSH'
$blockRuleName = 'PCMRP-Pilot-SSH-OtherAddresses'
$capabilityName = 'OpenSSH.Server~~~~0.0.1.0'
$accessRoot = Join-Path $env:ProgramData 'PCMRPRemoteAccess'
$sshRoot = Join-Path $env:ProgramData 'ssh'
$configPath = Join-Path $sshRoot 'sshd_config'
$statePath = Join-Path $accessRoot 'ownership.json'
$sshBin = Join-Path $env:WINDIR 'System32\OpenSSH'
$administratorSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
$systemSid = [Security.Principal.SecurityIdentifier]::new('S-1-5-18')
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole($administratorSid) -or -not [Environment]::Is64BitProcess) {
    throw 'Run this script in 64-bit Windows PowerShell as Administrator inside the VM.'
}
$machineGuid = Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid
if ($Mode -ne 'Disable' -and ($ExpectedAddress.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork -or
    -not (Get-NetIPAddress -AddressFamily IPv4 | Where-Object IPAddress -eq $ExpectedAddress.IPAddressToString))) {
    throw 'The expected VM address is not assigned to this computer. No changes made.'
}

function Set-ProtectedAcl([string]$Path, [Security.Principal.SecurityIdentifier]$ReaderSid) {
    $isDirectory = (Get-Item -LiteralPath $Path).PSIsContainer
    $acl = if ($isDirectory) { [Security.AccessControl.DirectorySecurity]::new() }
        else { [Security.AccessControl.FileSecurity]::new() }
    $acl.SetAccessRuleProtection($true, $false)
    $acl.SetOwner($administratorSid)
    $inheritance = if ($isDirectory) { 'ContainerInherit, ObjectInherit' } else { 'None' }
    foreach ($sid in @($administratorSid, $systemSid)) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            $sid, 'FullControl', $inheritance, 'None', 'Allow'))
    }
    if ($ReaderSid) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            $ReaderSid, 'ReadAndExecute', $inheritance, 'None', 'Allow'))
    }
    Set-Acl -LiteralPath $Path -AclObject $acl
}

function Disable-OwnedAccess {
    # Used only after ownership is established. Retain files and installation for diagnosis.
    $failures = [Collections.Generic.List[string]]::new()
    foreach ($step in @(
        { if ($state.allowRuleCreated -and (Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue)) { Disable-NetFirewallRule -Name $ruleName | Out-Null } },
        { if ($state.blockRuleCreated -and (Get-NetFirewallRule -Name $blockRuleName -ErrorAction SilentlyContinue)) { Disable-NetFirewallRule -Name $blockRuleName | Out-Null } },
        {
            if ($state.accountSid) {
                $ownedUser = Get-LocalUser -Name $accountName -ErrorAction SilentlyContinue
                if ($ownedUser -and $ownedUser.SID.Value -ne $state.accountSid) { throw 'Account identity changed; it was not disabled.' }
                if ($ownedUser) { Disable-LocalUser -SID $ownedUser.SID }
            }
        },
        { if ($state.serviceCreated -and (Get-Service -Name sshd -ErrorAction SilentlyContinue)) { Stop-Service -Name sshd -ErrorAction Stop } },
        { if ($state.serviceCreated -and (Get-Service -Name sshd -ErrorAction SilentlyContinue)) { Set-Service -Name sshd -StartupType Disabled } },
        { if ($state.defaultRuleCreated -and (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) { Disable-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' | Out-Null } }
    )) {
        try { & $step } catch { $failures.Add($_.Exception.Message) }
    }
    if ($failures.Count) { throw ($failures -join '; ') }
}

function Get-OtherIPv4Ranges([ipaddress]$Address) {
    $bytes = $Address.GetAddressBytes()
    [Array]::Reverse($bytes)
    $number = [BitConverter]::ToUInt32($bytes, 0)
    $lower = [BitConverter]::GetBytes([uint32]($number - 1))
    $upper = [BitConverter]::GetBytes([uint32]($number + 1))
    [Array]::Reverse($lower)
    [Array]::Reverse($upper)
    '0.0.0.0-' + [ipaddress]::new($lower).IPAddressToString
    [ipaddress]::new($upper).IPAddressToString + '-255.255.255.255'
}

function Install-DisabledSshFeature {
    $install = Add-WindowsCapability -Online -Name $capabilityName
    # The successful feature install owns both default resources. Record both in memory
    # before a failed journal write or service operation could enter cleanup.
    $state.serviceCreated = $true
    $state.defaultRuleCreated = $true
    Save-SetupState
    Stop-Service -Name sshd -ErrorAction Stop
    Set-Service -Name sshd -StartupType Disabled
    if (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue) {
        Disable-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' | Out-Null
    }
    if (Get-NetFirewallRule -PolicyStore ActiveStore -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue | Where-Object Enabled -eq 'True') {
        throw 'The default SSH firewall rule remains enabled; inspect Windows policy before continuing.'
    }
    return $install
}

function Assert-NewSshSetup {
    $capability = Get-WindowsCapability -Online -Name $capabilityName
    if ($capability.State -ne 'NotPresent' -or (Get-Service sshd -ErrorAction SilentlyContinue) -or
        (Test-Path -LiteralPath $accessRoot) -or
        (Get-LocalUser $accountName -ErrorAction SilentlyContinue) -or
        (Get-NetFirewallRule -Name $ruleName -ErrorAction SilentlyContinue) -or
        (Get-NetFirewallRule -Name $blockRuleName -ErrorAction SilentlyContinue) -or
        (Get-NetFirewallRule -Name 'OpenSSH-Server-In-TCP' -ErrorAction SilentlyContinue)) {
        throw 'Existing SSH installation, configuration, account or setup record found. No changes made; report this message for inspection.'
    }
    return (Read-EmptySshDirectory)
}

function Read-EmptySshDirectory {
    if (-not (Test-Path -LiteralPath $sshRoot)) {
        return [pscustomobject]@{Exists=$false; Sddl=$null}
    }
    $directory = Get-Item -LiteralPath $sshRoot -Force
    if (-not $directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'The SSH path is not an ordinary directory. No directory changes made.'
    }
    if (@(Get-ChildItem -LiteralPath $sshRoot -Force).Count) {
        throw 'The SSH folder contains existing files or directories. They were not changed; inspect them before enrollment.'
    }
    $acl = Get-Acl -LiteralPath $sshRoot
    $trustedOwners = @('S-1-5-18', 'S-1-5-32-544')
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trustedOwners) {
        throw 'The existing SSH folder must be owned by SYSTEM or Administrators. Its permissions were not changed.'
    }
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    $readOnlyRights = [Security.AccessControl.FileSystemRights]::ReadAndExecute -bor [Security.AccessControl.FileSystemRights]::Synchronize
    if (-not $rules.Count -or @($rules | Where-Object {
        $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $trustedOwners -and
        ($_.FileSystemRights -band (-bnot $readOnlyRights))
    }).Count) {
        throw 'The existing SSH folder permits access beyond ordinary reads for another identity. Its permissions were not changed.'
    }
    return [pscustomobject]@{Exists=$true; Sddl=$acl.Sddl}
}

function Initialize-SshDirectory {
    $current = Read-EmptySshDirectory
    if ($sshDirectory.Exists) {
        if (-not $current.Exists -or $current.Sddl -ne $sshDirectory.Sddl) {
            throw 'The existing SSH folder or its permissions changed during setup. No directory permissions were changed.'
        }
        return
    }
    if (-not $current.Exists) { New-Item -ItemType Directory -Path $sshRoot | Out-Null }
    Set-ProtectedAcl $sshRoot
}

function Assert-EnrollmentAcl([string]$Path, [string]$ReaderSid) {
    $acl = Get-Acl -LiteralPath $Path
    $trusted = @('S-1-5-18', 'S-1-5-32-544')
    $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
    $readRights = [Security.AccessControl.FileSystemRights]::ReadAndExecute -bor [Security.AccessControl.FileSystemRights]::Synchronize
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted -or
        -not $rules.Count -or @($rules | Where-Object {
            $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $trusted -and
            -not ($ReaderSid -and $_.IdentityReference.Value -eq $ReaderSid -and -not ($_.FileSystemRights -band (-bnot $readRights)))
        }).Count) {
        throw 'Recovery refused: expected administrator-only permissions with at most the enrolled reader.'
    }
}

function Read-ResumableSshSetup([switch]$Configured) {
    # Only the owned pre-account or configured-but-disabled checkpoint can recover. All checks
    # are read-only and run before entering the mutation/cleanup block.
    $existingUser = if ($Configured) { Get-LocalUser -Name $accountName -ErrorAction Stop } else { $null }
    foreach ($path in @($accessRoot, $statePath)) {
        $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
        if (($item.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
            $item.PSIsContainer -ne ($path -eq $accessRoot)) {
            throw 'Resume refused: setup paths are not ordinary files/directories.'
        }
        $reader = if ($Configured -and $path -eq $accessRoot -and $existingUser) { $existingUser.SID.Value } else { $null }
        Assert-EnrollmentAcl $path $reader
    }
    $entries = @(Get-ChildItem -LiteralPath $accessRoot -Force)
    $expectedEntries = if ($Configured) { @('ownership.json', 'authorized_keys') } else { @('ownership.json') }
    if ($entries.Count -ne $expectedEntries.Count -or @($entries | Where-Object Name -notin $expectedEntries).Count) {
        throw 'Resume refused: unexpected enrollment files exist.'
    }
    $saved = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    foreach ($field in @('owner', 'machineGuid', 'expectedAddress', 'clientAddress', 'accountSid',
        'serviceCreated', 'defaultRuleCreated', 'allowRuleCreated', 'blockRuleCreated',
        'configSha256', 'completed', 'sshDirectoryExisted', 'sshDirectoryOriginalSddl')) {
        if ($saved.PSObject.Properties.Name -notcontains $field) {
            throw "Resume refused: setup record is missing $field."
        }
    }
    $allowedClients = @($ClientAddress.IPAddressToString)
    if ($Configured -and $PreviousClientAddress) { $allowedClients += $PreviousClientAddress.IPAddressToString }
    if ($saved.owner -ne 'PCMRP-Pilot-SSH-v1' -or $saved.machineGuid -ne $machineGuid -or
        $saved.expectedAddress -ne $ExpectedAddress.IPAddressToString -or
        $saved.clientAddress -notin $allowedClients) {
        throw 'Resume refused: setup ownership or enrolled addresses do not match.'
    }
    foreach ($field in @('serviceCreated', 'defaultRuleCreated', 'allowRuleCreated',
        'blockRuleCreated', 'completed', 'sshDirectoryExisted')) {
        if ($saved.$field -isnot [bool]) { throw 'Resume refused: invalid setup state flags.' }
    }
    if (-not $saved.serviceCreated -or -not $saved.defaultRuleCreated -or $saved.completed -or
        (-not $Configured -and ($saved.allowRuleCreated -or $saved.blockRuleCreated -or
            $null -ne $saved.accountSid -or $null -ne $saved.configSha256))) {
        throw 'Resume refused: setup is not at the pre-account checkpoint.'
    }
    if ((Get-WindowsCapability -Online -Name $capabilityName).State -ne 'Installed') {
        throw 'Resume refused: the SSH feature is not fully installed.'
    }
    $service = Get-CimInstance Win32_Service -Filter "Name = 'sshd'" -ErrorAction Stop
    $expectedBinary = Join-Path $sshBin 'sshd.exe'
    if (-not $service -or $service.State -ne 'Stopped' -or $service.StartMode -ne 'Disabled' -or
        ($Configured -and $service.StartName -ne 'LocalSystem') -or
        $service.PathName.Trim().Trim('"') -ne $expectedBinary -or
        -not (Test-Path -LiteralPath $expectedBinary -PathType Leaf)) {
        throw 'Resume refused: SSH service must be the installed binary, stopped and disabled.'
    }
    if (-not $Configured -and (Get-LocalUser -Name $accountName -ErrorAction SilentlyContinue)) {
        throw 'Resume refused: the account already exists.'
    }
    foreach ($policyStore in @('PersistentStore', 'ActiveStore')) {
        $allRules = @(Get-NetFirewallRule -PolicyStore $policyStore -ErrorAction Stop)
        if ((-not $Configured -and @($allRules | Where-Object { $_.Name -in @($ruleName, $blockRuleName) }).Count) -or
            @($allRules | Where-Object { $_.Name -eq 'OpenSSH-Server-In-TCP' -and $_.Enabled -ne 'False' }).Count) {
            throw 'Resume refused: enrollment rules exist or the default SSH rule is enabled.'
        }
    }
    if ($Configured) {
        Assert-ConfiguredRecovery $saved $existingUser
        return $saved
    }
    $directory = Read-EmptySshDirectory
    if (-not $directory.Exists -or ($saved.sshDirectoryExisted -and
        $directory.Sddl -ne $saved.sshDirectoryOriginalSddl)) {
        throw 'Resume refused: the SSH folder or its original permissions changed.'
    }
    return $saved
}

function Get-HostPrivateKeyFiles {
    $files = foreach ($name in @('ssh_host_rsa_key', 'ssh_host_ecdsa_key', 'ssh_host_ed25519_key')) {
        $path = Join-Path $sshRoot $name
        $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Host private key is not an ordinary file; no key permissions changed.'
        }
        [pscustomobject]@{Path=$path; Hash=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash}
    }
    return $files
}

function Read-HostPublicKey {
    $path = Join-Path $sshRoot 'ssh_host_ed25519_key.pub'
    $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
    if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'Host public key is not an ordinary file.'
    }
    $line = (Get-Content -LiteralPath $path -Raw -ErrorAction Stop).Trim()
    if ($line -notmatch '^ssh-ed25519 [A-Za-z0-9+/]+={0,2}( [^\r\n]+)?$') {
        throw 'Host public key is not a single Ed25519 key.'
    }
    return (($line -split '\s+')[0..1] -join ' ')
}

function Protect-HostPrivateKeys {
    # Capture all three files before changing any ACL. Keep bytes and host identity.
    $keys = @(Get-HostPrivateKeyFiles)
    foreach ($key in $keys) {
        Set-ProtectedAcl $key.Path
        $acl = Get-Acl -LiteralPath $key.Path
        $rules = @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]))
        if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $administratorSid.Value -or
            -not $acl.AreAccessRulesProtected -or $rules.Count -ne 2 -or
            @($rules | Where-Object {
                $_.IdentityReference.Value -notin @($administratorSid.Value, $systemSid.Value) -or
                $_.AccessControlType -ne 'Allow' -or $_.FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl
            }).Count) {
            throw 'Host private key permissions could not be verified.'
        }
        if ((Get-FileHash -LiteralPath $key.Path -Algorithm SHA256).Hash -ne $key.Hash) {
            throw 'Host private key changed during permission repair.'
        }
    }
}

function Assert-RecoveryFirewallRule([string]$Name, [string]$Action, [string[]]$RemoteAddresses) {
    foreach ($store in @('PersistentStore','ActiveStore')) {
        $rule = Get-NetFirewallRule -PolicyStore $store -Name $Name -ErrorAction Stop
        $port = $rule | Get-NetFirewallPortFilter -ErrorAction Stop
        $address = $rule | Get-NetFirewallAddressFilter -ErrorAction Stop
        $application = $rule | Get-NetFirewallApplicationFilter -ErrorAction Stop
        $serviceFilter = $rule | Get-NetFirewallServiceFilter -ErrorAction Stop
        $interface = $rule | Get-NetFirewallInterfaceFilter -ErrorAction Stop
        $interfaceType = $rule | Get-NetFirewallInterfaceTypeFilter -ErrorAction Stop
        $security = $rule | Get-NetFirewallSecurityFilter -ErrorAction Stop
        if (@($rule).Count -ne 1 -or $rule.Enabled -ne 'False' -or $rule.Action -ne $Action -or
            $rule.Direction -ne 'Inbound' -or [string]$rule.Profile -ne 'Any' -or
            [string]$port.Protocol -notin @('TCP','6') -or [string]$port.LocalPort -ne '22' -or
            [string]$port.RemotePort -ne 'Any' -or [string]$address.LocalAddress -ne $ExpectedAddress.IPAddressToString -or
            (@($address.RemoteAddress | Sort-Object) -join ',') -ne (@($RemoteAddresses | Sort-Object) -join ',') -or
            $application.Program -ne (Join-Path $sshBin 'sshd.exe') -or
            [string]$application.Package -notin @('Any','') -or
            [string]$serviceFilter.Service -notin @('Any','') -or
            [string]$interface.InterfaceAlias -ne 'Any' -or [string]$interfaceType.InterfaceType -ne 'Any' -or
            $security.Authentication -ne 'NotRequired' -or $security.Encryption -ne 'NotRequired' -or
            [string]$security.OverrideBlockRules -ne 'False' -or
            [string]$security.LocalUser -notin @('Any','') -or [string]$security.RemoteUser -notin @('Any','') -or
            [string]$security.RemoteMachine -notin @('Any','')) {
            throw 'Recovery refused: SSH firewall rule filters changed.'
        }
    }
}

function Assert-ConfiguredRecovery($Saved, $User) {
    if (-not $Saved.allowRuleCreated -or -not $Saved.blockRuleCreated -or
        -not $Saved.accountSid -or $Saved.configSha256 -notmatch '^[A-Fa-f0-9]{64}$' -or
        -not $User -or $User.SID.Value -ne $Saved.accountSid -or $User.Enabled) {
        throw 'Recovery refused: expected the owned, disabled account and configured checkpoint.'
    }
    if (Get-LocalGroupMember -SID 'S-1-5-32-544' | Where-Object { $_.SID.Value -eq $Saved.accountSid }) {
        throw 'Recovery refused: enrolled account has administrator membership.'
    }
    $directory = Get-Item -LiteralPath $sshRoot -Force
    if (-not $directory.PSIsContainer -or ($directory.Attributes -band [IO.FileAttributes]::ReparsePoint) -or
        -not $Saved.sshDirectoryExisted -or (Get-Acl -LiteralPath $sshRoot).Sddl -ne $Saved.sshDirectoryOriginalSddl) {
        throw 'Recovery refused: original SSH directory or permissions changed.'
    }
    $authorizedKeys = Join-Path $accessRoot 'authorized_keys'
    foreach ($path in @($configPath, $authorizedKeys)) {
        $item = Get-Item -LiteralPath $path -Force -ErrorAction Stop
        if ($item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Recovery refused: configuration/key path is not an ordinary file.'
        }
        $reader = if ($path -eq $authorizedKeys) { $Saved.accountSid } else { $null }
        Assert-EnrollmentAcl $path $reader
    }
    if ((Get-FileHash -LiteralPath $configPath).Hash -ne $Saved.configSha256 -or
        (Get-Content -LiteralPath $authorizedKeys -Raw).Trim() -ne $PublicKey.Trim()) {
        throw 'Recovery refused: configuration or enrolled public key changed.'
    }
    Read-HostPublicKey | Out-Null
    foreach ($key in @(Get-HostPrivateKeyFiles)) {
        $acl = Get-Acl -LiteralPath $key.Path
        $trusted = @('S-1-5-18','S-1-5-32-544', $identity.User.Value)
        if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted -or
            @($acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier]) | Where-Object {
                $_.AccessControlType -eq 'Allow' -and $_.IdentityReference.Value -notin $trusted
            }).Count) {
            throw 'Recovery refused: host key permissions differ from the inspected creator-owned state.'
        }
    }
    Assert-RecoveryFirewallRule $ruleName 'Allow' @($Saved.clientAddress)
    Assert-RecoveryFirewallRule $blockRuleName 'Block' @(Get-OtherIPv4Ranges ([ipaddress]$Saved.clientAddress))
}

function Update-RecoveredClientAddress {
    if ($state.clientAddress -eq $ClientAddress.IPAddressToString) { return }
    if (-not $PreviousClientAddress -or $state.clientAddress -ne $PreviousClientAddress.IPAddressToString) {
        throw 'Address update refused: previous enrollment address was not explicitly supplied.'
    }
    $text = Get-Content -LiteralPath $configPath -Raw
    $pattern = '(?m)^AllowUsers ' + [regex]::Escape($accountName + '@' + $state.clientAddress) + '(?=\r?$)'
    if ([regex]::Matches($text, $pattern).Count -ne 1) { throw 'Address update refused: expected one original AllowUsers line.' }
    $replacement = 'AllowUsers ' + $accountName + '@' + $ClientAddress.IPAddressToString
    $updated = [regex]::Replace($text, $pattern, $replacement)
    $originalAddress = $state.clientAddress
    $originalHash = (Get-FileHash -LiteralPath $configPath).Hash
    try {
        # Both rules remain disabled throughout this update and any rollback.
        Set-NetFirewallRule -Name $blockRuleName -RemoteAddress @(Get-OtherIPv4Ranges $ClientAddress) | Out-Null
        Set-NetFirewallRule -Name $ruleName -RemoteAddress $ClientAddress.IPAddressToString | Out-Null
        Set-Content -LiteralPath $configPath -Value $updated -Encoding ASCII -NoNewline
        $state.configSha256 = (Get-FileHash -LiteralPath $configPath).Hash
        $state.clientAddress = $ClientAddress.IPAddressToString
        Save-SetupState
        Assert-RecoveryFirewallRule $ruleName 'Allow' @($ClientAddress.IPAddressToString)
        Assert-RecoveryFirewallRule $blockRuleName 'Block' @(Get-OtherIPv4Ranges $ClientAddress)
    } catch {
        $updateError = $_
        $failures = [Collections.Generic.List[string]]::new()
        foreach ($restore in @(
            { Set-NetFirewallRule -Name $blockRuleName -RemoteAddress @(Get-OtherIPv4Ranges ([ipaddress]$originalAddress)) | Out-Null },
            { Set-NetFirewallRule -Name $ruleName -RemoteAddress $originalAddress | Out-Null },
            { Set-Content -LiteralPath $configPath -Value $text -Encoding ASCII -NoNewline },
            { $state.clientAddress = $originalAddress; $state.configSha256 = $originalHash; Save-SetupState },
            { if ((Get-FileHash -LiteralPath $configPath).Hash -ne $originalHash) { throw 'Original configuration bytes were not restored.' } },
            { Assert-RecoveryFirewallRule $ruleName 'Allow' @($originalAddress) },
            { Assert-RecoveryFirewallRule $blockRuleName 'Block' @(Get-OtherIPv4Ranges ([ipaddress]$originalAddress)) }
        )) {
            try { & $restore } catch { $failures.Add($_.Exception.Message) }
        }
        if ($failures.Count) { Write-Warning ('Source-address rollback needs inspection: ' + ($failures -join '; ')) }
        throw $updateError
    }
}

function Assert-SshConfiguration {
    $keyPath = (Join-Path $accessRoot 'authorized_keys').Replace('\', '/')
    & (Join-Path $sshBin 'sshd.exe') -t -f $configPath
    if ($LASTEXITCODE -ne 0) { throw 'SSH configuration validation failed.' }
    $effective = @(& (Join-Path $sshBin 'sshd.exe') -T -f $configPath -C "user=$accountName,host=pilot,addr=$ClientAddress")
    if ($LASTEXITCODE -ne 0 -or $effective -notcontains 'authenticationmethods publickey' -or
        $effective -notcontains 'passwordauthentication no' -or $effective -notcontains 'pubkeyauthentication yes' -or
        $effective -notcontains "allowusers $accountName@$ClientAddress" -or
        $effective -notcontains "authorizedkeysfile $keyPath" -or $effective -notcontains 'permittty no' -or
        $effective -notcontains 'allowtcpforwarding no' -or $effective -notcontains 'allowagentforwarding no') {
        throw 'The installed SSH server did not confirm the required access restrictions.'
    }
}

if ($Mode -eq 'Disable') {
    if (-not (Test-Path -LiteralPath $statePath)) { throw 'No owned setup record found; nothing changed.' }
    $state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
    if ($state.owner -ne 'PCMRP-Pilot-SSH-v1' -or $state.machineGuid -ne $machineGuid) {
        throw 'Setup ownership does not match; nothing changed.'
    }
    $existingUser = Get-LocalUser -Name $accountName -ErrorAction SilentlyContinue
    if ($existingUser -and $existingUser.SID.Value -ne $state.accountSid) {
        throw 'The account has been replaced; automatic disable refused.'
    }
    if (Test-Path -LiteralPath $configPath) {
        if (-not $state.configSha256 -or (Get-FileHash -LiteralPath $configPath).Hash -ne $state.configSha256) {
            throw 'SSH configuration changed since setup; inspect it before disabling shared access.'
        }
    }
    Disable-OwnedAccess
    Write-Output 'PCMRP SSH access disabled. Account, SSH service and firewall rules are disabled; files retained.'
    return
}

if (-not $ClientAddress -or $ClientAddress.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork -or
    [ipaddress]::IsLoopback($ClientAddress) -or $ClientAddress.GetAddressBytes()[0] -eq 0 -or
    $ClientAddress.GetAddressBytes()[0] -ge 224) {
    throw 'Supply the connecting workstation IPv4 address.'
}
if ($PreviousClientAddress -and ($Mode -ne 'RepairHostKeys' -or
    $PreviousClientAddress.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork)) {
    throw 'A previous IPv4 address can only be supplied for explicit host-key recovery.'
}
if ($PublicKey -notmatch '^ssh-ed25519 [A-Za-z0-9+/]+={0,2}( [A-Za-z0-9_.-]+)?$') {
    throw 'Supply one Ed25519 public key, with an optional simple comment. Never supply a private key.'
}
$os = Get-CimInstance Win32_OperatingSystem -Property BuildNumber,ProductType
if ([int]$os.BuildNumber -lt 17763 -or [int]$os.ProductType -eq 2) {
    throw 'This setup requires Windows build 17763 or later and cannot run on a domain controller.'
}
if ($Mode -in @('Resume','RepairHostKeys')) {
    $state = Read-ResumableSshSetup -Configured:($Mode -eq 'RepairHostKeys')
    $sshDirectory = [pscustomobject]@{Exists=$state.sshDirectoryExisted; Sddl=$state.sshDirectoryOriginalSddl}
} else {
    $sshDirectory = Assert-NewSshSetup
}
$shellOverride = Get-ItemProperty -LiteralPath 'HKLM:\SOFTWARE\OpenSSH' -Name DefaultShell -ErrorAction SilentlyContinue
if ($shellOverride) { throw 'An existing SSH default shell is configured. No changes made; inspect it first.' }
if (Get-NetTCPConnection -State Listen -LocalPort 22 -ErrorAction SilentlyContinue) {
    throw 'Another process is already listening on port 22. No changes made; inspect it first.'
}
if (Get-NetFirewallProfile -PolicyStore ActiveStore | Where-Object Enabled -ne 'True') {
    throw 'A Windows Firewall profile is disabled. No changes made; inspect policy before enrollment.'
}

if ($Mode -eq 'Install') {
    $state = [ordered]@{
        owner = 'PCMRP-Pilot-SSH-v1'
        machineGuid = $machineGuid
        expectedAddress = $ExpectedAddress.IPAddressToString
        clientAddress = $ClientAddress.IPAddressToString
        accountSid = $null
        serviceCreated = $false
        defaultRuleCreated = $false
        allowRuleCreated = $false
        blockRuleCreated = $false
        configSha256 = $null
        completed = $false
        sshDirectoryExisted = $sshDirectory.Exists
        sshDirectoryOriginalSddl = $sshDirectory.Sddl
    }
}
function Save-SetupState {
    $state | ConvertTo-Json | Set-Content -LiteralPath $statePath -Encoding UTF8
}

if ($Mode -eq 'Install') {
    New-Item -ItemType Directory -Path $accessRoot | Out-Null
    Set-ProtectedAcl $accessRoot
    Save-SetupState
}
try {
    if ($Mode -eq 'Install') {
        $install = Install-DisabledSshFeature
        if ($install.RestartNeeded) { throw 'Windows requests a restart. Setup stopped; do not reboot the production VM automatically.' }
    }
    if ($Mode -ne 'RepairHostKeys') {
        Initialize-SshDirectory

        $randomBytes = New-Object byte[] 48
        $rng = [Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($randomBytes) } finally { $rng.Dispose() }
        $secret = ConvertTo-SecureString ('Aa1!' + [Convert]::ToBase64String($randomBytes)) -AsPlainText -Force
        try {
            $user = New-LocalUser -Name $accountName -Password $secret -PasswordNeverExpires -UserMayNotChangePassword -Description 'PCMRP SSH management; key-only standard user'
        } finally { $secret.Dispose(); [Array]::Clear($randomBytes, 0, $randomBytes.Length) }
        $state.accountSid = $user.SID.Value
        Save-SetupState
        $usersGroup = Get-LocalGroup -SID 'S-1-5-32-545'
        Add-LocalGroupMember -Group $usersGroup -Member $user
        if (Get-LocalGroupMember -SID 'S-1-5-32-544' | Where-Object { $_.SID -eq $user.SID }) {
            throw 'Unexpected administrator membership; refusing to enable access.'
        }
        Set-ProtectedAcl $accessRoot $user.SID
        # Keep the ownership journal private even though the authorized key is readable by its user.
        Set-ProtectedAcl $statePath
        $authorizedKeys = Join-Path $accessRoot 'authorized_keys'
        Set-Content -LiteralPath $authorizedKeys -Encoding ASCII -Value $PublicKey
        Set-ProtectedAcl $authorizedKeys $user.SID
        & (Join-Path $sshBin 'ssh-keygen.exe') -l -f $authorizedKeys | Out-Null
        if ($LASTEXITCODE -ne 0) { throw 'The supplied public key is invalid.' }
        $keyPath = $authorizedKeys.Replace('\', '/')
        @"
# Owned by PCMRP-Pilot-SSH-v1; fresh installation only.
Port 22
AddressFamily inet
ListenAddress $ExpectedAddress
AllowUsers $accountName@$ClientAddress
AuthenticationMethods publickey
PubkeyAuthentication yes
PasswordAuthentication no
AuthorizedKeysFile "$keyPath"
AllowAgentForwarding no
AllowTcpForwarding no
PermitTTY no
LogLevel VERBOSE
"@ | Set-Content -LiteralPath $configPath -Encoding ASCII
        Set-ProtectedAcl $configPath
        $state.configSha256 = (Get-FileHash -LiteralPath $configPath).Hash
        Save-SetupState
        & (Join-Path $sshBin 'ssh-keygen.exe') -A
        if ($LASTEXITCODE -ne 0) { throw 'SSH host key generation failed.' }
    }
    $hostPublicKey = Read-HostPublicKey
    Protect-HostPrivateKeys
    if ($Mode -eq 'RepairHostKeys') { Update-RecoveredClientAddress }
    Assert-SshConfiguration
    if ($Mode -eq 'RepairHostKeys') {
        Enable-NetFirewallRule -Name $blockRuleName | Out-Null
    } else {
        # Explicit blocks override unrelated broad allow rules; SSH also restricts the source address.
        $otherAddresses = @(Get-OtherIPv4Ranges $ClientAddress)
        New-NetFirewallRule -Name $blockRuleName -DisplayName 'Block PCMRP pilot SSH from other addresses' -Enabled True -Direction Inbound -Action Block -Protocol TCP -LocalPort 22 -LocalAddress $ExpectedAddress -RemoteAddress $otherAddresses -Program (Join-Path $sshBin 'sshd.exe') -Profile Any | Out-Null
        $state.blockRuleCreated = $true
        Save-SetupState
        New-NetFirewallRule -Name $ruleName -DisplayName 'PCMRP pilot SSH from development workstation' -Enabled False -Direction Inbound -Action Allow -Protocol TCP -LocalPort 22 -LocalAddress $ExpectedAddress -RemoteAddress $ClientAddress -Program (Join-Path $sshBin 'sshd.exe') -Profile Any | Out-Null
        $state.allowRuleCreated = $true
        Save-SetupState
    }
    if ((Get-NetFirewallRule -PolicyStore ActiveStore -Name $blockRuleName).Enabled -ne 'True') {
        throw 'The scoped SSH block rule is not effective; inspect Windows policy.'
    }
    Set-Service -Name sshd -StartupType Automatic
    Start-Service -Name sshd
    Start-Sleep -Seconds 2
    $running = Get-CimInstance Win32_Service -Filter "Name='sshd'" -ErrorAction Stop
    $listeners = @(Get-NetTCPConnection -State Listen -ErrorAction Stop | Where-Object LocalPort -eq 22)
    if ($running.State -ne 'Running' -or $listeners.Count -ne 1 -or
        $listeners[0].LocalAddress -ne $ExpectedAddress.IPAddressToString -or
        $listeners[0].OwningProcess -ne $running.ProcessId) {
        throw 'SSH did not remain running with its single enrolled listener.'
    }
    if ($Mode -eq 'RepairHostKeys') { Enable-LocalUser -SID ([Security.Principal.SecurityIdentifier]::new($state.accountSid)) }
    Enable-NetFirewallRule -Name $ruleName | Out-Null
    $result = [ordered]@{
        status = 'Ready for authenticated verification from the workstation'
        account = $accountName
        administrator = $false
        windowsBuild = $os.BuildNumber
        hostPublicKey = (($hostPublicKey.Trim() -split '\s+')[0..1] -join ' ')
        startup = 'Automatic; reboot survival has not been tested'
        disable = 'Run this same script with -Mode Disable locally as Administrator'
    } | ConvertTo-Json
    $state.completed = $true
    Save-SetupState
    Write-Output $result
} catch {
    $setupError = $_
    try { Disable-OwnedAccess } catch { Write-Warning "Cleanup needs administrator attention: $($_.Exception.Message)" }
    Write-Warning 'Setup did not complete. Files are retained for diagnosis; do not rerun installation blindly.'
    throw $setupError
}
