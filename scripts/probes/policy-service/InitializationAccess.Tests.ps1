# Only new TestDrive fixtures. Orchestration/ACL application is mocked except
# one new file's descriptor in the explicit restricted-token regression below.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','Set-UpPilotHost.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot initialization syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) { . ([scriptblock]::Create($function.Extent.Text)) }
}

Describe 'Temporary initialization permissions' {
    BeforeEach {
        $sid='S-1-5-21-1-2-3-1001'
        $plan=Get-PilotInitializationPlan $sid
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        foreach ($name in @('admin/temp','database/data','postgres/bin','backend')) { New-Item -ItemType Directory -Path (Join-Path $root $name) -Force | Out-Null }
        foreach ($name in @('admin/initial-password','admin/bootstrap.json','database/data/PG_VERSION','postgres/bin/initdb.exe')) { [IO.File]::WriteAllText((Join-Path $root $name),'synthetic') }
        $script:initializerAcls=@{}; $script:initializerWrites=0
        foreach ($entry in @(Get-PilotAccessEntries $root '' $plan)) {
            $acl=New-PilotDescriptor $entry.directory $entry.access.grants $entry.access.inherit
            if ($entry.relative -eq 'database/data/PG_VERSION') { $acl.SetOwner([Security.Principal.SecurityIdentifier]::new($sid)) }
            $script:initializerAcls[$entry.path]=$acl
        }
        Mock Get-Acl { $script:initializerAcls[@($LiteralPath)[0]] }
        Mock Set-Acl { $script:initializerAcls[@($LiteralPath)[0]]=$AclObject; $script:initializerWrites++ }
    }
    It 'limits the existing user to required temporary inputs and outputs' {
        (Get-PilotPathAccess '' $plan).inherit | Should Be $false
        (Get-PilotPathAccess 'admin' $plan).inherit | Should Be $false
        (Get-PilotPathAccess 'admin/initial-password' $plan).grants[$sid] | Should Be 'Read'
        (Get-PilotPathAccess 'postgres/bin/initdb.exe' $plan).grants[$sid] | Should Be 'ReadAndExecute'
        (Get-PilotPathAccess 'database/data/PG_VERSION' $plan).grants[$sid] | Should Be 'Modify'
        (Get-PilotPathAccess 'admin/temp/temporary' $plan).grants[$sid] | Should Be 'Modify'
        foreach ($path in @('admin/bootstrap.json','admin/cluster.id','backend/backend.json','runtime','service','signing-public.cer')) {
            (Get-PilotPathAccess $path $plan).grants.Count | Should Be 0
        }
    }
    It 'hands back only the exact temporary user-owned outputs and removes all temporary grants' {
        Restore-PilotInitializationAccess $root $plan
        $script:initializerWrites | Should Be $script:initializerAcls.Count
        foreach ($entry in @(Get-PilotAccessEntries $root '' $plan)) {
            { Assert-PilotDescriptor $script:initializerAcls[$entry.path] $entry.directory } | Should Not Throw
        }
    }
    It 'can restore after only part of the temporary plan was applied' {
        $script:initializerAcls[(Join-Path $root 'admin/initial-password')]=New-PilotDescriptor $false
        { Restore-PilotInitializationAccess $root $plan } | Should Not Throw
    }
    It 'does not adopt an unrelated owner or unexpected grant' {
        $path=Join-Path $root 'database/data/PG_VERSION'
        $script:initializerAcls[$path].SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-21-1-2-3-1002'))
        { Restore-PilotInitializationAccess $root $plan } | Should Throw
        $script:initializerWrites | Should Be 0
    }
    It 'does not permit the temporary user to own an immutable input' {
        $path=Join-Path $root 'postgres/bin/initdb.exe'
        $script:initializerAcls[$path].SetOwner([Security.Principal.SecurityIdentifier]::new($sid))
        { Restore-PilotInitializationAccess $root $plan } | Should Throw
        $script:initializerWrites | Should Be 0
    }
}

