using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Web.Script.Serialization;
using Pcmrp.BridgeHost;

internal static class LibraryWorkerTests
{
    [DllImport("kernel32.dll", SetLastError = true, EntryPoint = "QueryInformationJobObject")]
    private static extern bool QueryLimits(IntPtr job, int kind, ref Native.ExtendedLimits value, uint size, IntPtr length);
    private static string Executable { get { return Process.GetCurrentProcess().MainModule.FileName; } }
    private static void Check(bool condition, string name) { if (!condition) throw new Exception(name); }
    private static string Quote(string value)
    {
        var result = new StringBuilder("\"");
        int slashes = 0;
        foreach (char letter in value)
        {
            if (letter == '\\') { slashes++; continue; }
            result.Append('\\', letter == '"' ? slashes * 2 + 1 : slashes);
            result.Append(letter); slashes = 0;
        }
        return result.Append('\\', slashes * 2).Append('"').ToString();
    }
    private static void Ready(string path)
    {
        var wait = Stopwatch.StartNew();
        while (!File.Exists(path) && wait.ElapsedMilliseconds < 5000) Thread.Sleep(20);
        Check(File.Exists(path), "child readiness");
    }
    private static int Child(string root, string mode)
    {
        var limits = new Native.ExtendedLimits();
        Check(QueryLimits(IntPtr.Zero, 9, ref limits, (uint)Marshal.SizeOf(limits), IntPtr.Zero), "Job observation");
        Check((limits.Basic.LimitFlags & 0x2208) == 0x2208 && limits.Basic.ActiveProcessLimit == 8
            && limits.JobMemory.ToUInt64() == 2147483648UL, "creation-time memory/process containment");
        File.WriteAllText(Path.Combine(root, mode == "descendant" ? "descendant.pid" : "child.pid"), Process.GetCurrentProcess().Id.ToString());
        if (mode == "success") return 0;
        if (mode == "fail") return 23;
        if (mode == "spawn-exit")
        {
            using (var child = Process.Start(new ProcessStartInfo(Executable, "child " + Quote(root) + " descendant") {
                UseShellExecute = false, CreateNoWindow = true })) Check(child != null, "descendant creation");
            Ready(Path.Combine(root, "descendant.pid"));
            return 0;
        }
        Thread.Sleep(30000);
        return 24;
    }
    private static Dictionary<string, object> Run(string host, string parent, string mode, out string root, out string arguments)
    {
        root = Path.Combine(parent, Guid.NewGuid().ToString("N"));
        Directory.CreateDirectory(root);
        string raw = new JavaScriptSerializer().Serialize(new Dictionary<string, object> {
            { "schema", "companion-library-request-1" }, { "attempt_id", Path.GetFileName(root) },
            { "deadline_seconds", mode == "timeout" || mode == "descendant" ? 1 : 10 }
        });
        File.WriteAllText(Path.Combine(root, "request.json"), raw, new UTF8Encoding(false));
        string digest;
        using (var hash = SHA256.Create()) digest = BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(raw))).Replace("-", "").ToLowerInvariant();
        string childMode = mode == "timeout" || mode == "cancel" || mode == "crash" ? "hang" : mode == "descendant" ? "spawn-exit" : mode;
        string childArguments = "child " + Quote(root) + " " + childMode;
        arguments = Quote(Executable) + " " + Quote(childArguments) + " " + Quote(root) + " " + (mode == "wrong-hash" ? new string('0', 64) : digest);
        using (var process = Process.Start(new ProcessStartInfo(host, arguments) {
            UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true
        }))
        {
            try
            {
                if (mode == "cancel" || mode == "crash")
                {
                    Ready(Path.Combine(root, "child.pid"));
                    if (mode == "cancel") process.StandardInput.Close();
                    else
                    {
                        using (var child = Process.GetProcessById(Int32.Parse(File.ReadAllText(Path.Combine(root, "child.pid")))))
                        {
                            process.Kill(); // Exact test-created host handle only.
                            Check(process.WaitForExit(5000) && child.WaitForExit(5000), "host crash kills owned child");
                        }
                        Check(!File.Exists(Path.Combine(root, "process.json")), "crash has no invented completion");
                        return null;
                    }
                }
                Check(process.WaitForExit(15000), "host bounded completion");
                int expected = mode == "success" ? 0 : mode == "wrong-hash" ? 64 : 75;
                Check(process.ExitCode == expected, "host result " + mode);
                if (mode == "wrong-hash")
                {
                    Check(!File.Exists(Path.Combine(root, "launch.json")), "wrong hash starts no worker");
                    return null;
                }
                var receipt = new JavaScriptSerializer().DeserializeObject(File.ReadAllText(Path.Combine(root, "process.json"))) as Dictionary<string, object>;
                Check(Equals(receipt["configuration_sha256"], digest) && Equals(receipt["job_empty"], true), "exact stopped receipt");
                Check(Equals(receipt["deadline_expired"], mode == "timeout" || mode == "descendant"), "deadline receipt");
                Check(Equals(receipt["cancelled"], mode == "cancel"), "cancellation receipt");
                Check(Equals(receipt["forced_stop"], mode == "timeout" || mode == "descendant" || mode == "cancel"), "forced-stop receipt");
                if (mode == "fail") Check(Convert.ToInt32(receipt["exit_code"]) == 23, "failed child exit retained");
                return receipt;
            }
            finally
            {
                if (!process.HasExited) { process.Kill(); process.WaitForExit(5000); }
            }
        }
    }
    private static int Main(string[] args)
    {
        try
        {
            if (args.Length == 3 && args[0] == "child") return Child(args[1], args[2]);
            if (args.Length != 2 || !File.Exists(Path.Combine(args[1], "synthetic.marker"))) return 64;
            foreach (string mode in new[] { "success", "fail", "timeout", "descendant", "cancel", "crash", "wrong-hash" })
            {
                string root, arguments;
                Run(args[0], args[1], mode, out root, out arguments);
                if (mode == "success")
                    using (var retry = Process.Start(new ProcessStartInfo(args[0], arguments) {
                        UseShellExecute = false, CreateNoWindow = true, RedirectStandardInput = true }))
                    {
                        try { Check(retry.WaitForExit(5000) && retry.ExitCode == 70, "existing launch cannot retry"); }
                        finally { if (!retry.HasExited) { retry.Kill(); retry.WaitForExit(5000); } }
                    }
                Console.WriteLine(mode + ": passed");
            }
            Console.WriteLine("8 native lifecycle cases passed; memory limit observed inside the worker.");
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error.GetType().Name + ": " + error.Message); return 1; }
    }
}
