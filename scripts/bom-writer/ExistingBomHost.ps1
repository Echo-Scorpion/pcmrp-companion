# Helpers for the local operator on the enrolled company data host.
. (Join-Path $PSScriptRoot '../probes/policy-service/HostPackage.ps1')
. (Join-Path $PSScriptRoot '../probes/policy-service/HostSecurity.ps1')

function Assert-BomFixedPath([string]$Path) {
    Assert-PilotLocalPath $Path
    $drive = New-Object IO.DriveInfo([IO.Path]::GetPathRoot($Path))
    if ($drive.DriveType -ne 'Fixed' -or $drive.DriveFormat -ne 'NTFS' -or $Path.Contains('~')) {
        throw 'Expected a fixed local NTFS path without aliases.'
    }
    Assert-PilotPath $Path
}

function Get-BomDetachedRoot([string]$Backend) {
    $run = Split-Path -Parent $Backend
    $runs = Join-Path $env:LOCALAPPDATA 'PCMRPCompanion\Rehearsals\engineering-bom-970p\direct-writer-qualification\runs'
    if ((Split-Path -Parent $run) -ne $runs -or (Split-Path -Leaf $run) -cnotmatch '^[a-f0-9]{32}$' -or
        $Backend -ne (Join-Path $run 'backend')) { throw 'Unknown detached rehearsal root.' }
    return $run
}

function Assert-BomBackend([string]$Backend,[bool]$Detached) {
    Assert-BomFixedPath $Backend
    if ($Detached) { $null = Get-BomDetachedRoot $Backend }
    elseif ($Backend -ne (Join-Path $env:ProgramData 'PCMRPCompanionService\backend')) { throw 'Unexpected host enrollment root.' }
    else {
        $principal = New-Object Security.Principal.WindowsPrincipal([Security.Principal.WindowsIdentity]::GetCurrent())
        if (-not [Environment]::Is64BitProcess -or -not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'Use elevated 64-bit PowerShell on the company data host.' }
    }
}

function Get-BomDataIdentity([string]$Path) {
    Assert-BomFixedPath $Path
    if (-not ('Companion.BomHostIdentity' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
namespace Companion {
    public static class BomHostIdentity {
        [StructLayout(LayoutKind.Sequential)]
        struct Info {
            public uint attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME creation, access, write;
            public uint volume, high, low, links, indexHigh, indexLow;
        }
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
        static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
            uint disposition, uint flags, IntPtr template);
        [DllImport("kernel32.dll", SetLastError=true)]
        static extern bool GetFileInformationByHandle(SafeFileHandle handle, out Info info);
        public static string Get(string path) {
            using (var h=CreateFile(path,0,7,IntPtr.Zero,3,0x02000000,IntPtr.Zero)) {
                Info i;
                if (h.IsInvalid || !GetFileInformationByHandle(h,out i)) throw new Win32Exception(Marshal.GetLastWin32Error());
                if ((i.attributes & 0x10) == 0 && i.links != 1) throw new System.IO.IOException("Expected one native file link.");
                return String.Format("{0:X8}:{1:X8}{2:X8}",i.volume,i.indexHigh,i.indexLow);
            }
        }
    }
}
'@
    }
    return [Companion.BomHostIdentity]::Get($Path)
}

function Get-BomDirectoryDescriptor([string]$Sid,[string]$Access) {
    $mask = switch ($Access) {
        'ReadAndExecute' { '0x1200a9' }
        'Modify' { '0x1301bf' }
        default { throw 'Unexpected service grant.' }
    }
    $acl = New-Object Security.AccessControl.DirectorySecurity
    $acl.SetSecurityDescriptorSddlForm("O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;$mask;;;$Sid)")
    return $acl
}
function New-BomPrivateDirectory([string]$Path,[string]$Sid,[string]$Access) {
    Assert-PilotPath (Split-Path -Parent $Path)
    $acl = Get-BomDirectoryDescriptor $Sid $Access
    if ($PSVersionTable.PSVersion.Major -le 5) {
        $null = [IO.Directory]::CreateDirectory($Path,$acl)
    } else { New-PilotDirectory $Path $acl }
}
function Assert-BomPrivateDirectory([string]$Path,[string]$Sid,[string]$Access) {
    $acl = Get-Acl -LiteralPath $Path
    $expected = Get-BomDirectoryDescriptor $Sid $Access
    $sections = [Security.AccessControl.AccessControlSections]'Owner,Access'
    if (-not $acl.AreAccessRulesProtected -or $acl.GetSecurityDescriptorSddlForm($sections) -cne $expected.GetSecurityDescriptorSddlForm($sections)) {
        throw 'Directory ownership or grants differ from the dedicated service profile.'
    }
}

