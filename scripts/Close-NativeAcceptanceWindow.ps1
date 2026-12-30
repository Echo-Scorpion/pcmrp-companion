<#
.SYNOPSIS
Closes the verified main window of an already-running, isolated Tauri acceptance build.
.DESCRIPTION
The caller must supply the owned process ID, exact executable path and test-window title.
Process.MainWindowHandle is only a heuristic: Tao's internal event target can also be
visible and unowned. Closing that target breaks event delivery without closing the app.
This helper enumerates the specified process's windows and requires one exact Tauri
window match. It posts ordinary WM_CLOSE, records the result and never kills a process.
#>
[CmdletBinding()]
param(
    [Parameter(Mandatory = $true)][ValidateRange(1, 2147483647)][int]$HostProcessId,
    [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string]$ExpectedExecutable,
    [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string]$ExpectedWindowTitle,
    [Parameter(Mandatory = $true)][ValidateNotNullOrEmpty()][string]$EvidencePath,
    [ValidateRange(1, 60)][int]$TimeoutSeconds = 10
)

$ErrorActionPreference = 'Stop'

function Select-AcceptanceMainWindow {
    param([object[]]$Windows, [string]$Title)
    $targets = @($Windows | Where-Object {
        $_.ClassName -ceq 'Tauri Window' -and $_.Title -ceq $Title -and $_.Owner -eq 0
    })
    if ($targets.Count -ne 1) {
        throw 'Expected exactly one matching Tauri main window; no close message was sent.'
    }
    return $targets[0]
}

$expectedPath = (Resolve-Path -LiteralPath $ExpectedExecutable).ProviderPath
$evidenceFile = [IO.Path]::GetFullPath($EvidencePath)
if (Test-Path -LiteralPath $evidenceFile) {
    throw 'The evidence file already exists; retain it and choose a new path.'
}
if (-not (Test-Path -LiteralPath ([IO.Path]::GetDirectoryName($evidenceFile)) -PathType Container)) {
    throw 'The evidence directory does not exist.'
}
$actual = Get-CimInstance Win32_Process -Filter ('ProcessId=' + $HostProcessId)
if (-not $actual -or -not [string]::Equals($actual.ExecutablePath, $expectedPath, [StringComparison]::OrdinalIgnoreCase)) {
    throw 'The process does not match the owned acceptance executable.'
}
$process = Get-Process -Id $HostProcessId

if (-not ('NativeAcceptanceWindow' -as [type])) {
    Add-Type @'
using System;
using System.Text;
using System.Collections.Generic;
using System.Runtime.InteropServices;

public sealed class NativeAcceptanceWindowInfo {
    public long Handle;
    public uint ProcessId;
    public string Title;
    public string ClassName;
    public long Owner;
    public bool Visible;
}

public static class NativeAcceptanceWindow {
    private delegate bool EnumProc(IntPtr hwnd, IntPtr parameter);
    [DllImport("user32.dll")]
    private static extern bool EnumWindows(EnumProc callback, IntPtr parameter);
    [DllImport("user32.dll")]
    public static extern uint GetWindowThreadProcessId(IntPtr hwnd, out uint processId);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetWindowText(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)]
    private static extern int GetClassName(IntPtr hwnd, StringBuilder text, int count);
    [DllImport("user32.dll")]
    private static extern IntPtr GetWindow(IntPtr hwnd, uint command);
    [DllImport("user32.dll")]
    private static extern bool IsWindowVisible(IntPtr hwnd);
    [DllImport("user32.dll", SetLastError = true)]
    public static extern bool PostMessage(IntPtr hwnd, uint message, UIntPtr wParam, IntPtr lParam);

    public static NativeAcceptanceWindowInfo[] List(uint expectedProcessId) {
        var result = new List<NativeAcceptanceWindowInfo>();
        EnumWindows((hwnd, parameter) => {
            uint processId;
            GetWindowThreadProcessId(hwnd, out processId);
            if (processId != expectedProcessId) return true;
            var title = new StringBuilder(512);
            var className = new StringBuilder(256);
            GetWindowText(hwnd, title, title.Capacity);
            GetClassName(hwnd, className, className.Capacity);
            result.Add(new NativeAcceptanceWindowInfo {
                Handle = hwnd.ToInt64(), ProcessId = processId, Title = title.ToString(),
                ClassName = className.ToString(), Owner = GetWindow(hwnd, 4).ToInt64(),
                Visible = IsWindowVisible(hwnd)
            });
            return true;
        }, IntPtr.Zero);
        return result.ToArray();
    }
}
'@
}

$windows = @([NativeAcceptanceWindow]::List([uint32]$HostProcessId))
$target = Select-AcceptanceMainWindow -Windows $windows -Title $ExpectedWindowTitle
$targetHandle = [IntPtr]$target.Handle
[uint32]$windowProcessId = 0
[void][NativeAcceptanceWindow]::GetWindowThreadProcessId($targetHandle, [ref]$windowProcessId)
if ($process.HasExited -or $windowProcessId -ne $HostProcessId) {
    throw 'The verified window or process changed before close; no message was sent.'
}

$evidence = [ordered]@{
    processId = $HostProcessId
    executable = $expectedPath
    processStartedAtUtc = $process.StartTime.ToUniversalTime().ToString('o')
    processHeuristicHandle = $process.MainWindowHandle.ToInt64()
    verifiedMainWindowHandle = $targetHandle.ToInt64()
    windows = $windows
    closeMessage = 'WM_CLOSE'
    forced = $false
}
$timer = [Diagnostics.Stopwatch]::StartNew()
$sent = [NativeAcceptanceWindow]::PostMessage($targetHandle, 0x10, [UIntPtr]::Zero, [IntPtr]::Zero)
$evidence.win32Error = [Runtime.InteropServices.Marshal]::GetLastWin32Error()
$evidence.closeRequested = $sent
$evidence.hostExited = $sent -and $process.WaitForExit($TimeoutSeconds * 1000)
$evidence.closeWaitMs = $timer.Elapsed.TotalMilliseconds
$json = $evidence | ConvertTo-Json -Depth 5
[IO.File]::WriteAllText($evidenceFile, $json, [Text.UTF8Encoding]::new($false))
if (-not $evidence.hostExited) {
    throw 'The verified main-window close did not finish; inspect the retained evidence and owned processes.'
}
$json
