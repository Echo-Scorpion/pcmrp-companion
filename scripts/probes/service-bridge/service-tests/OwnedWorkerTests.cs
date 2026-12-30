using System;
using System.Diagnostics;
using System.IO;
using System.Threading;
using Pcmrp.BridgeHost;

static class OwnedWorkerTests
{
    private static string Executable { get { return Process.GetCurrentProcess().MainModule.FileName; } }
    private static void Check(bool condition, string error) { if (!condition) throw new Exception(error); }
    private static void Ready(string path)
    {
        var timer = Stopwatch.StartNew();
        while (!File.Exists(path) && timer.ElapsedMilliseconds < 5000) Thread.Sleep(20);
        Check(File.Exists(path), "fixture readiness");
    }
    private static string Argument(string value) { return "\"" + value + "\""; }

    private static int Main(string[] args)
    {
        try
        {
            string mode = args[0], root = Path.GetFullPath(args[1]);
            if (!File.Exists(Path.Combine(root, "synthetic.marker"))) return 2;
            if (mode == "host-worker" || mode == "pilot-worker")
            {
                // Real entry point parity tests also own redirector descendants.
                using (var worker = new OwnedWorker(args[2], args[3], root, root))
                {
                    Check(worker.Wait(30000), "host fixture deadline");
                    Check(worker.StopAndVerify(0), "host fixture Job cleanup");
                    if (mode == "pilot-worker") Check(worker.ExitCode == 0, "pilot worker exit");
                }
                return 0;
            }
            if (mode == "child" || mode == "grandchild" || mode == "child-exit")
            {
                if (mode != "grandchild")
                {
                    using (var child = Process.Start(new ProcessStartInfo(Executable, "grandchild " + Argument(root)) {
                        UseShellExecute = false, CreateNoWindow = true }))
                        Check(child != null, "grandchild creation");
                }
                File.WriteAllText(Path.Combine(root, mode == "grandchild" ? "grandchild.pid" : "child.pid"), Process.GetCurrentProcess().Id.ToString());
                if (mode == "child-exit") return 0;
                while (!File.Exists(Path.Combine(root, "stop.request"))) Thread.Sleep(20);
                return 0;
            }
            if (mode == "supervise-crash")
            {
                using (var worker = new OwnedWorker(Executable, "child " + Argument(root), root, root))
                {
                    Ready(Path.Combine(root, "grandchild.pid"));
                    File.WriteAllText(Path.Combine(root, "supervisor.ready"), "ready");
                    Thread.Sleep(30000); // Parent harness terminates this exact process.
                }
                return 0;
            }
            if (mode != "graceful" && mode != "forced" && mode != "parent-exits") return 2;
            using (var worker = new OwnedWorker(Executable, (mode == "parent-exits" ? "child-exit " : "child ") + Argument(root), root, root))
            {
                Ready(Path.Combine(root, "child.pid"));
                Ready(Path.Combine(root, "grandchild.pid"));
                if (mode == "graceful") File.WriteAllText(Path.Combine(root, "stop.request"), "stop");
                if (mode == "parent-exits")
                {
                    // Parent exits itself; its descendant remains in the Job.
                    Check(worker.Wait(3000), "fixture parent exit");
                }
                Check(worker.StopAndVerify(mode == "graceful" ? 3000 : 0), "Job empty after stop");
                Check(worker.ForcedStop == (mode != "graceful"), "graceful/forced stop evidence");
            }
            Console.WriteLine("{\"jobEmpty\":true}");
            return 0;
        }
        catch (Exception exception) { Console.Error.WriteLine(exception.GetType().Name + ": " + exception.Message); return 1; }
    }
}
