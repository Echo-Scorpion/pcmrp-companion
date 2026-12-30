# Protected pilot access plan. Importing this file changes no resource.
function Assert-PilotAdministrator {
    $ErrorActionPreference='Stop'
    $principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or -not [Environment]::Is64BitProcess -or
        $PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -lt 1) {
        throw 'Run in 64-bit Administrator Windows PowerShell 5.1 on the intended VM.'
    }
}

function Assert-PilotIpv4([string]$Address) {
    $parsed=$null
    if (-not [Net.IPAddress]::TryParse($Address,[ref]$parsed) -or $parsed.AddressFamily -ne 'InterNetwork' -or
        $parsed.IPAddressToString -cne $Address -or [Net.IPAddress]::IsLoopback($parsed) -or
        $parsed.GetAddressBytes()[0] -eq 0 -or $parsed.GetAddressBytes()[0] -ge 224) { throw 'Expected a canonical unicast IPv4 address.' }
}

function Assert-PilotAssignedAddress([string]$Address) {
    Assert-PilotIpv4 $Address
    if (-not @(Get-NetIPAddress -AddressFamily IPv4 -ErrorAction Stop | Where-Object IPAddress -eq $Address).Count) {
        throw 'Expected VM IPv4 address is not assigned locally.'
    }
}

function New-PilotDirectory([string]$Path, [Security.AccessControl.DirectorySecurity]$Descriptor) {
    $ErrorActionPreference='Stop'
    if (-not $Descriptor.AreAccessRulesProtected) { throw 'New pilot directories require a protected descriptor.' }
    if ($null -eq $Descriptor.GetOwner([Security.Principal.SecurityIdentifier])) { throw 'New pilot directories require an explicit owner.' }
    $null=Get-PilotRuleSignature $Descriptor
    Assert-PilotLocalPath $Path
    Assert-PilotPath ([IO.Path]::GetDirectoryName($Path))
    if ($null -eq ('Pcmrp.PilotSetup.PrivateDirectory' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Runtime.InteropServices;
namespace Pcmrp.PilotSetup {
    public static class PrivateDirectory {
        [StructLayout(LayoutKind.Sequential)]
        private struct SecurityAttributes {
            public int Length;
            public IntPtr Descriptor;
            [MarshalAs(UnmanagedType.Bool)] public bool InheritHandle;
        }
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="CreateDirectoryW")]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool CreateDirectory(string path, ref SecurityAttributes attributes);
        public static void Create(string path, byte[] descriptor) {
            IntPtr memory = Marshal.AllocHGlobal(descriptor.Length);
            try {
                Marshal.Copy(descriptor, 0, memory, descriptor.Length);
                var attributes = new SecurityAttributes {
                    Length=Marshal.SizeOf(typeof(SecurityAttributes)), Descriptor=memory, InheritHandle=false
                };
                // ERROR_ALREADY_EXISTS is a failure, including a concurrent
                // creation. Permissions exist at creation, not in a later fixup.
                if (!CreateDirectory(path, ref attributes)) throw new Win32Exception(Marshal.GetLastWin32Error());
            } finally { Marshal.FreeHGlobal(memory); }
        }
    }
}
'@
    }
    [Pcmrp.PilotSetup.PrivateDirectory]::Create($Path,$Descriptor.GetSecurityDescriptorBinaryForm())
    Assert-PilotPath $Path
    $actual=Get-Acl -LiteralPath $Path
    if (-not $actual.AreAccessRulesProtected -or
        $actual.GetOwner([Security.Principal.SecurityIdentifier]).Value -ne $Descriptor.GetOwner([Security.Principal.SecurityIdentifier]).Value -or
        (Get-PilotRuleSignature $actual) -cne (Get-PilotRuleSignature $Descriptor)) {
        throw 'Created pilot directory did not retain its required permissions.'
    }
}

