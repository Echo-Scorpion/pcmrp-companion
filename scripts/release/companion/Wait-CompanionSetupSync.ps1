# Wait for the Windows sync provider to acknowledge the exact signed Setup.exe.
function Wait-CompanionSetupSync {
    [CmdletBinding()]
    param(
        [Parameter(Mandatory)][string]$Path,
        [Parameter(Mandatory)][ValidatePattern('^[A-Fa-f0-9]{64}$')][string]$ExpectedSha256,
        [ValidateRange(0,86400)][int]$TimeoutSeconds = 300
    )
    $ErrorActionPreference = 'Stop'
    if (-not ('CompanionRelease.SetupCloudFile' -as [type])) {
        Add-Type -TypeDefinition @'
using System;
using System.Runtime.InteropServices;
using Microsoft.Win32.SafeHandles;
namespace CompanionRelease {
    public static class SetupCloudFile {
        [DllImport("cldapi.dll")]
        private static extern int CfGetPlaceholderInfo(SafeFileHandle file, int infoClass,
            [Out] byte[] buffer, int capacity, out int returned);

        public static bool IsInSync(SafeFileHandle file) {
            // CF_PLACEHOLDER_BASIC_INFO comprises two enums, two file IDs, and the provider identity.
            var buffer = new byte[8192];
            int returned;
            int hr = CfGetPlaceholderInfo(file, 0, buffer, buffer.Length, out returned);
            if (hr == unchecked((int)0x80070178)) return false; // ERROR_NOT_A_CLOUD_FILE until OneDrive takes over
            Marshal.ThrowExceptionForHR(hr);
            if (returned < 28) throw new InvalidOperationException("Incomplete cloud file information.");
            uint identityLength = BitConverter.ToUInt32(buffer, 24);
            return BitConverter.ToInt32(buffer, 4) == 1 && identityLength > 0 && identityLength <= returned - 28;
        }
    }
}
'@
    }
    $fullPath = [IO.Path]::GetFullPath($Path)
    $timer = [Diagnostics.Stopwatch]::StartNew()
    do {
        $stream = $null
        try {
            # The handle excludes writes and replacements while its hash and sync state are checked.
            # Release it between polls so OneDrive can finish uploading.
            $stream = [IO.File]::Open($fullPath, 'Open', 'Read', 'Read')
            if ([CompanionRelease.SetupCloudFile]::IsInSync($stream.SafeFileHandle)) {
                $sha = [Security.Cryptography.SHA256]::Create()
                try { $hash = [BitConverter]::ToString($sha.ComputeHash($stream)).Replace('-','') }
                finally { $sha.Dispose() }
                if ($hash -ine $ExpectedSha256) { throw 'The synchronized Setup.exe differs from the signed release.' }
                if ([CompanionRelease.SetupCloudFile]::IsInSync($stream.SafeFileHandle)) {
                    return [pscustomobject]@{path=$fullPath; sha256=$hash; bytes=$stream.Length; inSync=$true}
                }
            }
        } catch {
            $cause = $_.Exception.GetBaseException()
            # A sharing or lock violation can occur while the provider changes the file.
            if ($cause -isnot [IO.IOException] -or ($cause.HResult -band 0xFFFF) -notin @(32,33)) { throw }
        } finally { if ($stream) { $stream.Dispose() } }

        $remaining = ($TimeoutSeconds * 1000) - $timer.ElapsedMilliseconds
        if ($remaining -le 0) { break }
        Start-Sleep -Milliseconds ([int][Math]::Min(2000L, $remaining))
    } while ($true)
    throw "Cloud synchronization is pending for '$fullPath'. Let OneDrive sync, then retry stable publication."
}