function Assert-BomOrdinaryFile([string]$Path) {
    $null=Get-BomDataIdentity $Path
    if (-not [IO.File]::Exists($Path)) { throw 'Expected a single ordinary file.' }
}

function Install-BomVerifiedMember([string]$Source,[string]$Destination,[string]$Sha256,[string]$PublisherPin) {
    if ($Sha256 -cnotmatch '\A[A-F0-9]{64}\z') {throw 'Expected the package member fingerprint.'}
    Assert-BomOrdinaryFile $Source
    Assert-PilotLocalPath $Destination
    $directory=Split-Path -Parent $Destination
    Assert-BomFixedPath $directory
    if (-not (Test-Path -LiteralPath $Destination)) {
        $temp=Join-Path $directory ([guid]::NewGuid().ToString('N')+[IO.Path]::GetExtension($Destination))
        $ownsTemp=$false
        try {
            $output=[IO.File]::Open($temp,'CreateNew','Write','None')
            $ownsTemp=$true
            try {
                $inputFile=[IO.File]::Open($Source,'Open','Read','Read')
                try { $inputFile.CopyTo($output); $output.Flush($true) } finally { $inputFile.Dispose() }
            } finally { $output.Dispose() }
            if ((Get-FileHash -LiteralPath $temp).Hash -cne $Sha256) {throw 'Staged bytes differ from the expected package member.'}
            if ($PublisherPin) {Assert-CompanionAuthenticode $temp $PublisherPin}
            try { [IO.File]::Move($temp,$Destination); $ownsTemp=$false }
            catch [IO.IOException] { if (-not [IO.File]::Exists($Destination)) {throw} }
        } finally { if ($ownsTemp) { [IO.File]::Delete($temp) } }
    }
    Assert-BomOrdinaryFile $Destination
    if ((Get-FileHash -LiteralPath $Destination).Hash -cne $Sha256) { throw 'The installed file belongs to a different release.' }
    if ($PublisherPin) {Assert-CompanionAuthenticode $Destination $PublisherPin}
}

