using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Runtime.InteropServices;
using System.Text;
using System.Text.RegularExpressions;

// NSIS uses standard Win32 buttons and edits. Some Windows Server images expose
// their names through UI Automation but omit their Toggle and Invoke providers.
public static class WorkstationSetupControls
{
    [StructLayout(LayoutKind.Sequential)]
    private struct Credential
    {
        public uint Flags, Type;
        public IntPtr TargetName, Comment;
        public System.Runtime.InteropServices.ComTypes.FILETIME LastWritten;
        public uint BlobSize;
        public IntPtr Blob;
        public uint Persist, AttributeCount;
        public IntPtr Attributes, TargetAlias, UserName;
    }
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, ExactSpelling = true, SetLastError = true)]
    private static extern bool CredReadW(string target, uint type, uint flags, out IntPtr entry);
    [DllImport("advapi32.dll")] private static extern void CredFree(IntPtr entry);

    public static long FixtureSignInTimestamp()
    {
        string user = Environment.UserName;
        if (!Regex.IsMatch(user, @"^CompSetup[0-9a-f]{8}$"))
            throw new InvalidOperationException("This check requires the disposable workstation profile.");

        // Query only the synthetic domain-password target. The returned blob is never read.
        const uint domainPassword = 2;
        IntPtr entry;
        if (!CredReadW("192.168.255.254", domainPassword, 0, out entry))
        {
            int error = Marshal.GetLastWin32Error();
            if (error == 1168) return 0; // ERROR_NOT_FOUND
            throw new Win32Exception(error);
        }
        try
        {
            var metadata = (Credential)Marshal.PtrToStructure(entry, typeof(Credential));
            if (metadata.Type != domainPassword ||
                !String.Equals(Marshal.PtrToStringUni(metadata.UserName), @"TESTSERVER\" + user, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Windows saved the wrong fixture account or credential type.");
            return ((long)metadata.LastWritten.dwHighDateTime << 32) | (uint)metadata.LastWritten.dwLowDateTime;
        }
        finally { CredFree(entry); }
    }

    private delegate bool Enumerate(IntPtr window, IntPtr context);
    [DllImport("user32.dll")] private static extern bool EnumChildWindows(IntPtr parent, Enumerate visit, IntPtr context);
    [DllImport("user32.dll")] private static extern bool EnumWindows(Enumerate visit, IntPtr context);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern int GetClassName(IntPtr window, StringBuilder name, int length);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, StringBuilder text, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll", CharSet = CharSet.Unicode)] private static extern IntPtr SendMessageTimeout(IntPtr window, uint message, IntPtr wParam, IntPtr lParam, uint flags, uint timeout, out IntPtr result);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wParam, IntPtr lParam);
    [DllImport("user32.dll")] private static extern uint GetWindowThreadProcessId(IntPtr window, out int process);
    [DllImport("user32.dll")] public static extern bool IsWindowEnabled(IntPtr window);
    [DllImport("user32.dll")] public static extern bool IsWindowVisible(IntPtr window);

    public static IntPtr[] Children(IntPtr parent)
    {
        var found = new List<IntPtr>();
        Enumerate visit = (w, context) => { found.Add(w); return true; };
        if (parent == IntPtr.Zero) EnumWindows(visit, IntPtr.Zero);
        else EnumChildWindows(parent, visit, IntPtr.Zero);
        return found.ToArray();
    }

    public static int ProcessId(IntPtr window)
    {
        int id;
        GetWindowThreadProcessId(window, out id);
        return id;
    }

    public static string Class(IntPtr window)
    {
        var name = new StringBuilder(128);
        GetClassName(window, name, name.Capacity);
        return name.ToString();
    }

    public static string Text(IntPtr window)
    {
        var text = new StringBuilder(8192);
        IntPtr result;
        SendMessageTimeout(window, 0x000D, (IntPtr)text.Capacity, text, 2, 500, out result); // WM_GETTEXT
        return text.ToString();
    }

    public static int CheckState(IntPtr window)
    {
        IntPtr state;
        if (SendMessageTimeout(window, 0x00F0, IntPtr.Zero, IntPtr.Zero, 2, 1500, out state) == IntPtr.Zero)
            throw new InvalidOperationException("The installer checkbox did not respond.");
        return state.ToInt32(); // BM_GETCHECK
    }

    public static void Click(IntPtr window)
    {
        if (window == IntPtr.Zero || !IsWindowEnabled(window) || !PostMessage(window, 0x00F5, IntPtr.Zero, IntPtr.Zero))
            throw new InvalidOperationException("The requested installer button could not be clicked.");
    }
}
