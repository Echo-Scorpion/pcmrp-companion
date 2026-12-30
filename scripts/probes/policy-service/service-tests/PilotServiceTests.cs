using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Pcmrp.BridgeHost;

internal static class PilotServiceTests
{
    private static void Check(bool value, string error) { if (!value) throw new InvalidOperationException(error); }

    private static void Profiles()
    {
        string boot = Guid.NewGuid().ToString("N"), instance = Guid.NewGuid().ToString("D");
        var value = new Dictionary<string, object> {
            { "schema", "pilot-runtime-1" }, { "synthetic", true }, { "process_id", 42 },
            { "instance_id", instance }, { "boot_id", Guid.ParseExact(boot, "N").ToString("D") },
            { "endpoint", "https://127.0.0.1:18446/" }, { "certificate_sha256", new string('A', 64) },
            { "audience", "urn:pcmrp:policy:" + Guid.Parse(instance).ToString("N") }
        };
        Check(ServiceDefinition.Pilot.Ready(value, 42, boot, instance), "valid pilot readiness");
        Check(!ServiceDefinition.Bridge.Ready(value, 42, boot, instance), "pilot cannot claim proof profile");
        Check(!ServiceDefinition.Pilot.Ready(value, 43, boot, instance), "exact process identity");
        Check(!ServiceDefinition.Pilot.Ready(value, 42, Guid.NewGuid().ToString("N"), instance), "exact boot identity");
        Check(!ServiceDefinition.Pilot.Ready(value, 42, boot, Guid.NewGuid().ToString("D")), "exact instance identity");
        foreach (string key in new List<string>(value.Keys))
        {
            object previous = value[key];
            value[key] = null;
            Check(!ServiceDefinition.Pilot.Ready(value, 42, boot, instance), "missing readiness field " + key);
            value[key] = previous;
        }
        value.Add("unexpected", true);
        Check(!ServiceDefinition.Pilot.Ready(value, 42, boot, instance), "unexpected readiness field");
        Check(ServiceDefinition.Bridge.GracefulMilliseconds == 5000, "proof graceful window preserved");
        Check(ServiceDefinition.Pilot.GracefulMilliseconds == 40000, "pilot drain window");
        Check(ServiceDefinition.Pilot.Name == "PCMRPPolicyPilot", "pilot service name");
        Console.WriteLine("17 service profile checks passed");
    }