function Get-BomNativeCohort([switch]$RoutineExistingBom) {
    $bom=@('BOM.DBF','BOM.FPT','BOM.CDX','BOMPROOT.IDX','RTMPLATE.DBF','RTMPLATE.CDX','RTMPLATE.IDX')
    if ($RoutineExistingBom) {return $bom}
    return $bom + @('PARTMAST.DBF','PARTMAST.FPT','PARTMAST.CDX')
}
function Test-BomJournalName([string]$Name) {
    return $Name -cmatch '\A(?:writer\.lock|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\.(?:intent|committed)|[0-9a-f]{32}\.new)\z'
}
function Read-BomBackupReceipt([string]$Path) {
    Assert-BomOrdinaryFile $Path
    $bytes=[IO.File]::ReadAllBytes($Path)
    $encoding=New-Object Text.UTF8Encoding($false,$true)
    $receipt=$encoding.GetString($bytes)|ConvertFrom-Json
    if ($receipt.schema -cnotin @('companion-bom-native-backup-1','companion-routine-bom-native-backup-1') -or $receipt.files -isnot [array]) {throw 'Invalid BOM backup receipt.'}
    $expected=@(Get-BomNativeCohort -RoutineExistingBom:($receipt.schema -ceq 'companion-routine-bom-native-backup-1'))
    $seen=@{}
    foreach($row in $receipt.files) {
        if ($row.group -isnot [string] -or $row.name -isnot [string] -or $row.sha256 -isnot [string] -or
            $row.group -cnotin @('data','journal') -or $row.sha256 -cnotmatch '\A[A-F0-9]{64}\z' -or
            ($row.group -ceq 'data' -and $row.name -cnotin $expected) -or
            ($row.group -ceq 'journal' -and -not (Test-BomJournalName $row.name))) {throw 'Unexpected backup member.'}
        $key=$row.group+'\'+$row.name
        if ($seen.ContainsKey($key)) {throw 'Duplicate backup member.'}
        $seen[$key]=$true
    }
    foreach($leaf in $expected){if(-not $seen.ContainsKey('data\'+$leaf)){throw 'Incomplete native backup cohort.'}}
    if(-not $seen.ContainsKey('journal\writer.lock')){throw 'Missing writer journal.'}
    $sha=[Security.Cryptography.SHA256]::Create()
    try {$fingerprint=[BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','')} finally {$sha.Dispose()}
    return [pscustomobject]@{receipt=$receipt;sha256=$fingerprint}
}

function Assert-BomBackupParent([string]$Path) {
    Assert-BomFixedPath $Path
    $trusted = @('S-1-5-18','S-1-5-32-544')
    $acl=Get-Acl -LiteralPath $Path
    if ($acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $trusted) { throw 'Use an administrator-owned backup location.' }
    $raw=New-Object Security.AccessControl.RawSecurityDescriptor($acl.GetSecurityDescriptorBinaryForm(),0)
    if ($null -eq $raw.DiscretionaryAcl) { throw 'Unprotected backup location.' }
    foreach ($rule in $acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin $trusted -and ([long]$rule.FileSystemRights -band 0xD0156)) {
            throw 'The backup location permits an untrusted writer.'
        }
    }
}
function Assert-BomPrivateBackupItem([string]$Path) {
    Assert-BomBackupParent $Path
    $acl=Get-Acl -LiteralPath $Path
    $rules=@($acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    if ($rules.Count -ne 2 -or -not $acl.AreAccessRulesCanonical) {throw 'The recovery copy must be private to Administrators and SYSTEM.'}
    $seen=@{}
    foreach($rule in $rules) {
        $sid=$rule.IdentityReference.Value
        if ($sid -notin @('S-1-5-18','S-1-5-32-544') -or $seen.ContainsKey($sid) -or $rule.AccessControlType -ne 'Allow' -or
            $rule.FileSystemRights -ne [Security.AccessControl.FileSystemRights]::FullControl) {throw 'Untrusted recovery file access.'}
        $seen[$sid]=$true
    }
}
function New-BomRecoveryDirectory([string]$Path,[bool]$Detached) {
    Assert-PilotLocalPath $Path
    $parent=Split-Path -Parent $Path
    Assert-BomFixedPath $parent
    if (Test-Path -LiteralPath $Path) {throw 'Choose an unused recovery directory.'}
    if ($Detached) { $null=New-Item -ItemType Directory -Path $Path; return }
    Assert-BomBackupParent $parent
    $acl=New-Object Security.AccessControl.DirectorySecurity
    $acl.SetSecurityDescriptorSddlForm('O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)')
    if ($PSVersionTable.PSVersion.Major -le 5) {$null=[IO.Directory]::CreateDirectory($Path,$acl)}
    else {New-PilotDirectory $Path $acl}
    Assert-BomPrivateBackupItem $Path
}
function Get-BomDetachedRecoveryRun([string]$Path) {
    Assert-PilotLocalPath $Path
    $runs=Join-Path $env:LOCALAPPDATA 'PCMRPCompanion\Rehearsals\engineering-bom-970p\direct-writer-qualification\runs'
    $prefix=$runs+'\'
    if (-not $Path.StartsWith($prefix,[StringComparison]::OrdinalIgnoreCase)) {throw 'Expected a detached recovery run.'}
    $run=$Path.Substring($prefix.Length).Split('\')[0]
    if ($run -cnotmatch '\A[0-9a-f]{32}\z' -or $Path -eq (Join-Path $runs $run)) {throw 'Invalid detached recovery directory.'}
    return Join-Path $runs $run
}
function Confirm-BomCreatedRecoveryFile([string]$Path) {
    $acl=Get-Acl -LiteralPath $Path
    $owner=$acl.GetOwner([Security.Principal.SecurityIdentifier]).Value
    if ($owner -cnotin @('S-1-5-18','S-1-5-32-544') -and $owner -ceq [Security.Principal.WindowsIdentity]::GetCurrent().User.Value) {
        $acl.SetOwner((New-Object Security.Principal.SecurityIdentifier('S-1-5-32-544')))
        Set-Acl -LiteralPath $Path -AclObject $acl
    }
    Assert-BomPrivateBackupItem $Path
}
