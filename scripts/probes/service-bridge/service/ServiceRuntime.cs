using System;
using System.Collections.Generic;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;
using System.Web.Script.Serialization;

namespace Pcmrp.BridgeHost
{
    // The SCM wrapper serializes calls. Native fixtures exercise this same
    // lifecycle under their temporary root, without installing a service.
    internal sealed class ServiceRuntime : IServiceRuntime
    {
        private readonly ServiceDefinition definition;
        private readonly string root;
        private readonly string runtime;
        private readonly WorkerLaunch launch;
        private bool launchStarted;
        private OwnedWorker worker;
        private readonly Func<long> clock;
        private long leaseStart;
        private long stopAt;
        private Stopwatch proofLease;
        private string boot;
        private string instance;
        private string source;
        public bool ShouldStop
        {
            get {
                if (worker == null) return false;
                long now = definition.IsPilot ? clock() : 0;
                return worker.Exited || (definition.IsPilot ? now >= stopAt || now < leaseStart
                    : !definition.IsCompanion && proofLease.Elapsed >= TimeSpan.FromMinutes(30))
                    || !File.Exists(Path.Combine(runtime, "ready.json")) || !File.Exists(Path.Combine(runtime, "audience.txt"));
            }
        }

        internal ServiceRuntime(ServiceDefinition definition, string root, string executable, string arguments, Func<long> clock = null)
            : this(definition, root, () => new OwnedWorker(executable, arguments, root, Path.Combine(root, "runtime", "temp"), startSuspended: true, maximumProcesses: definition.WorkerProcessLimit), clock) { }

        // The creation seam must return a suspended worker and lets the native fixture hold a launch; installed
        // entries always use the fixed executable/argument constructor above.
        internal ServiceRuntime(ServiceDefinition definition, string root, Func<OwnedWorker> createWorker, Func<long> clock = null)
        {
            this.definition = definition;
            this.root = root;
            this.runtime = Path.Combine(root, "runtime");
            this.clock = clock ?? HostDeadline.Now;
            this.launch = new WorkerLaunch(createWorker, current => {
                if (current != null) CleanAndRecord(current, "startup_failed", 0);
                else WriteStatus("startup_failed", false, false, null);
            });
        }

        public void Start()
        {
            if (launchStarted) throw new InvalidOperationException("Worker boot already used.");
            var startup = Stopwatch.StartNew();
            boot = HostFiles.Read(Path.Combine(runtime, "boot.id"), 32);
            if (!Regex.IsMatch(boot, @"\A[0-9a-f]{32}\z") || boot == new string('0', 32))
                throw new InvalidOperationException("Invalid boot enrollment.");
            if (definition.IsVersioned)
            {
                instance = HostFiles.Read(Path.Combine(root, "backend", "instance.id"), 36);
                Guid parsed;
                if (!Guid.TryParseExact(instance, "D", out parsed) || parsed == Guid.Empty || parsed.ToString("D") != instance)
                    throw new InvalidOperationException("Invalid service instance enrollment.");
                if (definition.IsCompanion)
                {
                    source = HostFiles.Read(Path.Combine(root, "backend", "source-instance.id"), 36);
                    if (!Guid.TryParseExact(source, "D", out parsed) || parsed == Guid.Empty || parsed.ToString("D") != source)
                        throw new InvalidOperationException("Invalid source instance enrollment.");
                }
                else
                {
                    leaseStart = clock();
                    stopAt = HostDeadline.ReadApp(runtime, instance, boot, leaseStart, definition.StartupMilliseconds);
                }
            }
            foreach (string name in new[] { "stop.request", "ready.json", "ready.json.next", "audience.txt", "audience.txt.next", "supervisor.json", "supervisor.json.next", "supervisor.launch" })
                if (File.Exists(Path.Combine(runtime, name))) throw new InvalidOperationException("Prepare a clean disabled boot before starting.");
            // Persistent create-new fence: even two simultaneous starts cannot
            // create different Jobs bearing the same boot identity. Only reviewed
            // disabled preparation may retire this record for a new boot.
            HostFiles.WriteNew(Path.Combine(runtime, "supervisor.launch"), boot);
            try
            {
                launchStarted = true;
                worker = launch.Take((int)Math.Max(0, definition.StartupMilliseconds - startup.ElapsedMilliseconds));
                if (startup.ElapsedMilliseconds >= definition.StartupMilliseconds)
                    throw new TimeoutException("Private worker creation deadline.");
                worker.Resume(); // Only an on-time handoff may execute child code.
                bool ready = false;
                while (!worker.Exited && startup.ElapsedMilliseconds < definition.StartupMilliseconds)
                {
                    string path = Path.Combine(runtime, "ready.json");
                    if (File.Exists(path))
                    {
                        var value = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(HostFiles.Read(path, 4096));
                        ready = definition.Ready(value, worker.ProcessId, boot, instance, source);
                        if (!ready) throw new InvalidOperationException("Private worker readiness mismatch.");
                        break; // Python publishes by complete-file rename.
                    }
                    Thread.Sleep(50);
                }
                if (!ready) throw new InvalidOperationException("Private worker failed readiness.");
                long readyAt = definition.IsPilot ? clock() : 0;
                if (definition.IsPilot && (readyAt >= stopAt || readyAt < leaseStart))
                    throw new TimeoutException("Pilot deadline expired during startup.");
                proofLease = Stopwatch.StartNew();
                WriteStatus("running", false, false, null);
            }
            catch
            {
                launch.Dispose();
                Release("startup_failed", 0);
                throw;
            }
        }

        public void Stop()
        {
            launch.Dispose();
            if (worker == null) return;
            try { File.WriteAllText(Path.Combine(runtime, "stop.request"), "stop"); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
            if (!Release("stopped", definition.GracefulMilliseconds))
                throw new InvalidOperationException("Owned process cleanup unverified.");
        }

        private bool Release(string phase, int gracefulMilliseconds)
        {
            if (worker == null) return false;
            var current = worker;
            worker = null;
            return CleanAndRecord(current, phase, gracefulMilliseconds);
        }

        private bool CleanAndRecord(OwnedWorker current, string phase, int gracefulMilliseconds)
        {
            bool empty = false, forced = false;
            uint? exit = null;
            try { empty = current.StopAndVerify(gracefulMilliseconds); }
            finally
            {
                forced = current.ForcedStop;
                try { if (current.Exited) exit = current.ExitCode; }
                catch (Win32Exception) { } // Optional diagnostic; never substitutes for Job accounting.
                finally { current.Dispose(); }
                WriteStatus(phase, empty, forced, exit);
            }
            return empty;
        }

        private void WriteStatus(string phase, bool empty, bool forced, uint? exit)
        {
            var value = new Dictionary<string, object> {
                { "phase", phase }, { "jobEmpty", empty }, { "forcedStop", forced },
                { "bootToken", boot }, { "observedAtUtc", DateTime.UtcNow.ToString("o") }
            };
            if (!definition.IsCompanion) value.Add("synthetic", true);
            if (definition.IsVersioned)
            {
                value.Add("schema", definition.IsCompanion ? "companion-supervisor-1" : "pilot-supervisor-1");
                value.Add("instanceId", instance); value.Add("workerExitCode", exit);
            }
            if (definition.IsCompanion) value.Add("sourceInstanceId", source);
            HostFiles.Publish(Path.Combine(runtime, "supervisor.json"), new JavaScriptSerializer().Serialize(value));
        }

        public void Dispose() { Stop(); }
    }
}
