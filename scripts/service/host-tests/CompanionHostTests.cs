using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Web.Script.Serialization;
using Pcmrp.BridgeHost;

internal static class CompanionHostTests
{
    private static int checks;
    private static void Check(bool value, string message)
    { if (!value) throw new InvalidOperationException(message); checks++; }

    private static Dictionary<string, object> Readiness(string instance, string source, string boot, int pid)
    {
        return new Dictionary<string, object> {
            { "schema", "companion-runtime-1" }, { "contract", "companion-v1" }, { "process_id", pid },
            { "instance_id", instance }, { "source_instance_id", source }, { "boot_id", Guid.Parse(boot).ToString("D") },
            { "endpoint", "https://127.0.0.1:18450/" }, { "audience", "urn:pcmrp:companion:" + Guid.Parse(instance).ToString("N") },
            { "certificate_sha256", new string('A', 64) }, { "generation_id", new string('b', 64) },
            { "policy_revision", "1" }, { "cursor", "2" }, { "planning_as_of", "2026-10-08" }
        };
    }

    private static void Profiles()
    {
        string instance = Guid.NewGuid().ToString("D"), source = Guid.NewGuid().ToString("D"), boot = Guid.NewGuid().ToString("N");
        var value = Readiness(instance, source, boot, 42);
        Func<bool> admitted = () => ServiceDefinition.Companion.Ready(value, 42, boot, instance, source);
        Check(admitted(), "complete Companion readiness");
        foreach (var profile in new[] { ServiceDefinition.Bridge, ServiceDefinition.Pilot, ServiceDefinition.Database, ServiceDefinition.CompanionDatabase })
            Check(!profile.Ready(value, 42, boot, instance, source), "other profile cannot claim Companion worker");
        foreach (string key in new List<string>(value.Keys))
        {
            object original = value[key];
            foreach (object fault in new object[] { null, true, "unexpected" })
            { value[key] = fault; Check(!admitted(), "reject altered " + key); }
            value[key] = original;
        }
        value.Add("synthetic", true); Check(!admitted(), "no synthetic readiness flag"); value.Remove("synthetic");
        Check(!ServiceDefinition.Companion.Ready(value, 43, boot, instance, source), "exact process");
        Check(!ServiceDefinition.Companion.Ready(value, 42, Guid.NewGuid().ToString("N"), instance, source), "exact boot");
        Check(!ServiceDefinition.Companion.Ready(value, 42, boot, Guid.NewGuid().ToString("D"), source), "exact service");
        Check(!ServiceDefinition.Companion.Ready(value, 42, boot, instance, Guid.NewGuid().ToString("D")), "exact source");
        foreach (string key in new[] { "cursor", "policy_revision" })
        {
            foreach (string invalid in new[] { "-1", "01", "+1", "1.0", "9223372036854775808", "1\n" })
            { value[key] = invalid; Check(!admitted(), "canonical bounded sequence"); }
            value[key] = "1";
        }
        value["cursor"] = "0"; Check(admitted(), "zero cursor allowed");
        value["policy_revision"] = "0"; Check(!admitted(), "positive policy revision"); value["policy_revision"] = "1";
        value["planning_as_of"] = "2026-02-30"; Check(!admitted(), "real planning date"); value["planning_as_of"] = "2026-10-08";
        Check(ServiceDefinition.Companion.Name != ServiceDefinition.Pilot.Name && ServiceDefinition.Companion.Root != ServiceDefinition.Pilot.Root, "separate enrollment");
        Check(ServiceDefinition.CompanionDatabase.Name != ServiceDefinition.Database.Name, "separate database");
        Check(ServiceDefinition.Companion.GracefulMilliseconds == 30000 && ServiceDefinition.Companion.StartupMilliseconds == 40000, "bounded warmed lifetime");
        Check(ServiceDefinition.Pilot.GracefulMilliseconds == 40000 && ServiceDefinition.Bridge.GracefulMilliseconds == 5000, "existing budgets preserved");
        Check(ServiceDefinition.Companion.WorkerProcessLimit == 24 && ServiceDefinition.Pilot.WorkerProcessLimit == 8
            && ServiceDefinition.Bridge.WorkerProcessLimit == 8, "bounded Companion capacity preserves legacy limits");
        Console.WriteLine(checks + " Companion profile checks passed");
    }

    private static void Child(string root, bool wrongSource)
    {
        string runtime = Path.Combine(root, "runtime");
        var value = Readiness(File.ReadAllText(Path.Combine(root, "backend", "instance.id")),
            File.ReadAllText(Path.Combine(root, "backend", "source-instance.id")),
            File.ReadAllText(Path.Combine(runtime, "boot.id")), Process.GetCurrentProcess().Id);
        if (wrongSource) value["source_instance_id"] = Guid.NewGuid().ToString("D");
        HostFiles.Publish(Path.Combine(runtime, "audience.txt"), (string)value["audience"]);
        HostFiles.Publish(Path.Combine(runtime, "ready.json"), new JavaScriptSerializer().Serialize(value));
        while (!File.Exists(Path.Combine(runtime, "stop.request"))) Thread.Sleep(20);
        File.Delete(Path.Combine(runtime, "ready.json")); File.Delete(Path.Combine(runtime, "audience.txt"));
    }

    private static void Service(string root, string executable, string arguments)
    {
        long tick = 1000;
        using (var runtime = new ServiceRuntime(ServiceDefinition.Companion, root, executable, arguments, () => tick))
        {
            runtime.Start();
            tick = Int64.MaxValue; Check(!runtime.ShouldStop, "permanent service has no trial expiry");
            tick = -1; Check(!runtime.ShouldStop, "permanent service has no trial clock");
            HostFiles.WriteNew(Path.Combine(root, "host-ready"), "ready");
            var deadline = Stopwatch.StartNew();
            while (!runtime.ShouldStop && deadline.ElapsedMilliseconds < 60000 && !File.Exists(Path.Combine(root, "runtime", "stop.request"))) Thread.Sleep(20);
            runtime.Stop();
        }
    }

    private static void Database(string root)
    {
        long tick = 1000;
        using (var runtime = new Pcmrp.PilotDatabase.DatabaseRuntime(root, clock: () => tick, definition: ServiceDefinition.CompanionDatabase))
        {
            runtime.Start();
            tick = Int64.MaxValue; Check(!runtime.ShouldStop, "permanent database has no trial expiry");
            tick = -1; Check(!runtime.ShouldStop, "permanent database has no trial clock");
            HostFiles.WriteNew(Path.Combine(root, "host-ready"), "ready");
            var deadline = Stopwatch.StartNew();
            while (!runtime.ShouldStop && deadline.ElapsedMilliseconds < 60000 && !File.Exists(Path.Combine(root, "database-runtime", "stop.request"))) Thread.Sleep(20);
            runtime.Stop();
        }
    }

    private static int Main(string[] args)
    {
        try
        {
            if (args.Length == 1 && args[0] == "profiles") { Profiles(); return 0; }
            if (args.Length < 2) return 2;
            string root = Path.GetFullPath(args[1]);
            if (!File.Exists(Path.Combine(root, "synthetic.marker"))) return 2;
            if (args.Length == 2 && args[0] == "database") Database(root);
            else if (args.Length == 2 && (args[0] == "child" || args[0] == "child-wrong-source")) Child(root, args[0] == "child-wrong-source");
            else if (args.Length == 4 && args[0] == "runtime") Service(root, args[2], args[3]);
            else return 2;
            return 0;
        }
        catch (Exception error) { Console.Error.WriteLine(error.GetType().Name + ": " + error.Message); return 1; }
    }
}