function New-PilotDescriptor([bool]$Directory, [hashtable]$Grants = @{}, [bool]$Inherit = $true) {
    $ErrorActionPreference='Stop'
    $administrators=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
    $system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
    $acl=if ($Directory) { [Security.AccessControl.DirectorySecurity]::new() } else { [Security.AccessControl.FileSecurity]::new() }
    $acl.SetOwner($administrators)
    $acl.SetAccessRuleProtection($true,$false)
    $adminInheritance=if ($Directory) { 'ContainerInherit,ObjectInherit' } else { 'None' }
    foreach ($sid in @($administrators,$system)) {
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl',$adminInheritance,'None','Allow'))
    }
    $inheritance=if ($Directory -and $Inherit) { 'ContainerInherit,ObjectInherit' } else { 'None' }
    foreach ($entry in $Grants.GetEnumerator()) {
        if ($entry.Value -cnotin @('Read','ReadAndExecute','Modify') -or $entry.Key -in @($administrators.Value,$system.Value)) {
            throw 'Invalid pilot runtime access grant.'
        }
        $sid=[Security.Principal.SecurityIdentifier]::new($entry.Key)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,$entry.Value,$inheritance,'None','Allow'))
    }
    return $acl
}

function Get-PilotRuleSignature($Acl) {
    $ErrorActionPreference='Stop'
    $rules=@($Acl.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier]))
    $raw=[Security.AccessControl.RawSecurityDescriptor]::new($Acl.GetSecurityDescriptorBinaryForm(),0)
    if ($null -eq $raw.DiscretionaryAcl -or $raw.DiscretionaryAcl.Count -ne $rules.Count -or -not $Acl.AreAccessRulesCanonical) {
        throw 'Pilot access contains an unsupported descriptor.'
    }
    $signature=@(foreach ($rule in $rules) {
        '{0}:{1}:{2}:{3}:{4}' -f $rule.IdentityReference.Value,[int]$rule.FileSystemRights,[int]$rule.InheritanceFlags,[int]$rule.PropagationFlags,[int]$rule.AccessControlType
    })
    # NTFS may retain both explicit and inherited copies of the same grant.
    # Compare each identical SID/mask/inheritance/propagation/type once; never
    # merge distinct masks or ignore a deny, extra principal or scope change.
    return (($signature | Sort-Object -Unique) -join ';')
}

function Assert-PilotDescriptor($Acl, [bool]$Directory, [hashtable]$Grants = @{}, [bool]$Inherit = $true,
    [bool]$AllowInherited = $false, [bool]$AllowRuntimeOwner = $false) {
    $ErrorActionPreference='Stop'
    if (-not $AllowInherited -and -not $Acl.AreAccessRulesProtected) { throw 'Pilot access inherits unreviewed permissions.' }
    $owners=@('S-1-5-32-544','S-1-5-18')
    if ($AllowRuntimeOwner) {
        $owners+=@(foreach ($entry in $Grants.GetEnumerator()) { if ($entry.Value -eq 'Modify') { $entry.Key } })
    }
    if ($Acl.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin $owners) { throw 'Pilot path owner differs from enrollment.' }
    $expected=New-PilotDescriptor $Directory $Grants $Inherit
    if ((Get-PilotRuleSignature $Acl) -cne (Get-PilotRuleSignature $expected)) { throw 'Pilot access differs from the exact enrolled grants.' }
}

