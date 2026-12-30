using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.Threading;
using System.Web.Script.Serialization;

namespace Pcmrp.SourceReader
{
    public static class Program
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct Luid { public uint Low; public int High; }
        [StructLayout(LayoutKind.Sequential)]
        private struct Statistics
        {
            public Luid Token; public Luid Authentication; public long Expiration;
            public int Type; public int Impersonation; public uint Charged;
            public uint Available; public uint Groups; public uint Privileges; public Luid Modified;
        }
        [StructLayout(LayoutKind.Sequential)]
        private struct UnicodeString { public ushort Length; public ushort MaximumLength; public IntPtr Buffer; }
        [StructLayout(LayoutKind.Sequential)]
        private struct LogonData
        {
            public uint Size; public Luid Id; public UnicodeString User;
            public UnicodeString Domain; public UnicodeString Package; public uint Type; public uint Session;
        }
        [DllImport("advapi32.dll", SetLastError = true)]
        private static extern bool GetTokenInformation(IntPtr token, int kind, out Statistics data, int size, out int needed);
        [DllImport("secur32.dll")]
        private static extern uint LsaGetLogonSessionData(ref Luid id, out IntPtr data);
        [DllImport("secur32.dll")]
        private static extern uint LsaFreeReturnBuffer(IntPtr data);

        public static int CurrentLogonType(WindowsIdentity identity)
        {
            Statistics stats;
            int needed;
            if (!GetTokenInformation(identity.Token, 10, out stats, Marshal.SizeOf(typeof(Statistics)), out needed))
                throw new InvalidOperationException("Cannot verify reader logon.");
            IntPtr data;
            if (LsaGetLogonSessionData(ref stats.Authentication, out data) != 0 || data == IntPtr.Zero)
                throw new InvalidOperationException("Cannot verify reader logon session.");
            try { return (int)((LogonData)Marshal.PtrToStructure(data, typeof(LogonData))).Type; }
            finally { LsaFreeReturnBuffer(data); }
        }

        public static int Main(string[] args)
        {
            int stage = 10;
            var context = new Dictionary<string, object>();
            // The fixed reduced worker has no descendants. Closing the launcher's
            // Job on exit also terminates blocked worker I/O. Scheduler caps both.
            using (var deadline = new Timer(delegate { Environment.Exit(124); }, null, 180000, Timeout.Infinite))
            try
            {
                bool restrictedWorker = args.Length == 1 && args[0] == "--restricted-worker";
                if (args.Length != 0 && !restrictedWorker) throw new InvalidOperationException("Unexpected reader arguments.");
                string root = AppDomain.CurrentDomain.BaseDirectory.TrimEnd(Path.DirectorySeparatorChar);
                var configFile = new FileInfo(Path.Combine(root, "reader.json"));
                SourceCapture.OrdinaryPath(configFile.FullName, false);
                if (configFile.Length > 8192) throw new IOException("Reader configuration exceeds its bound.");
                var config = new JavaScriptSerializer().Deserialize<Dictionary<string, string>>(File.ReadAllText(configFile.FullName));
                if (config.Count != 5 || config["schema"] != "pcmrp-source-reader-1" ||
                    config["host"] != Environment.MachineName || Guid.Parse(config["instanceId"]).ToString("D") != config["instanceId"])
                    throw new InvalidOperationException("Reader enrollment mismatch.");
                using (var identity = WindowsIdentity.GetCurrent())
                {
                    stage = 20;
                    int logon = CurrentLogonType(identity);
                    context.Add("sid", identity.User.Value);
                    context.Add("logonType", logon);
                    context.Add("sessionId", Process.GetCurrentProcess().SessionId);
                    context.Add("elevated", new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator));
                    stage = 21;
                    if (identity.User.Value != config["sid"]) throw new InvalidOperationException();
                    stage = 22;
                    if (logon != 4) throw new InvalidOperationException();
                    stage = 23;
                    if ((int)context["sessionId"] != 0) throw new InvalidOperationException();
                    stage = 24;
                    if ((bool)context["elevated"])
                    {
                        if (restrictedWorker) throw new InvalidOperationException("Reduced worker remains elevated.");
                        stage = 25;
                        return RestrictedReader.Run(identity, root);
                    }
                    stage = 30;
                    string output = Path.Combine(root, "captures");
                    SourceCapture.OrdinaryPath(output, true);
                    SourceCapture.CheckOutputBudget(output);
                    // Task Scheduler also rejects parallel instances. The process
                    // owns this open handle until exit; stale contents are harmless.
                    using (var operation = new FileStream(Path.Combine(output, "reader.lock"), FileMode.OpenOrCreate,
                        FileAccess.ReadWrite, FileShare.None))
                    {
                        SourceCapture.CheckOutputBudget(output);
                        string captureId = Guid.NewGuid().ToString("N");
                        string destination = Path.Combine(output, captureId);
                        stage = 40;
                        var result = SourceCapture.Capture(config["source"], destination);
                        result.Add("instanceId", config["instanceId"]);
                        result.Add("captureId", captureId);
                        result.Add("sid", identity.User.Value);
                        result.Add("logonType", logon);
                        result.Add("elevated", false);
                        result.Add("sessionId", 0);
                        stage = 50;
                        SourceCapture.WriteReceipt(Path.Combine(destination, "complete.pending"), result);
                        File.Move(Path.Combine(destination, "complete.pending"), Path.Combine(destination, "complete.json"));
                    }
                }
                return 0;
            }
            catch (Exception error)
            {
                // Fixed stage, type and numeric error only, never raw OS messages,
                // paths, credential material or business bytes. A separate small
                // diagnostic budget survives an exhausted raw-capture budget.
                try
                {
                    string output = Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "captures");
                    SourceCapture.WriteFailureReceipt(output,
                        new { schema = "pcmrp-source-failure-1", stage = stage, errorType = error.GetType().Name,
                            errorCode = error.HResult, context = context, observedAtUtc = DateTime.UtcNow.ToString("o") });
                }
                catch { }
                Console.Error.WriteLine("Source capture failed admission or I/O; retained attempts are not published.");
                return stage;
            }
        }
    }
}
