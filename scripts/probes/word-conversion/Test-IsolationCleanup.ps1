[CmdletBinding()]
param([Parameter(Mandatory = $true)][string]$ManifestPath)

$ErrorActionPreference = 'Stop'
Set-StrictMode -Version Latest
. (Join-Path $PSScriptRoot 'Start-WordProofIsolation.ps1') -ManifestPath $ManifestPath -ValidateOnly

Add-Type -TypeDefinition @'
using System;
using System.Reflection;
using System.Runtime.InteropServices;
using System.Runtime.Serialization;

public static class IsolationCleanupCheck {
    [DllImport("user32.dll", CharSet=CharSet.Unicode, SetLastError=true)]
    static extern IntPtr OpenWindowStationW(string name, bool inherit, uint access);
    [DllImport("user32.dll", SetLastError=true)]
    [return: MarshalAs(UnmanagedType.Bool)] static extern bool CloseWindowStation(IntPtr handle);
    public static void Run(Type type) {
        bool laterAttempted = false;
        bool failureReported = false;
        try {
            type.GetMethod("AttemptAll").Invoke(null, new object[] { new Action[] {
                () => { throw new InvalidOperationException("Injected first restoration failure"); },
                () => { laterAttempted = true; } } });
        } catch (TargetInvocationException error) {
            if (!(error.InnerException is AggregateException)) throw;
            failureReported = true;
        }
        if (!laterAttempted || !failureReported) throw new Exception("Restoration stopped at its first error");

        // An independently opened handle, not the process's borrowed station
        // handle. No station/desktop is created or reconfigured in this test.
        IntPtr ownedStation = OpenWindowStationW("WinSta0", false, 2);
        if (ownedStation == IntPtr.Zero) throw new Exception("Cannot open observation handle for cleanup test");
        BindingFlags flags = BindingFlags.NonPublic | BindingFlags.Instance;
        FieldInfo desktop = type.GetField("desktop", flags);
        FieldInfo station = type.GetField("station", flags);
        IDisposable scope = (IDisposable)FormatterServices.GetUninitializedObject(type);
        desktop.SetValue(scope, new IntPtr(-1)); // Invalid handle: CloseDesktop must fail.
        station.SetValue(scope, ownedStation);
        try {
            failureReported = false;
            try { scope.Dispose(); } catch (AggregateException) { failureReported = true; }
            if (!failureReported || (IntPtr)station.GetValue(scope) != IntPtr.Zero ||
                (IntPtr)desktop.GetValue(scope) != new IntPtr(-1))
                throw new Exception("Dispose skipped later cleanup or lost failed-handle evidence");
        } finally {
            if ((IntPtr)station.GetValue(scope) != IntPtr.Zero) CloseWindowStation(ownedStation);
        }
    }
}
public sealed class FailingIsolationCleanup : IDisposable {
    public void Dispose() { throw new InvalidOperationException("Injected cleanup failure"); }
}
'@

[IsolationCleanupCheck]::Run([WordProofIsolation])
$checkDirectory = Join-Path ([IO.Path]::GetTempPath()) ('PCMRP-Isolation-Cleanup-' + [Guid]::NewGuid().ToString('N'))
New-Item -Path $checkDirectory -ItemType Directory | Out-Null
$ended = Join-Path $checkDirectory 'ended.json'
try {
    $reported = $false
    try {
        Complete-WordProofIsolation -Scope ([FailingIsolationCleanup]::new()) -Nonce 'synthetic-cleanup' -EndedFile $ended
    } catch {
        $reported = $true
    }
    if (-not $reported -or -not (Test-Path -LiteralPath $ended)) {
        throw 'Cleanup failure did not preserve both failure and end evidence.'
    }
    $record = Get-Content -LiteralPath $ended -Raw | ConvertFrom-Json
    if ($record.nonce -ne 'synthetic-cleanup' -or $record.helperHandlesClosed -ne $false -or
        $record.cleanupStatus -ne 'cleanup-unverified') {
        throw 'Cleanup receipt claims success after injected failure.'
    }
    [pscustomobject]@{
        restoreAttemptsContinue = $true
        closeAttemptsContinue = $true
        failedHandleRetained = $true
        failureReceiptWritten = $true
        objectsCreated = $false
    } | ConvertTo-Json
} finally {
    if (Test-Path -LiteralPath $ended) { Remove-Item -LiteralPath $ended }
    Remove-Item -LiteralPath $checkDirectory
}
