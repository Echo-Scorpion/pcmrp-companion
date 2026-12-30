using System;
using System.Diagnostics;
using System.IO;
using System.Management;
using System.Runtime.InteropServices;
using System.Text.RegularExpressions;
using System.Threading;
using Microsoft.Win32.SafeHandles;

// A Windows-subsystem process has no console of its own. The caller supplies only
// the cmdkey child of the signed test Setup, under the fresh hosted runner profile.
internal static class FixtureSignInConsole
{
    [DllImport("kernel32.dll")] private static extern bool AttachConsole(int processId);
    [DllImport("kernel32.dll")] private static extern bool FreeConsole();
    [DllImport("kernel32.dll")] private static extern IntPtr GetConsoleWindow();
    [DllImport("kernel32.dll")] private static extern int GetConsoleProcessList([Out] int[] ids, int count);
    [DllImport("user32.dll")] private static extern bool IsWindowVisible(IntPtr window);
    [DllImport("user32.dll")] private static extern bool PostMessage(IntPtr window, uint message, IntPtr wparam, IntPtr lparam);
    [DllImport("kernel32.dll", CharSet = CharSet.Unicode)]
    private static extern SafeFileHandle CreateFile(string name, uint access, uint share, IntPtr security, uint disposition, uint flags, IntPtr template);
    [DllImport("kernel32.dll")] private static extern bool GetConsoleMode(SafeFileHandle input, out uint mode);
    [DllImport("kernel32.dll", ExactSpelling = true)]
    private static extern bool WriteConsoleInputW(SafeFileHandle input, InputRecord[] records, int count, out int written);

    [StructLayout(LayoutKind.Explicit, Size = 20)]
    private struct InputRecord
    {
        [FieldOffset(0)] public ushort EventType;
        [FieldOffset(4)] public int KeyDown;
        [FieldOffset(8)] public ushort Repeat;
        [FieldOffset(10)] public ushort VirtualKey;
        [FieldOffset(14)] public ushort Character;
    }

    private static bool IsFixturePrompt(int pid)
    {
        string user = Environment.UserName;
        if (!Regex.IsMatch(user, @"^CompSetup[0-9a-f]{8}$")) return false;
        using (var process = new ManagementObject("Win32_Process.Handle='" + pid + "'"))
        {
            var path = Path.Combine(Environment.SystemDirectory, "cmdkey.exe");
            if (!String.Equals(path, process["ExecutablePath"] as string, StringComparison.OrdinalIgnoreCase)) return false;
            var arguments = @"/add:192\.168\.255\.254\s+""?/user:TESTSERVER\\" + Regex.Escape(user) + @"""?\s+/pass";
            return Regex.IsMatch(process["CommandLine"] as string ?? "", @"^""?[^""]+?""?\s+" + arguments + @"\s*$",
                RegexOptions.IgnoreCase | RegexOptions.CultureInvariant);
        }
    }

    private static bool SubmitFixtureInput(SafeFileHandle input)
    {
        // Only this process knows the arbitrary fixture value. Never inspect the input buffer.
        string value = Guid.NewGuid().ToString("N").ToUpperInvariant() + "\r";
        var keys = new InputRecord[value.Length * 2];
        for (int i = 0; i < value.Length; i++)
        {
            char key = value[i];
            keys[2 * i] = new InputRecord { EventType = 1, KeyDown = 1, Repeat = 1, VirtualKey = key, Character = key };
            keys[2 * i + 1] = keys[2 * i];
            keys[2 * i + 1].KeyDown = 0;
        }
        int written;
        return WriteConsoleInputW(input, keys, keys.Length, out written) && written == keys.Length;
    }

    private static int Main(string[] args)
    {
        int pid;
        if (args.Length != 2 || !Int32.TryParse(args[0], out pid) ||
            (args[1] != "Close" && args[1] != "Submit") || !IsFixturePrompt(pid)) return 1;
        if (!AttachConsole(pid)) return 2;
        int[] clients = new int[2];
        if (GetConsoleProcessList(clients, clients.Length) != 2 || Array.IndexOf(clients, pid) < 0 ||
            Array.IndexOf(clients, Process.GetCurrentProcess().Id) < 0) return 3;
        using (var input = CreateFile("CONIN$", 0xC0000000, 3, IntPtr.Zero, 3, 0, IntPtr.Zero))
        {
            if (input.IsInvalid) return 4;
            var timer = Stopwatch.StartNew();
            do
            {
                uint mode;
                IntPtr window = GetConsoleWindow();
                if (IsWindowVisible(window) && GetConsoleMode(input, out mode) && (mode & 4) == 0)
                {
                    if (args[1] == "Close")
                        return FreeConsole() && PostMessage(window, 0x0010, IntPtr.Zero, IntPtr.Zero) ? 0 : 7;
                    return SubmitFixtureInput(input) ? 0 : 5;
                }
                Thread.Sleep(100);
            } while (timer.Elapsed < TimeSpan.FromSeconds(12));
            return 6;
        }
    }
}
