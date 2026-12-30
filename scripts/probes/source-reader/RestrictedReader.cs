using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using Pcmrp.BridgeHost;

namespace Pcmrp.SourceReader
{
    internal static class RestrictedReader
    {
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool CreateRestrictedToken(IntPtr existing, uint flags, uint disableCount, IntPtr disable,
            uint deleteCount, IntPtr delete, uint restrictCount, IntPtr restrict, out IntPtr created);

        internal static IntPtr Create(WindowsIdentity identity)
        {
            IntPtr token;
            // LUA filtering also removes privileged group grants. Maximum
            // privilege removal retains only ordinary traverse notification.
            if (!CreateRestrictedToken(identity.Token, 1 | 4, 0, IntPtr.Zero, 0, IntPtr.Zero, 0, IntPtr.Zero, out token))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            try
            {
                using (var reduced = new WindowsIdentity(token))
                    if (reduced.User.Value != identity.User.Value ||
                        new WindowsPrincipal(reduced).IsInRole(WindowsBuiltInRole.Administrator))
                        throw new InvalidOperationException("Reduced token admission failed.");
                return token;
            }
            catch { Native.CloseHandle(token); throw; }
        }

        internal static int Run(WindowsIdentity identity, string root)
        {
            IntPtr token = Create(identity);
            try
            {
                // Same pinned binary and configuration; no user-selected action,
                // inherited handles, credentials or password-based process API.
                using (var desktop = new ReaderDesktop(identity.User.Value))
                using (var worker = new OwnedWorker(Path.Combine(root, "Reader.exe"), "--restricted-worker",
                    root, Path.Combine(root, "captures"), primaryToken: token, desktop: desktop.Name))
                {
                    if (!worker.Wait(170000) || !worker.Completed)
                    {
                        if (!worker.StopAndVerify(0)) throw new InvalidOperationException("Reader cleanup unverified.");
                        return 124;
                    }
                    return checked((int)worker.ExitCode);
                }
            }
            finally { Native.CloseHandle(token); }
        }
    }
}
