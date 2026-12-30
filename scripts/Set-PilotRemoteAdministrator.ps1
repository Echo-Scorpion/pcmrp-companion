#requires -Version 5.1
<#
.SYNOPSIS
Grants or removes administrator membership for the existing enrolled SSH account.
.DESCRIPTION
Run once in the VM's elevated Windows PowerShell. No accounts, keys, SSH settings,
firewall rules, services, or production data are created or changed. Enable grants
full local administrator rights, not a command allowlist. Verify a fresh SSH login.
Disable removes membership for future logons; existing tokens are not revoked.
#>
[CmdletBinding()]
param(
    [ValidateSet('Enable', 'Disable', 'Status')][string]$Mode = 'Status',
    [Parameter(Mandatory)][ipaddress]$ExpectedAddress
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
$accountName = 'pcmrp-agent'
$administratorsSid = 'S-1-5-32-544'
$accessRoot = Join-Path $env:ProgramData 'PCMRPRemoteAccess'
$statePath = Join-Path $accessRoot 'ownership.json'
$configPath = Join-Path $env:ProgramData 'ssh\sshd_config'
$sshdPath = Join-Path $env:WINDIR 'System32\OpenSSH\sshd.exe'

function Assert-EnrollmentIdentity($State, $User, [string]$MachineGuid, [string]$Address) {
    if ($State.owner -ne 'PCMRP-Pilot-SSH-v1' -or $State.machineGuid -ne $MachineGuid -or
        $State.expectedAddress -ne $Address -or $State.completed -ne $true -or
        $User.Name -ne 'pcmrp-agent' -or $State.accountSid -ne $User.SID.Value) {
        throw 'The completed SSH enrollment, VM address, or account identity does not match.'
    }
}

function Assert-EnrollmentFile([string]$Path, [bool]$Directory, [string]$ReaderSid, [switch]$AllowOtherReaders) {
    $item = Get-Item -LiteralPath $Path -Force
    if ($item.PSIsContainer -ne $Directory -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
        throw 'SSH enrollment path is not an ordinary file or directory.'
    }
    $acl = Get-Acl -LiteralPath $Path
    $trusted = @('S-1-5-18', 'S-1-5-32-544')
    $readRights = [Security.AccessControl.FileSystemRights]::ReadAndExecute -bor [Security.AccessControl.FileSystemRights]::Synchronize
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) {
        throw 'SSH enrollment ownership changed.'
    }
    foreach ($rule in $acl.GetAccessRules($true, $true, [Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted -and
            -not (($AllowOtherReaders -or ($ReaderSid -and $rule.IdentityReference.Value -eq $ReaderSid)) -and
                -not ($rule.FileSystemRights -band (-bnot $readRights)))) {
            throw 'SSH enrollment permits an unexpected writer or reader.'
        }
    }
}

function Assert-EffectiveRestrictions([string[]]$Lines, [string]$ClientAddress, [string]$KeyPath) {
    foreach ($required in @(
        'authenticationmethods publickey', 'passwordauthentication no', 'pubkeyauthentication yes',
        "allowusers pcmrp-agent@$ClientAddress", "authorizedkeysfile $KeyPath",
        'permittty no', 'allowtcpforwarding no', 'allowagentforwarding no'
    )) {
        if ($Lines -notcontains $required) { throw "SSH restriction was not verified: $required" }
    }
}

function Assert-RemoteAccessRestrictions {
    # Original enrollment preserves ordinary read-only ACEs on an existing SSH directory.
    Assert-EnrollmentFile (Split-Path $configPath) $true '' -AllowOtherReaders
    Assert-EnrollmentFile $configPath $false ''
    $keysPath = Join-Path $accessRoot 'authorized_keys'
    Assert-EnrollmentFile $keysPath $false $user.SID.Value
    if (-not $user.Enabled -or (Get-FileHash -LiteralPath $configPath -Algorithm SHA256).Hash -ne $state.configSha256) {
        throw 'The SSH account is disabled or the enrolled configuration changed.'
    }
    $service = Get-CimInstance Win32_Service -Filter "Name='sshd'"
    if (-not $service -or $service.State -ne 'Running' -or $service.StartName -ne 'LocalSystem' -or
        $service.PathName.Trim().Trim('"') -ne $sshdPath) {
        throw 'The enrolled SSH service is not running with its expected executable and identity.'
    }
    & $sshdPath -t -f $configPath
    if ($LASTEXITCODE -ne 0) { throw 'SSH configuration validation failed.' }
    $effective = @(& $sshdPath -T -f $configPath -C "user=$accountName,host=pilot,addr=$($state.clientAddress)")
    if ($LASTEXITCODE -ne 0) { throw 'SSH effective configuration could not be read.' }
    Assert-EffectiveRestrictions $effective $state.clientAddress $keysPath.Replace('\', '/')
}

function Test-AdministratorMembership($User) {
    return [bool]@(Get-LocalGroupMember -SID $administratorsSid -ErrorAction Stop |
        Where-Object { $_.SID.Value -eq $User.SID.Value }).Count
}

function Set-AdministratorMembership($User, [bool]$Enabled) {
    $before = Test-AdministratorMembership $User
    if (-not $Enabled) {
        if ($before) { Remove-LocalGroupMember -SID $administratorsSid -Member $User -ErrorAction Stop }
        if (Test-AdministratorMembership $User) { throw 'Administrator membership removal could not be verified.' }
        return ($before -ne $Enabled)
    }
    Assert-RemoteAccessRestrictions
    try {
        if (-not $before) { Add-LocalGroupMember -SID $administratorsSid -Member $User -ErrorAction Stop }
        if (-not (Test-AdministratorMembership $User)) { throw 'Administrator membership was not added.' }
        # Group-dependent Match rules are reevaluated after promotion.
        Assert-RemoteAccessRestrictions
    } catch {
        $enableError = $_
        if (-not $before) {
            try {
                if (Test-AdministratorMembership $User) {
                    Remove-LocalGroupMember -SID $administratorsSid -Member $User -ErrorAction Stop
                }
                if (Test-AdministratorMembership $User) { throw 'Membership is still present.' }
            } catch {
                throw "Enable failed: $($enableError.Exception.Message) Rollback also failed: $($_.Exception.Message)"
            }
        }
        throw $enableError
    }
    return ($before -ne $Enabled)
}

$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not [Environment]::Is64BitProcess -or -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) {
    throw 'Run in 64-bit Administrator PowerShell on the VM.'
}
if ($ExpectedAddress.AddressFamily -ne [Net.Sockets.AddressFamily]::InterNetwork -or
    -not (Get-NetIPAddress -AddressFamily IPv4 | Where-Object IPAddress -eq $ExpectedAddress.IPAddressToString)) {
    throw 'The expected VM address is not assigned to this computer.'
}
$user = Get-LocalUser -Name $accountName
Assert-EnrollmentFile $accessRoot $true $user.SID.Value
Assert-EnrollmentFile $statePath $false ''
$state = Get-Content -LiteralPath $statePath -Raw | ConvertFrom-Json
$machineGuid = Get-ItemPropertyValue -LiteralPath 'HKLM:\SOFTWARE\Microsoft\Cryptography' -Name MachineGuid
Assert-EnrollmentIdentity $state $user $machineGuid $ExpectedAddress.IPAddressToString
$changed = $false
if ($Mode -ne 'Status') { $changed = Set-AdministratorMembership $user ($Mode -eq 'Enable') }
[pscustomobject]@{
    observedAtUtc = [DateTime]::UtcNow.ToString('o')
    mode = $Mode
    account = $accountName
    accountSid = $user.SID.Value
    administratorMember = Test-AdministratorMembership $user
    membershipChanged = $changed
    next = 'Verify a fresh SSH connection; existing logon tokens retain their original rights.'
    scope = 'Existing enrolled account membership only; no service, firewall, key, or production data changes'
} | ConvertTo-Json