function Get-BaseServiceAccessPlan([hashtable]$Identities) {
    $ErrorActionPreference='Stop'
    if ($Identities.Count -ne 3 -or $Identities.app -cnotmatch '^S-1-5-80-(?:[0-9]+-){4}[0-9]+$' -or
        $Identities.database -cnotmatch '^S-1-5-80-(?:[0-9]+-){4}[0-9]+$' -or
        $Identities.pool -cnotmatch '^S-1-5-82-(?:[0-9]+-){4}[0-9]+$') {
        throw 'Expected distinct app/database service identities and a dedicated IIS pool identity.'
    }
    foreach ($sid in $Identities.Values) {
        if ([Security.Principal.SecurityIdentifier]::new($sid).Value -cne $sid) { throw 'Pilot identities must use canonical SID text.' }
    }
    if ($Identities.app -ceq $Identities.database) { throw 'Expected distinct app/database service identities.' }
    $plan=[ordered]@{}
    $rootGrants=@{}
    foreach ($sid in $Identities.Values) { $rootGrants[$sid]='ReadAndExecute' }
    $plan['']=@{grants=$rootGrants; inherit=$false}
    foreach ($name in @('admin','setup-host','enrollment')) { $plan[$name]=@{grants=@{}; inherit=$true} }
    foreach ($name in @('service','worker','backend')) {
        $plan[$name]=@{grants=@{$Identities.app='ReadAndExecute'}; inherit=$true}
    }
    foreach ($name in @('postgres','database-service','database')) {
        $plan[$name]=@{grants=@{$Identities.database='ReadAndExecute'}; inherit=$true}
    }
    foreach ($name in @('database/data','database/logs','database-runtime')) {
        $plan[$name]=@{grants=@{$Identities.database='Modify'}; inherit=$true}
    }
    foreach ($name in @('runtime','runtime/temp')) {
        $plan[$name]=@{grants=@{$Identities.app='Modify'}; inherit=$true}
    }
    $plan.site=@{grants=@{$Identities.pool='ReadAndExecute'}; inherit=$true}
    # Policy audience is stable per enrolled database instance. IIS reads this
    # administrator-published file, never the service's replaceable runtime file.
    $plan['site/audience.txt']=@{grants=@{$Identities.pool='Read'}; inherit=$false; kind='file'}
    $plan['runtime/boot.id']=@{grants=@{$Identities.app='Read'}; inherit=$false; kind='file'}
    $plan['database-runtime/boot.id']=@{grants=@{$Identities.database='Read'}; inherit=$false; kind='file'}
    return $plan
}

function Get-PilotAccessPlan([hashtable]$Identities) {
    $plan=Get-BaseServiceAccessPlan $Identities
    foreach ($name in @('report-worker','report-host')) {
        $plan[$name]=@{grants=@{$Identities.app='ReadAndExecute'}; inherit=$true}
    }
    $plan['runtime/reports']=@{grants=@{$Identities.app='Modify'}; inherit=$true}
    $plan['runtime/deadline.txt']=@{grants=@{$Identities.app='Read'}; inherit=$false; kind='file'}
    return $plan
}

