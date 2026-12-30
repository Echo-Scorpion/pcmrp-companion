# Embedded in the signed setup worker, which NSIS runs hidden with redirected output.
function Save-SetupWindowsSignIn([string]$Server, [string]$Account) {
    if (-not ('CompanionSetup.WindowsSignIn' -as [type])) {
        # NSIS extracts its own System.dll beside this script. Pin the framework assembly.
        Add-Type -ReferencedAssemblies ([ComponentModel.Win32Exception].Assembly.Location) -TypeDefinition @'
using System;
using System.ComponentModel;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;

namespace CompanionSetup {
    public static class WindowsSignIn {
        [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)]
        private struct StartupInfo {
            public int size;
            public string reserved, desktop, title;
            public int x, y, width, height, charWidth, charHeight, fillAttribute, flags;
            public short showWindow, reservedBytes;
            public IntPtr reservedData, input, output, error;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct ProcessInfo {
            public IntPtr process, thread;
            public uint processId, threadId;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct Credential {
            public uint flags, type;
            public IntPtr target, comment;
            public System.Runtime.InteropServices.ComTypes.FILETIME written;
            public uint unusedSize;
            public IntPtr unusedData;
            public uint persist, unusedCount;
            public IntPtr unusedAttributes, unusedAlias, user;
        }
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool CredReadW(string target, uint type, uint flags, out IntPtr credential);
        [DllImport("advapi32.dll")]
        private static extern void CredFree(IntPtr memory);
        // Look up only the signed endpoint's domain-password entry. Windows restricts the actual
        // password to its authentication packages. We inspect the username and write time only.
        public static long LastSaved(string server, string account) {
            IntPtr data;
            const uint CRED_TYPE_DOMAIN_PASSWORD = 2;
            if (!CredReadW(server, CRED_TYPE_DOMAIN_PASSWORD, 0, out data)) {
                int code = Marshal.GetLastWin32Error();
                if (code == 1168) return 0; // ERROR_NOT_FOUND
                throw new Win32Exception(code);
            }
            try {
                var meta = (Credential)Marshal.PtrToStructure(data, typeof(Credential));
                if (!String.Equals(Marshal.PtrToStringUni(meta.user), account, StringComparison.OrdinalIgnoreCase))
                    return 0;
                return ((long)meta.written.dwHighDateTime << 32) | (uint)meta.written.dwLowDateTime;
            } finally { CredFree(data); }
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern bool CreateProcessW(string application, StringBuilder command,
            IntPtr processSecurity, IntPtr threadSecurity, bool inheritHandles, uint flags,
            IntPtr environment, string directory, ref StartupInfo startup, out ProcessInfo process);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool GetExitCodeProcess(IntPtr process, out uint exitCode);
        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr handle);

        public static uint Prompt(string server, string account) {
            string host = Path.Combine(Environment.SystemDirectory, "conhost.exe");
            string program = Path.Combine(Environment.SystemDirectory, "cmdkey.exe");
            // CreateProcess receives a fixed executable and literal arguments. The already validated
            // account cannot contain quotation marks; neither a shell nor Setup handles the password.
            string client = "\"" + program + "\" /add:" + server + " \"/user:" + account + "\" /pass";
            // The explicit Windows host avoids Terminal delegation to a different desktop.
            uint result = RunConsole(host, "\"" + host + "\" " + client);
            // On systems configured to use the legacy console, conhost rejects a client command
            // with E_INVALIDARG before starting cmdkey. Let Windows allocate that legacy console.
            const uint E_INVALIDARG = 0x80070057;
            return result == E_INVALIDARG ? RunConsole(program, client) : result;
        }

        private static uint RunConsole(string image, string command) {
            var info = new StartupInfo {
                size = Marshal.SizeOf(typeof(StartupInfo)), title = "PCMRP Companion - Windows sign-in",
                flags = 1, showWindow = 1 // STARTF_USESHOWWINDOW, SW_SHOWNORMAL
            };
            ProcessInfo child;
            const uint CREATE_NEW_CONSOLE = 0x10;
            if (!CreateProcessW(image, new StringBuilder(command), IntPtr.Zero, IntPtr.Zero, false, CREATE_NEW_CONSOLE,
                    IntPtr.Zero, Environment.SystemDirectory, ref info, out child))
                throw new Win32Exception(Marshal.GetLastWin32Error());
            try {
                uint exitCode;
                if (WaitForSingleObject(child.process, uint.MaxValue) != 0 ||
                    !GetExitCodeProcess(child.process, out exitCode))
                    throw new Win32Exception(Marshal.GetLastWin32Error());
                return exitCode;
            } finally {
                CloseHandle(child.thread);
                CloseHandle(child.process);
            }
        }
    }
}
'@
    }
    $prior = [CompanionSetup.WindowsSignIn]::LastSaved($Server, $Account)
    $exitCode = [CompanionSetup.WindowsSignIn]::Prompt($Server, $Account)
    if ($exitCode -in @([uint32]1223,[uint32]3221225786)) {
        throw 'Windows sign-in was cancelled. Run Setup again when you are ready to sign in.'
    }
    if ($exitCode -ne 0) { throw 'Windows did not save the sign-in. Run Setup again to connect.' }
    if ([CompanionSetup.WindowsSignIn]::LastSaved($Server, $Account) -le $prior) {
        throw 'Windows did not save the sign-in for the selected account. Run Setup again to connect.'
    }
}