Describe 'Initialization lifetime and permission handback' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path (Join-Path $root 'admin') -Force | Out-Null
        $instance=[guid]::NewGuid().ToString('D')
        $script:initEvents=@(); $script:initFailure=''
        Mock Assert-PilotSetupState {}
        Mock Get-PilotSetupUserSid { 'S-1-5-21-1-2-3-1001' }
        Mock Set-PilotTreeAccess { $script:initEvents+='grant'; if ($script:initFailure -eq 'grant') { throw 'partial grant' } }
        Mock Invoke-PilotSetup { $script:initEvents+='initialize'; if ($script:initFailure -eq 'receipt') { throw 'missing native receipt' } }
        Mock Restore-PilotInitializationAccess { $script:initEvents+='restore'; if ($script:initFailure -eq 'restore') { throw 'unverified restoration' } }
    }
    It 'requires native completion and restoration before publishing completion' {
        Initialize-PilotDatabase $root $instance ('A'*64)
        $script:initEvents | Should Be @('grant','initialize','restore')
        (Read-PilotJson (Join-Path $root 'admin/initialization-access.complete.json')).restored | Should Be $true
    }
    It 'attempts restoration after partial grants or absent native cleanup' {
        $script:initFailure='grant'
        { Initialize-PilotDatabase $root $instance ('A'*64) } | Should Throw 'restored permissions'
        $script:initEvents | Should Be @('grant','restore')
        Test-Path -LiteralPath (Join-Path $root 'admin/initialization-access.complete.json') | Should Be $false
        # A second installation uses a distinct root; retained intent blocks retry.
        { Initialize-PilotDatabase $root $instance ('A'*64) } | Should Throw
    }
    It 'does not advance when the native child receipt is missing' {
        $script:initFailure='receipt'
        { Initialize-PilotDatabase $root $instance ('A'*64) } | Should Throw 'missing native receipt'
        $script:initEvents | Should Be @('grant','initialize','restore')
        Test-Path -LiteralPath (Join-Path $root 'admin/initialization-access.complete.json') | Should Be $false
    }
    It 'does not advance when permission restoration is unverified' {
        $script:initFailure='restore'
        { Initialize-PilotDatabase $root $instance ('A'*64) } | Should Throw 'unverified restoration'
        Test-Path -LiteralPath (Join-Path $root 'admin/initialization-access.complete.json') | Should Be $false
    }
}