    private static int Main(string[] args)
    {
        try
        {
            if (args.Length == 3 && args[0] == "publication")
                { HostFilesTests.Run(Path.GetFullPath(args[1]), args[2]); return 0; }
            if (args.Length == 1 && args[0] == "profiles") { Profiles(); return 0; }
            if (args.Length == 2 && args[0] == "deadlines") { Deadlines(Path.GetFullPath(args[1])); return 0; }
            if (args.Length == 2 && args[0] == "deadline-order") { DeadlineOrder(Path.GetFullPath(args[1])); return 0; }
            if (args.Length == 2 && (args[0] == "database-runtime" || args[0] == "database-signal-race"))
            {
                string databaseRoot = Path.GetFullPath(args[1]);
                Check(File.Exists(Path.Combine(databaseRoot, "synthetic.marker")), "synthetic fixture required");
                Action holdSignal = args[0] == "database-signal-race" ? (Action)(() => {
                    File.WriteAllText(Path.Combine(databaseRoot, "signal-held"), "held");
                    var wait = Stopwatch.StartNew();
                    while (!File.Exists(Path.Combine(databaseRoot, "signal-release")) && wait.ElapsedMilliseconds < 10000) Thread.Sleep(20);
                    Check(File.Exists(Path.Combine(databaseRoot, "signal-release")), "fixture signal release");
                }) : null;
                using (var database = new Pcmrp.PilotDatabase.DatabaseRuntime(databaseRoot, holdSignal))
                {
                    database.Start();
                    var deadline = Stopwatch.StartNew();
                    while (!database.ShouldStop && deadline.ElapsedMilliseconds < 60000
                        && !File.Exists(Path.Combine(databaseRoot, "database-runtime", "stop.request"))) Thread.Sleep(20);
                    database.Stop();
                }
                return 0;
            }
            if (args.Length == 2 && args[0] == "race") { Race(Path.GetFullPath(args[1])); return 0; }
            if (args.Length == 2 && args[0] == "forced") { Forced(Path.GetFullPath(args[1])); return 0; }
            if (args.Length == 2 && args[0] == "late") { Late(Path.GetFullPath(args[1])); return 0; }
            if (args.Length == 2 && args[0] == "suspended") { Suspended(Path.GetFullPath(args[1])); return 0; }
            if (args.Length == 2 && (args[0] == "child" || args[0] == "child-hold"))
                { Child(Path.GetFullPath(args[1]), args[0] == "child-hold"); return 0; }
            if (args.Length != 4 || (args[0] != "runtime" && args[0] != "bridge-runtime")) return 2;
            string root = Path.GetFullPath(args[1]);
            if (!File.Exists(Path.Combine(root, "synthetic.marker"))) return 2;
            var definition = args[0] == "runtime" ? ServiceDefinition.Pilot : ServiceDefinition.Bridge;
            using (var service = new ServiceRuntime(definition, root, args[2], args[3]))
            {
                service.Start();
                var timer = Stopwatch.StartNew();
                while (!service.ShouldStop && timer.ElapsedMilliseconds < 20000
                    && !File.Exists(Path.Combine(root, "runtime", "stop.request"))) Thread.Sleep(20);
                service.Stop();
            }
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error.GetType().Name + ": " + error.Message); return 1; }
    }

    private static void DeadlineOrder(string root)
    {
        Check(File.Exists(Path.Combine(root, "synthetic.marker")), "synthetic fixture required");
        string executable = Process.GetCurrentProcess().MainModule.FileName;
        string instance = File.ReadAllText(Path.Combine(root, "database", "instance.id"));
        string databaseBoot = File.ReadAllText(Path.Combine(root, "database-runtime", "boot.id"));
        string appBoot = Guid.NewGuid().ToString("N"), runtime = Path.Combine(root, "runtime");
        Directory.CreateDirectory(Path.Combine(runtime, "temp"));
        File.WriteAllText(Path.Combine(root, "backend", "instance.id"), instance);
        File.WriteAllText(Path.Combine(runtime, "boot.id"), appBoot);
        long now = 1000000, databaseDeadline = now + HostDeadline.TrialMilliseconds;
        using (var database = new Pcmrp.PilotDatabase.DatabaseRuntime(root, clock: () => now))
        using (var service = new ServiceRuntime(ServiceDefinition.Pilot, root, executable, "child \"" + root + "\"", () => now))
        {
            database.Start();
            var published = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(
                File.ReadAllText(Path.Combine(root, "database-runtime", "ready.json")));
            Check(published.Count == 6 && (string)published["schema"] == "pilot-database-ready-2"
                && Convert.ToInt64(published["deadlineTick"]) == databaseDeadline, "published database deadline matches native timer");
            File.WriteAllText(Path.Combine(runtime, "deadline.txt"), "pilot-app-deadline-1\n" + instance + "\n" + appBoot
                + "\n" + databaseBoot + "\n" + Convert.ToInt64(published["deadlineTick"]).ToString(System.Globalization.CultureInfo.InvariantCulture));
            now += 120000; // Report reconciliation/setup consumes part of the database lease.
            service.Start();
            Check(!database.ShouldStop && !service.ShouldStop, "both owners initially ready");
            now = databaseDeadline - HostDeadline.AppDrainReserveMilliseconds - 1;
            Check(!service.ShouldStop, "application remains available before its drain boundary");
            now++;
            Check(service.ShouldStop, "app must drain before the earlier database lease expires");
            Check(!database.ShouldStop, "database remains available during app drain");
            service.Stop();
            now = databaseDeadline - 1;
            Check(!database.ShouldStop, "database remains available through its finite lifetime");
            now++;
            Check(database.ShouldStop, "database retains its original finite deadline");
            database.Stop();
        }
        Console.WriteLine("coordinated service expiry passed with actual native Jobs");
    }

    private static void Deadlines(string root)
    {
        Check(File.Exists(Path.Combine(root, "synthetic.marker")), "synthetic fixture required");
        string runtime = Path.Combine(root, "runtime"), backend = Path.Combine(root, "backend");
        Directory.CreateDirectory(runtime); Directory.CreateDirectory(backend);
        string instance = Guid.NewGuid().ToString("D"), boot = Guid.NewGuid().ToString("N"), dbBoot = Guid.NewGuid().ToString("N");
        File.WriteAllText(Path.Combine(runtime, "boot.id"), boot);
        File.WriteAllText(Path.Combine(backend, "instance.id"), instance);
        string path = Path.Combine(runtime, "deadline.txt");
        string valid = "pilot-app-deadline-1\n" + instance + "\n" + boot + "\n" + dbBoot + "\n2800000";
        int creations = 0;
        string[] faults = { null, valid + "\n", valid.Replace("\n", "\r\n"), valid.Replace(instance, Guid.NewGuid().ToString("D")),
            valid.Replace(boot, Guid.NewGuid().ToString("N")), valid.Replace(dbBoot, new string('0', 32)),
            valid.Replace("2800000", "02800000"), valid.Replace("2800000", "2800000.0"), valid.Replace("2800000", "+2800000"),
            valid.Replace("2800000", "2800001"), valid.Replace("2800000", "1000000"), valid.Replace("2800000", "1110000"),
            valid.Replace("2800000", "9223372036854775808") };
        foreach (string fault in faults)
        {
            if (fault == null) { if (File.Exists(path)) File.Delete(path); } else File.WriteAllText(path, fault);
            using (var service = new ServiceRuntime(ServiceDefinition.Pilot, root, () => {
                creations++; throw new InvalidOperationException("Invalid deadline must not create a process.");
            }, () => 1000000))
            {
                bool rejected = false;
                try { service.Start(); } catch (IOException) { rejected = true; }
                Check(rejected && creations == 0, "malformed or unbound deadline rejected before launch");
                Check(!File.Exists(Path.Combine(runtime, "supervisor.launch")), "no launch claimed for invalid deadline");
            }
        }
        File.WriteAllText(path, valid);
        Check(HostDeadline.ReadApp(runtime, instance, boot, 1000000, 20000) == 2710000, "shared deadline minus drain reserve");
        File.WriteAllText(path, valid.Replace("2800000", "1110001"));
        Check(HostDeadline.ReadApp(runtime, instance, boot, 1000000, 20000) == 1020001, "minimum startup and drain budget boundary");
        Console.WriteLine("native deadline admission checks passed");
    }

    private static void Child(string root, bool hold)
    {
        Check(File.Exists(Path.Combine(root, "synthetic.marker")), "synthetic fixture required");
        string runtime = Path.Combine(root, "runtime");
        int pid = Process.GetCurrentProcess().Id;
        File.WriteAllText(Path.Combine(root, "child-" + pid + ".started"), "owned fixture");
        string instance = File.ReadAllText(Path.Combine(root, "backend", "instance.id"));
        var ready = new {
            schema = "pilot-runtime-1", synthetic = true, process_id = pid, instance_id = instance,
            boot_id = Guid.ParseExact(File.ReadAllText(Path.Combine(runtime, "boot.id")), "N").ToString("D"),
            endpoint = "https://127.0.0.1:18446/", certificate_sha256 = new string('A', 64),
            audience = "urn:pcmrp:policy:" + Guid.Parse(instance).ToString("N")
        };
        File.WriteAllText(Path.Combine(runtime, "audience.txt"), ready.audience);
        File.WriteAllText(Path.Combine(runtime, "ready.json.next"), new JavaScriptSerializer().Serialize(ready));
        File.Move(Path.Combine(runtime, "ready.json.next"), Path.Combine(runtime, "ready.json"));
        while (hold || !File.Exists(Path.Combine(runtime, "stop.request"))) Thread.Sleep(20);
    }

    private static void Forced(string root)
    {
        Check(File.Exists(Path.Combine(root, "synthetic.marker")), "synthetic fixture required");
        string executable = Process.GetCurrentProcess().MainModule.FileName;
        using (var service = new ServiceRuntime(ServiceDefinition.Pilot, root, executable, "child-hold \"" + root + "\""))
        {
            service.Start();
            var stop = Stopwatch.StartNew();
            service.Stop();
            Check(stop.ElapsedMilliseconds >= 40000 && stop.ElapsedMilliseconds < 48000, "pilot graceful then forced stop window");
        }
    }

    private static void Late(string root)
    {
        Check(File.Exists(Path.Combine(root, "synthetic.marker")), "synthetic fixture required");
        string executable = Process.GetCurrentProcess().MainModule.FileName;
        string runtime = Path.Combine(root, "runtime"), receipt = Path.Combine(runtime, "supervisor.json");
        using (var release = new ManualResetEventSlim(false))
        using (var entered = new ManualResetEventSlim(false))
        using (var service = new ServiceRuntime(ServiceDefinition.Pilot, root, () => {
            var child = new OwnedWorker(executable, "child-hold \"" + root + "\"", root, Path.Combine(runtime, "temp"), startSuspended: true);
            entered.Set();
            release.Wait();
            return child;
        }))
        {
            try
            {
                bool timedOut = false;
                var timer = Stopwatch.StartNew();
                try { service.Start(); } catch (TimeoutException) { timedOut = true; }
                Check(entered.IsSet && timedOut, "held creation reaches startup deadline");
                Check(timer.ElapsedMilliseconds >= 19500 && timer.ElapsedMilliseconds < 25000, "bounded native creation wait");
                Check(!File.Exists(receipt), "pending launch cannot claim cleanup");
                Check(!File.Exists(Path.Combine(runtime, "ready.json")), "pending launch has no readiness");
                Check(Directory.GetFiles(root, "child-*.started").Length == 0, "pending child has not run");
                service.Stop(); // Caller can dispose while the launch owner is still waiting.
                using (var again = new ServiceRuntime(ServiceDefinition.Pilot, root, executable, "child \"" + root + "\""))
                {
                    bool rejected = false;
                    try { again.Start(); } catch (InvalidOperationException) { rejected = true; }
                    Check(rejected, "pending boot cannot be reused");
                }
            }
            finally { release.Set(); }
            var cleanup = Stopwatch.StartNew();
            while (!File.Exists(receipt) && cleanup.ElapsedMilliseconds < 8000) Thread.Sleep(20);
            Check(File.Exists(receipt), "late launch retains cleanup owner");
            var status = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(File.ReadAllText(receipt));
            Check((string)status["phase"] == "startup_failed" && (bool)status["jobEmpty"], "late process cleaned without admission");
            Check(Directory.GetFiles(root, "child-*.started").Length == 0, "late child never executed");
        }
        Console.WriteLine("late launch rejected and exact Job cleanup verified");
    }

    private static void Suspended(string root)
    {
        Check(File.Exists(Path.Combine(root, "synthetic.marker")), "synthetic fixture required");
        string executable = Process.GetCurrentProcess().MainModule.FileName;
        string runtime = Path.Combine(root, "runtime");
        using (var worker = new OwnedWorker(executable, "child \"" + root + "\"", root, Path.Combine(runtime, "temp"), startSuspended: true))
        {
            Thread.Sleep(100);
            Check(Directory.GetFiles(root, "child-*.started").Length == 0, "suspended child has not executed");
            worker.Resume();
            bool rejected = false;
            try { worker.Resume(); } catch (InvalidOperationException) { rejected = true; }
            Check(rejected, "resume is single-use");
            var timer = Stopwatch.StartNew();
            while (!File.Exists(Path.Combine(runtime, "ready.json")) && timer.ElapsedMilliseconds < 5000) Thread.Sleep(20);
            Check(File.Exists(Path.Combine(runtime, "ready.json")), "accepted child executes");
            File.WriteAllText(Path.Combine(runtime, "stop.request"), "stop");
            Check(worker.StopAndVerify(3000) && !worker.ForcedStop && worker.ExitCode == 0, "accepted child drains normally");
        }
    }

    private static void Race(string root)
    {
        Check(File.Exists(Path.Combine(root, "synthetic.marker")), "synthetic fixture required");
        string executable = Process.GetCurrentProcess().MainModule.FileName;
        using (var first = new ServiceRuntime(ServiceDefinition.Pilot, root, executable, "child \"" + root + "\""))
        using (var second = new ServiceRuntime(ServiceDefinition.Pilot, root, executable, "child \"" + root + "\""))
        using (var gate = new Barrier(2))
        {
            Func<ServiceRuntime, bool> start = service => {
                gate.SignalAndWait();
                try { service.Start(); return true; }
                catch (IOException) { return false; }
                catch (InvalidOperationException) { return false; }
            };
            var a = Task.Run(() => start(first));
            var b = Task.Run(() => start(second));
            Task.WaitAll(a, b);
            Check(a.Result != b.Result, "exactly one boot owner");
            Check(Directory.GetFiles(root, "child-*.started").Length == 1, "only one worker launched");
            var winner = a.Result ? first : second;
            Check(!winner.ShouldStop, "published owner remains active");
            File.Delete(Path.Combine(root, "runtime", "audience.txt"));
            Check(winner.ShouldStop, "withdrawn readiness triggers supervised stop");
            if (a.Result) first.Stop(); else second.Stop();
            string status = File.ReadAllText(Path.Combine(root, "runtime", "supervisor.json"));
            using (var again = new ServiceRuntime(ServiceDefinition.Pilot, root, executable, "child \"" + root + "\""))
            {
                bool rejected = false;
                try { again.Start(); } catch (InvalidOperationException) { rejected = true; }
                Check(rejected, "terminal boot cannot be reused");
            }
            Check(File.ReadAllText(Path.Combine(root, "runtime", "supervisor.json")) == status, "terminal evidence retained");
        }
        Console.WriteLine("single boot owner and terminal retention passed");
    }
}