function Assert-PilotSingleFile([string]$Path) {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Path
    if ($null -eq ('Pcmrp.PilotSetup.SingleFile' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
namespace Pcmrp.PilotSetup {
    public static class SingleFile {
        private const uint ShareReadWriteDelete = 1 | 2 | 4;
        private const uint OpenExisting = 3;
        private const uint OpenReparsePoint = 0x00200000;
        [StructLayout(LayoutKind.Sequential)]
        private struct Information {
            public uint Attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME Creation, Access, Write;
            public uint Volume, SizeHigh, SizeLow, Links, IndexHigh, IndexLow;
        }
        [DllImport("kernel32.dll", SetLastError=true)]
        [return: MarshalAs(UnmanagedType.Bool)]
        private static extern bool GetFileInformationByHandle(SafeFileHandle file, out Information information);
        [DllImport("kernel32.dll", CharSet=CharSet.Unicode, SetLastError=true, EntryPoint="CreateFileW")]
        private static extern SafeFileHandle Open(string path, uint access, uint share,
            IntPtr security, uint disposition, uint flags, IntPtr template);
        public static void Assert(string path) {
            // This is a metadata/link check, not a content read or file lock.
            // Zero data access also admits logs held exclusively by a live
            // database. Open the link itself so a reparse target is not followed.
            using (var file = Open(path, 0, ShareReadWriteDelete, IntPtr.Zero,
                OpenExisting, OpenReparsePoint, IntPtr.Zero)) {
                if (file.IsInvalid) {
                    int error = Marshal.GetLastWin32Error();
                    if (error == 2) throw new FileNotFoundException("The inspected file disappeared.", path);
                    throw new Win32Exception(error);
                }
                Information information;
                if (!GetFileInformationByHandle(file, out information)) throw new Win32Exception(Marshal.GetLastWin32Error());
                if (information.Links != 1 || (information.Attributes & 1040) != 0)
                    throw new IOException("Pilot permission changes require ordinary unaliased files.");
            }
        }
    }
}
'@
    }
    [Pcmrp.PilotSetup.SingleFile]::Assert($Path)
}

function Get-PilotPathAccess([string]$Relative, $Plan) {
    if ($Relative.Contains('\')) { throw 'Pilot access paths use relative forward slashes.' }
    if ($Relative) { foreach ($part in $Relative.Split('/')) { Assert-PilotPathPart $part } }
    if ($Plan.Contains($Relative)) {
        $entry=$Plan[$Relative]
        return @{grants=$entry.grants;inherit=$entry.inherit;kind=$(if ($entry['kind'] -eq 'file') { 'file' } else { 'directory' })}
    }
    $selected=''
    foreach ($name in $Plan.Keys) {
        if ($name -and $Plan[$name].inherit -and $Relative.StartsWith($name+'/',[StringComparison]::OrdinalIgnoreCase) -and $name.Length -gt $selected.Length) {
            $selected=$name
        }
    }
    if ($selected) { return @{grants=$Plan[$selected].grants;inherit=$true;kind=$null} }
    # Root traversal grants deliberately do not flow to unclassified children.
    return @{grants=@{};inherit=$true;kind=$null}
}

function Get-PilotAccessEntries([string]$Root, [string]$Relative, $Plan, [switch]$Verify, [switch]$CountEntries,
    [switch]$AllowWalTurnover) {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Root
    if ($Root.Length -le 3) { throw 'A drive root cannot be a pilot installation.' }
    if (-not (Get-Item -LiteralPath $Root -Force).PSIsContainer) { throw 'Pilot access root must be a directory.' }
    $null=Get-PilotPathAccess $Relative $Plan
    $first=if ($Relative) { Join-Path $Root $Relative.Replace('/','\') } else { $Root }
    # Each active directory holds one iterator. Verifying a mature installation
    # therefore needs memory proportional to its depth, even with years of history.
    $levels=[Collections.Generic.Stack[Collections.IEnumerator]]::new()
    $levels.Push(@($first).GetEnumerator())
    $entries=[Collections.Generic.List[object]]::new()
    $count=0L
    $walDirectory=Join-Path $Root 'database\data\pg_wal'
    $archiveDirectory=Join-Path $walDirectory 'archive_status'
    $walStartCount=-1L; $archiveStartCount=-1L; $walRetries=0
    try {
        while ($levels.Count) {
            $level=$levels.Peek()
            if (-not $level.MoveNext()) {
                $finished=$levels.Pop()
                if ($finished -is [IDisposable]) { $finished.Dispose() }
                continue
            }
            $path=[string]$level.Current
            if (-not $Verify -and $count -ge 25000) { throw 'Pilot access tree exceeds its bound.' }
            if ($AllowWalTurnover) {
                if ($path -ceq $walDirectory) { $walStartCount=$count }
                if ($path -ceq $archiveDirectory) { $archiveStartCount=$count }
            }
            try {
                Assert-PilotPath $path
                $item=Get-Item -LiteralPath $path -Force
                $name=if ($path -eq $Root) { '' } else { $path.Substring($Root.Length+1).Replace('\','/') }
                $access=Get-PilotPathAccess $name $Plan
                if (($access.kind -eq 'file' -and $item.PSIsContainer) -or ($access.kind -eq 'directory' -and -not $item.PSIsContainer)) {
                    throw 'Pilot permission path has the wrong kind.'
                }
                if (-not $item.PSIsContainer) { Assert-PilotSingleFile $path }
                if ($Verify) {
                    Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $item.PSIsContainer $access.grants $access.inherit ($null -eq $access.kind) $true
                } else {
                    # Permission changes must still validate their entire immutable
                    # bounded selection before the first descriptor is written.
                    $entries.Add(@{path=$path;relative=$name;directory=$item.PSIsContainer;access=$access})
                }
            } catch [Management.Automation.ItemNotFoundException], [IO.FileNotFoundException] {
                # Recheck the containing directory after a live WAL segment or its
                # archive marker retires. Its replacement must pass every normal check.
                if (-not $Verify -or -not $AllowWalTurnover -or $walRetries -ge 2) { throw }
                $cause=$_.Exception.GetBaseException()
                $missing=if ($_.Exception -is [Management.Automation.ItemNotFoundException]) { $_.Exception.ItemName } else { $cause.FileName }
                $directory=[IO.Path]::GetDirectoryName($path)
                $leaf=[IO.Path]::GetFileName($path)
                if ($directory -ceq $walDirectory -and $leaf -cmatch '\A[0-9A-F]{24}\z') { $restart=$walStartCount }
                elseif ($directory -ceq $archiveDirectory -and $leaf -cmatch '\A[0-9A-F]{24}\.(?:ready|done)\z') { $restart=$archiveStartCount }
                else { throw }
                if ($restart -lt 0 -or $missing -cne $path -or [IO.File]::Exists($path) -or [IO.Directory]::Exists($path) -or
                    -not [IO.Directory]::Exists($directory)) { throw }
                $finished=$levels.Pop()
                if ($finished -is [IDisposable]) { $finished.Dispose() }
                $levels.Push(@($directory).GetEnumerator())
                $count=$restart
                $walRetries++
                continue
            }
            $count++
            if ($item.PSIsContainer) {
                $levels.Push([IO.Directory]::EnumerateFileSystemEntries($path).GetEnumerator())
            }
        }
    } finally {
        while ($levels.Count) {
            $finished=$levels.Pop()
            if ($finished -is [IDisposable]) { $finished.Dispose() }
        }
    }
    if (-not $Verify) { return $entries.ToArray() }
    if ($CountEntries) { return $count }
}

function Assert-PilotAccessTransition($Entry, $Plan) {
    $ErrorActionPreference='Stop'
    $acl=Get-Acl -LiteralPath $Entry.path
    $access=$Entry.access
    # A selected tree is either newly administrator-only, already enrolled, or
    # a new administrator-owned file inheriting its enrolled parent's grants.
    try { Assert-PilotDescriptor $acl $Entry.directory $access.grants $access.inherit $true $true; return } catch { }
    try { Assert-PilotDescriptor $acl $Entry.directory @{} $true $true; return } catch { }
    if ($Entry.relative.Contains('/')) {
        $parent=$Entry.relative.Substring(0,$Entry.relative.LastIndexOf('/'))
        $inherited=Get-PilotPathAccess $parent $Plan
        if ($inherited.inherit) {
            try { Assert-PilotDescriptor $acl $Entry.directory $inherited.grants $true $true; return } catch { }
        }
    }
    throw ('Unexpected existing pilot access at '+$Entry.relative+'; no permission repair or adoption is attempted.')
}

function Assert-PilotTreeAccess([string]$Root, [string]$Relative, $Plan, [switch]$CountEntries, [switch]$AllowWalTurnover) {
    $ErrorActionPreference='Stop'
    Get-PilotAccessEntries $Root $Relative $Plan -Verify -CountEntries:$CountEntries -AllowWalTurnover:$AllowWalTurnover
}

function Set-PilotTreeAccess([string]$Root, [string]$Relative, $Plan) {
    $ErrorActionPreference='Stop'
    # Caller must establish root ownership and exclude runtime writers from the
    # selected tree, normally by stopping services. A new private sealed-input
    # subtree can instead receive only read grants after byte verification.
    # Validate the whole selected tree before changing its first descriptor.
    $entries=@(Get-PilotAccessEntries $Root $Relative $Plan)
    foreach ($entry in $entries) { Assert-PilotAccessTransition $entry $Plan }
    foreach ($entry in $entries) {
        Assert-PilotPath $entry.path
        if (-not $entry.directory) { Assert-PilotSingleFile $entry.path }
        Assert-PilotAccessTransition $entry $Plan
        $access=$entry.access
        Set-Acl -LiteralPath $entry.path -AclObject (New-PilotDescriptor $entry.directory $access.grants $access.inherit)
        Assert-PilotDescriptor (Get-Acl -LiteralPath $entry.path) $entry.directory $access.grants $access.inherit
    }
    Assert-PilotTreeAccess $Root $Relative $Plan
}

function Get-PilotSetupUserSid { return [Security.Principal.WindowsIdentity]::GetCurrent().User.Value }

function Invoke-OwnedDatabaseInitialization([string]$Root, [hashtable]$Record, [scriptblock]$Initialize) {
    $ErrorActionPreference='Stop'
    # The fixed profile caller has admitted stopped services and enrollment.
    # Claims and failed restoration remain evidence, never an automatic retry.
    $sid=Get-PilotSetupUserSid
    $temporary=Get-PilotInitializationPlan $sid
    $recordCopy=$Record.Clone()
    $recordCopy.sid=$sid
    Write-PilotNewJson (Join-Path $Root 'admin/initialization-access.json') $recordCopy
    $failure=$null; $cleanupFailure=$null; $result=$null
    try {
        # initdb disables its Administrators SID. Grant only its existing user
        # access to binaries, the password, temporary files and new database.
        Set-PilotTreeAccess $Root '' $temporary
        $result=& $Initialize
    } catch { $failure=$_.Exception.Message }
    finally {
        try { Restore-PilotInitializationAccess $Root $temporary } catch { $cleanupFailure=$_.Exception.Message }
    }
    if ($failure -or $cleanupFailure) { throw ('Database initialization did not complete with restored permissions. '+$failure+' '+$cleanupFailure) }
    $recordCopy.restored=$true
    Write-PilotNewJson (Join-Path $Root 'admin/initialization-access.complete.json') $recordCopy
    return $result
}

function Get-PilotInitializationPlan([string]$Sid) {
    if ($Sid -cnotmatch '^S-1-5-21-(?:[0-9]+-){3}[0-9]+$' -or
        [Security.Principal.SecurityIdentifier]::new($Sid).Value -cne $Sid) { throw 'Expected the existing setup user SID.' }
    $plan=[ordered]@{}
    foreach ($name in @('','admin')) { $plan[$name]=@{grants=@{$Sid='ReadAndExecute'};inherit=$false} }
    $plan.postgres=@{grants=@{$Sid='ReadAndExecute'};inherit=$true}
    foreach ($name in @('database','admin/temp')) { $plan[$name]=@{grants=@{$Sid='Modify'};inherit=$true} }
    $plan['admin/initial-password']=@{grants=@{$Sid='Read'};inherit=$false;kind='file'}
    return $plan
}

function Restore-PilotInitializationAccess([string]$Root, $Plan) {
    $ErrorActionPreference='Stop'
    $entries=@(Get-PilotAccessEntries $Root '' $Plan)
    foreach ($entry in $entries) {
        $access=$entry.access
        # A partial permission application may leave the original descriptor.
        # Only the exact temporary initializer may own its new Modify outputs.
        try { Assert-PilotDescriptor (Get-Acl -LiteralPath $entry.path) $entry.directory $access.grants $access.inherit $true $true }
        catch { Assert-PilotDescriptor (Get-Acl -LiteralPath $entry.path) $entry.directory @{} $true $true }
    }
    foreach ($entry in $entries) {
        Assert-PilotPath $entry.path
        if (-not $entry.directory) { Assert-PilotSingleFile $entry.path }
        Set-Acl -LiteralPath $entry.path -AclObject (New-PilotDescriptor $entry.directory)
        Assert-PilotDescriptor (Get-Acl -LiteralPath $entry.path) $entry.directory
    }
    Assert-PilotTreeAccess $Root '' ([ordered]@{''=@{grants=@{};inherit=$true}})
}