Describe 'Actual Windows restricted-token access' {
    BeforeEach {
        if ($null -eq ('Pcmrp.InitializationTest.RestrictedRead' -as [type])) {
            Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
namespace Pcmrp.InitializationTest {
    public static class RestrictedRead {
        [StructLayout(LayoutKind.Sequential)] struct SidAndAttributes { public IntPtr Sid; public uint Attributes; }
        [DllImport("kernel32.dll")] static extern IntPtr GetCurrentProcess();
        [DllImport("kernel32.dll")] static extern bool CloseHandle(IntPtr value);
        [DllImport("advapi32.dll", SetLastError=true)] static extern bool OpenProcessToken(IntPtr process, uint rights, out IntPtr token);
        [DllImport("advapi32.dll", SetLastError=true)] static extern bool CreateRestrictedToken(IntPtr token, uint flags,
            uint count, [In] SidAndAttributes[] disable, uint privileges, IntPtr remove, uint restrictedCount, IntPtr restrictedSids, out IntPtr result);
        public static bool CanRead(string path) { return Access(path,false); }
        public static bool CanCreate(string path) { return Access(path,true); }
        private static bool Access(string path, bool create) {
            IntPtr token=IntPtr.Zero, restricted=IntPtr.Zero;
            var disabled=new SidAndAttributes[2];
            try {
                if (!OpenProcessToken(GetCurrentProcess(),0xF01FF,out token)) throw new Win32Exception();
                for (int i=0;i<2;i++) {
                    var sid=new SecurityIdentifier(i==0 ? "S-1-5-32-544" : "S-1-5-32-547");
                    var bytes=new byte[sid.BinaryLength]; sid.GetBinaryForm(bytes,0);
                    disabled[i].Sid=Marshal.AllocHGlobal(bytes.Length); Marshal.Copy(bytes,0,disabled[i].Sid,bytes.Length);
                }
                if (!CreateRestrictedToken(token,1,2,disabled,0,IntPtr.Zero,0,IntPtr.Zero,out restricted)) throw new Win32Exception();
                using (WindowsIdentity.Impersonate(restricted)) {
                    try {
                        if (create) using (var output=new FileStream(path,FileMode.CreateNew,FileAccess.Write)) { output.WriteByte(42); }
                        return create || File.ReadAllText(path)=="synthetic";
                    }
                    catch (UnauthorizedAccessException) { return false; }
                }
            } finally {
                if (restricted!=IntPtr.Zero) CloseHandle(restricted);
                if (token!=IntPtr.Zero) CloseHandle(token);
                foreach (var item in disabled) if (item.Sid!=IntPtr.Zero) Marshal.FreeHGlobal(item.Sid);
            }
        }
    }
}
'@
        }
    }
    It 'denies administrator-only bytes and admits only the explicitly granted user read' {
        # This exact file is created here; no preexisting path ACL is changed.
        $path=Join-Path $TestDrive ([guid]::NewGuid().ToString('N')+'.txt')
        [IO.File]::WriteAllText($path,'synthetic')
        $section=[Security.AccessControl.AccessControlSections]::Access
        $originalSddl=[IO.File]::GetAccessControl($path).GetSecurityDescriptorSddlForm($section)
        $original=[Security.AccessControl.FileSecurity]::new()
        $original.SetSecurityDescriptorSddlForm($originalSddl,$section)
        $user=[Security.Principal.WindowsIdentity]::GetCurrent().User
        try {
            $closed=[Security.AccessControl.FileSecurity]::new()
            $closed.SetSecurityDescriptorSddlForm((New-PilotDescriptor $false).GetSecurityDescriptorSddlForm($section),$section)
            [IO.File]::SetAccessControl($path,$closed)
            [Pcmrp.InitializationTest.RestrictedRead]::CanRead($path) | Should Be $false
            $temporary=[Security.AccessControl.FileSecurity]::new()
            $temporary.SetSecurityDescriptorSddlForm((New-PilotDescriptor $false @{$user.Value='Read'}).GetSecurityDescriptorSddlForm($section),$section)
            [IO.File]::SetAccessControl($path,$temporary)
            [Pcmrp.InitializationTest.RestrictedRead]::CanRead($path) | Should Be $true
            $closed.SetSecurityDescriptorSddlForm((New-PilotDescriptor $false).GetSecurityDescriptorSddlForm($section),$section)
            [IO.File]::SetAccessControl($path,$closed)
            [Pcmrp.InitializationTest.RestrictedRead]::CanRead($path) | Should Be $false
        } finally { [IO.File]::SetAccessControl($path,$original) }
    }
    It 'permits reduced-token temporary writes while keeping operation receipts private' {
        $directory=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $null=New-Item -ItemType Directory -Path $directory
        $section=[Security.AccessControl.AccessControlSections]::Access
        $original=[IO.Directory]::GetAccessControl($directory)
        $originalSddl=$original.GetSecurityDescriptorSddlForm($section)
        $user=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
        $plan=Get-PilotInitializationPlan $user
        try {
            foreach ($relative in @('admin/operations','admin/temp')) {
                $access=Get-PilotPathAccess $relative $plan
                $descriptor=[Security.AccessControl.DirectorySecurity]::new()
                $descriptor.SetSecurityDescriptorSddlForm((New-PilotDescriptor $true $access.grants $access.inherit).GetSecurityDescriptorSddlForm($section),$section)
                [IO.Directory]::SetAccessControl($directory,$descriptor)
                $output=Join-Path $directory 'owned-output'
                [Pcmrp.InitializationTest.RestrictedRead]::CanCreate($output) | Should Be ($relative -eq 'admin/temp')
            }
        } finally {
            $original.SetSecurityDescriptorSddlForm($originalSddl,$section)
            [IO.Directory]::SetAccessControl($directory,$original)
        }
    }
}
