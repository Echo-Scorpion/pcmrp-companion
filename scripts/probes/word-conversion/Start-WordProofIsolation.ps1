[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][string]$ManifestPath,
    [switch]$ValidateOnly
)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest

$manifestFile = Get-Item -LiteralPath $ManifestPath
if ($manifestFile.Length -gt 8192) { throw 'Proof manifest is too large.' }
$manifest = Get-Content -LiteralPath $manifestFile.FullName -Raw | ConvertFrom-Json
if ($manifest.version -ne 1 -or $manifest.nonce -notmatch '^[a-f0-9]{32}$' -or
    $manifest.userSid -notmatch '^S-1-5-21-\d+-\d+-\d+-\d+$' -or
    $manifest.logonSid -notmatch '^S-1-5-5-\d+-\d+$') {
    throw 'Invalid proof manifest.'
}
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
if ($identity.User.Value -ne $manifest.userSid -or $env:COMPUTERNAME -ne $manifest.computerName) {
    throw 'Run this only on the intended laptop, as the same Windows user.'
}
$administrator = [Security.Principal.WindowsPrincipal]::new($identity).IsInRole(
    [Security.Principal.WindowsBuiltInRole]::Administrator)
if (-not $ValidateOnly -and -not $administrator) {
    throw 'Administrator PowerShell is required only to create the temporary isolation objects.'
}
Add-Type -TypeDefinition @'
using System;
using System.ComponentModel;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public sealed class WordProofIsolation : IDisposable {
    [StructLayout(LayoutKind.Sequential)] struct SA {
        public int Length;
        public IntPtr Descriptor;
        [MarshalAs(UnmanagedType.Bool)] public bool Inherit;
    }
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateWindowStationW(string name, uint flags, uint access, ref SA security);
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr CreateDesktopW(string name, IntPtr device, IntPtr mode, uint flags, uint access, ref SA security);
    [DllImport("user32.dll", SetLastError=true)] static extern IntPtr GetProcessWindowStation();
    [DllImport("user32.dll", SetLastError=true)] static extern IntPtr GetThreadDesktop(uint thread);
    [DllImport("kernel32.dll")] static extern uint GetCurrentThreadId();
    [DllImport("user32.dll", SetLastError=true)] [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool SetProcessWindowStation(IntPtr station);
    [DllImport("user32.dll", SetLastError=true)] [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool SetThreadDesktop(IntPtr desktop);
    [DllImport("user32.dll", SetLastError=true)] [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool CloseWindowStation(IntPtr station);
    [DllImport("user32.dll", SetLastError=true)] [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool CloseDesktop(IntPtr desktop);
    [DllImport("user32.dll", SetLastError=true)] [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetUserObjectInformationW(IntPtr handle, int index, out int value, int length, out int needed);
    [DllImport("advapi32.dll", CharSet=CharSet.Unicode, SetLastError=true)] [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool ConvertStringSecurityDescriptorToSecurityDescriptorW(string sddl, uint revision, out IntPtr sd, out uint size);
    [DllImport("kernel32.dll")] static extern IntPtr LocalFree(IntPtr memory);
    [DllImport("advapi32.dll", SetLastError=true)] [return: MarshalAs(UnmanagedType.Bool)]
    static extern bool GetTokenInformation(IntPtr token, int kind, IntPtr data, int length, out int needed);

    public static string CurrentLogonSid(IntPtr token) {
        int needed;
        GetTokenInformation(token, 28, IntPtr.Zero, 0, out needed); // TokenLogonSid
        if (needed < 8 || needed > 8192) throw new InvalidOperationException("Invalid logon-token size");
        IntPtr data = Marshal.AllocHGlobal(needed);
        try {
            Check(GetTokenInformation(token, 28, data, needed, out needed), "Read current logon SID");
            if (Marshal.ReadInt32(data) != 1) throw new InvalidOperationException("Expected one logon SID");
            IntPtr sid = Marshal.ReadIntPtr(data, IntPtr.Size == 8 ? 8 : 4);
            return new System.Security.Principal.SecurityIdentifier(sid).Value;
        } finally { Marshal.FreeHGlobal(data); }
    }

    IntPtr station;
    IntPtr desktop;
    public string StationName { get; private set; }
    public string DesktopName { get { return "Converter"; } }
    static void Check(bool ok, string action) {
        if (!ok) throw new Win32Exception(Marshal.GetLastWin32Error(), action);
    }
    public static void AttemptAll(params Action[] actions) {
        List<Exception> errors = new List<Exception>();
        foreach (Action action in actions) {
            try { action(); } catch (Exception error) { errors.Add(error); }
        }
        if (errors.Count != 0) throw new AggregateException("Isolation cleanup was not fully verified", errors);
    }
    static void RestoreStation(IntPtr original) {
        IntPtr current = GetProcessWindowStation();
        Check(current != IntPtr.Zero, "Read current helper station before restoration");
        if (current != original)
            Check(SetProcessWindowStation(original), "Restore original helper station");
        if (GetProcessWindowStation() != original)
            throw new InvalidOperationException("Original helper station was not restored");
    }
    static void RestoreDesktop(IntPtr original) {
        IntPtr current = GetThreadDesktop(GetCurrentThreadId());
        Check(current != IntPtr.Zero, "Read current helper desktop before restoration");
        // PowerShell can return ERROR_BUSY even when selecting the same desktop.
        // No reassignment is necessary if this thread already has its original.
        if (current != original)
            Check(SetThreadDesktop(original), "Restore original helper desktop");
        if (GetThreadDesktop(GetCurrentThreadId()) != original)
            throw new InvalidOperationException("Original helper desktop was not restored");
    }
    public WordProofIsolation(string nonce, string normalLogonSid, string elevatedLogonSid) {
        StationName = "PCMRP-Word-Proof-" + nonce;
        IntPtr originalStation = GetProcessWindowStation();
        IntPtr originalDesktop = GetThreadDesktop(GetCurrentThreadId());
        if (originalStation == IntPtr.Zero || originalDesktop == IntPtr.Zero)
            throw new Win32Exception(Marshal.GetLastWin32Error(), "Read original Windows isolation objects");
        IntPtr descriptor = IntPtr.Zero;
        List<Exception> errors = new List<Exception>();
        try {
            uint length;
            Check(ConvertStringSecurityDescriptorToSecurityDescriptorW(
                "D:P(A;;GA;;;SY)(A;;GA;;;" + normalLogonSid + ")(A;;GA;;;" + elevatedLogonSid + ")",
                1, out descriptor, out length), "Create scoped security descriptor");
            SA security = new SA { Length=Marshal.SizeOf(typeof(SA)), Descriptor=descriptor, Inherit=false };
            // Create-only: never open, alter or take ownership of an existing station.
            station = CreateWindowStationW(StationName, 1, 0x33f, ref security);
            Check(station != IntPtr.Zero, "Create fresh proof window station");
            Check(SetProcessWindowStation(station), "Select proof station in this helper process");
            desktop = CreateDesktopW(DesktopName, IntPtr.Zero, IntPtr.Zero, 0, 0xc7, ref security);
            Check(desktop != IntPtr.Zero, "Create proof desktop");
            int input, needed;
            Check(GetUserObjectInformationW(desktop, 6, out input, sizeof(int), out needed), "Read proof desktop input state");
            if (input != 0) throw new InvalidOperationException("Proof desktop unexpectedly receives user input");
        } catch (Exception error) {
            errors.Add(error);
        } finally {
            try {
                AttemptAll(
                    () => RestoreStation(originalStation),
                    () => RestoreDesktop(originalDesktop));
            } catch (Exception error) { errors.Add(error); }
            if (descriptor != IntPtr.Zero) LocalFree(descriptor);
        }
        if (errors.Count != 0) {
            try { Dispose(); } catch (Exception error) { errors.Add(error); }
            throw new AggregateException("Isolation setup failed; all eligible cleanup was attempted", errors);
        }
    }
    public void Dispose() {
        AttemptAll(
            () => {
                if (desktop != IntPtr.Zero) {
                    Check(CloseDesktop(desktop), "Close owned proof desktop handle");
                    desktop = IntPtr.Zero;
                }
            },
            () => {
                if (station != IntPtr.Zero) {
                    Check(CloseWindowStation(station), "Close owned proof station handle");
                    station = IntPtr.Zero;
                }
            });
    }
}
'@

$currentLogonSid = [WordProofIsolation]::CurrentLogonSid($identity.Token)
if ($currentLogonSid -notmatch '^S-1-5-5-\d+-\d+$') { throw 'The current logon identity is unavailable.' }

function Complete-WordProofIsolation {
    param([object]$Scope, [string]$Nonce, [string]$EndedFile)
    $closed = $false
    $cleanupFailure = $null
    try {
        if ($null -ne $Scope) {
            $Scope.Dispose()
            $closed = $true
        }
    } catch {
        $cleanupFailure = $_
    } finally {
        [pscustomobject]@{
            nonce=$Nonce; helperHandlesClosed=$closed
            cleanupStatus=$(if ($closed) { 'helper-handles-closed' } else { 'cleanup-unverified' })
            endedUtc=[DateTime]::UtcNow.ToString('o')
        } | ConvertTo-Json | Set-Content -LiteralPath $EndedFile -Encoding UTF8
    }
    if ($null -ne $cleanupFailure) { throw $cleanupFailure }
}

function Write-WordProofFailure {
    param([Exception]$Exception, [string]$Nonce, [string]$FailureFile)
    $pending = [Collections.Generic.Queue[Exception]]::new()
    $errors = [Collections.Generic.List[object]]::new()
    $pending.Enqueue($Exception)
    while ($pending.Count -gt 0 -and $errors.Count -lt 32) {
        $item = $pending.Dequeue()
        $message = $item.Message
        if ($message.Length -gt 512) { $message = $message.Substring(0, 512) }
        $nativeCode = $null
        if ($item -is [ComponentModel.Win32Exception]) { $nativeCode = $item.NativeErrorCode }
        $errors.Add([pscustomobject]@{
            type=$item.GetType().FullName; message=$message
            nativeErrorCode=$nativeCode; hresult=$item.HResult
        })
        if ($item -is [AggregateException]) {
            foreach ($inner in $item.InnerExceptions) {
                if ($pending.Count + $errors.Count -lt 32) { $pending.Enqueue($inner) }
            }
        } elseif ($null -ne $item.InnerException) {
            $pending.Enqueue($item.InnerException)
        }
    }
    [pscustomobject]@{
        nonce=$Nonce; status='setup-failed'; observedAtUtc=[DateTime]::UtcNow.ToString('o')
        errors=$errors.ToArray()
    } | ConvertTo-Json -Depth 4 | Set-Content -LiteralPath $FailureFile -Encoding UTF8
    foreach ($item in $errors) {
        if ($null -ne $item.nativeErrorCode) {
            Write-Warning ('Word test setup: {0}; Windows error {1}.' -f $item.message, $item.nativeErrorCode)
        }
    }
}

function Invoke-WordProofSetup {
    param([string]$Nonce, [string]$NormalLogonSid, [string]$ElevatedLogonSid, [string]$FailureFile)
    try {
        return [WordProofIsolation]::new($Nonce, $NormalLogonSid, $ElevatedLogonSid)
    } catch {
        $setupFailure = $_
        try {
            Write-WordProofFailure -Exception $setupFailure.Exception -Nonce $Nonce -FailureFile $FailureFile
        } catch {
            Write-Warning ('Could not save setup diagnostics: ' + $_.Exception.Message)
        }
        throw $setupFailure
    }
}

if ($ValidateOnly) {
    [pscustomobject]@{ status='validated'; administrator=$administrator; nativeCodeCompiled=$true; objectsCreated=$false } | ConvertTo-Json
    return
}

$proofDirectory = $manifestFile.DirectoryName
$readyFile = Join-Path $proofDirectory 'isolation-ready.json'
$endedFile = Join-Path $proofDirectory 'isolation-ended.json'
$stopFile = Join-Path $proofDirectory 'isolation-stop.json'
$failureFile = Join-Path $proofDirectory 'isolation-failure.json'
if ((Test-Path -LiteralPath $readyFile) -or (Test-Path -LiteralPath $endedFile) -or
    (Test-Path -LiteralPath $stopFile) -or (Test-Path -LiteralPath $failureFile)) {
    throw 'An isolation record already exists. Inspect it before starting a new proof.'
}
$scope = $null
try {
    $scope = Invoke-WordProofSetup -Nonce $manifest.nonce -NormalLogonSid $manifest.logonSid -ElevatedLogonSid $currentLogonSid -FailureFile $failureFile
    $receipt = [ordered]@{
        version=1; nonce=$manifest.nonce; station=$scope.StationName; desktop=$scope.DesktopName
        userSid=$identity.User.Value; serverPid=$PID
        serverCreatedUtc=(Get-Process -Id $PID).StartTime.ToUniversalTime().ToString('o')
        serverCreationFileTimeUtc=(Get-Process -Id $PID).StartTime.ToUniversalTime().ToFileTimeUtc()
        expiresUtc=[DateTime]::UtcNow.AddMinutes(30).ToString('o')
        launchesWord=$false; changesPersistentConfiguration=$false
    }
    $receipt | ConvertTo-Json | Set-Content -LiteralPath ($readyFile + '.writing') -Encoding UTF8
    Move-Item -LiteralPath ($readyFile + '.writing') -Destination $readyFile
    Write-Output 'Temporary Word-test isolation is ready. Leave this window open while Codex runs the normal-account proof.'
    Write-Output 'This helper starts no Word process. It closes its temporary handles when Codex finishes, after 30 minutes, or when you press Ctrl+C.'
    $deadline = [DateTime]::UtcNow.AddMinutes(30)
    while ([DateTime]::UtcNow -lt $deadline) {
        if (Test-Path -LiteralPath $stopFile) {
            if ((Get-Item -LiteralPath $stopFile).Length -gt 4096) { throw 'Stop receipt is too large.' }
            $stop = Get-Content -LiteralPath $stopFile -Raw | ConvertFrom-Json
            if ($stop.nonce -ne $manifest.nonce) { throw 'Stop receipt does not match this proof.' }
            break
        }
        Start-Sleep -Milliseconds 250
    }
} finally {
    Complete-WordProofIsolation -Scope $scope -Nonce $manifest.nonce -EndedFile $endedFile
}
