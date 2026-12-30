using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Pcmrp.BridgeHost;

namespace Pcmrp.PilotDatabase
{
    // The administrator protects this root and pins its payload before use.
    // This owner never initializes, adopts, deletes or migrates a cluster.
    internal sealed class DatabaseRuntime : IServiceRuntime
    {
        private readonly string root, database, runtime, executable;
        private readonly ServiceDefinition definition;
        private int Port { get { return definition.IsCompanion ? 15434 : 18447; } }
        private readonly object evidenceGate = new object();
        private readonly Action beforeSignal;
        private WorkerLaunch launch;
        private OwnedWorker worker;
        private MemberProcess postmaster;
        private string instance, boot, terminalPhase;
        private bool used, ready, databaseEmpty, controlEmpty = true, forced;
        private uint? startExit;
        private readonly Func<long> clock;
        private long lifetimeStart;
        public bool ShouldStop
        {
            get
            {
                if (!ready) return false;
                if (postmaster.Exited) return true;
                if (definition.IsCompanion) return false;
                long now = clock();
                return now < lifetimeStart || now - lifetimeStart >= HostDeadline.TrialMilliseconds;
            }
        }

        internal DatabaseRuntime(string root, Action beforeSignal = null, Func<long> clock = null, ServiceDefinition definition = null)
        {
            this.definition = definition ?? ServiceDefinition.Database;
            if (this.definition != ServiceDefinition.Database && this.definition != ServiceDefinition.CompanionDatabase)
                throw new ArgumentException("A fixed database profile is required.");
            this.root = root;
            this.beforeSignal = beforeSignal;
            this.clock = clock ?? HostDeadline.Now;
            database = Path.Combine(root, "database");
            runtime = Path.Combine(root, "database-runtime");
            executable = Path.Combine(root, "postgres", "bin", "pg_ctl.exe");
        }

        private static string Identity(string path, string format, int size)
        {
            string text = HostFiles.Read(path, size);
            Guid parsed;
            if (!Guid.TryParseExact(text, format, out parsed) || parsed == Guid.Empty || parsed.ToString(format) != text)
                throw new IOException("Invalid database enrollment identity.");
            return text;
        }

        public void Start()
        {
            if (used) throw new InvalidOperationException("Database boot already used.");
            used = true;
            foreach (string directory in new[] { root, database, runtime, Path.Combine(runtime, "temp"), Path.Combine(database, "data"), Path.Combine(database, "logs") })
                HostFiles.Ordinary(directory, false);
            HostFiles.Ordinary(executable, true);
            HostFiles.Ordinary(Path.Combine(database, "postgresql.conf"), true);
            if (HostFiles.Read(Path.Combine(database, "data", "PG_VERSION"), 16).Trim() != "17")
                throw new IOException("Unexpected database major version.");
            instance = Identity(Path.Combine(database, "instance.id"), "D", 36);
            boot = Identity(Path.Combine(runtime, "boot.id"), "N", 32);
            foreach (string path in new[] { Path.Combine(database, "data", "postmaster.pid"), Path.Combine(runtime, "stop.request"),
                Path.Combine(runtime, "ready.json"), Path.Combine(runtime, "ready.json.next"), Path.Combine(runtime, "supervisor.json"),
                Path.Combine(runtime, "supervisor.json.next"), Path.Combine(runtime, "supervisor.launch") })
                if (File.Exists(path) || Directory.Exists(path)) throw new IOException("Database boot requires explicit stopped preparation.");
            HostFiles.WriteNew(Path.Combine(runtime, "supervisor.launch"), boot);
            var startup = Stopwatch.StartNew();
            launch = new WorkerLaunch(() => new OwnedWorker(executable,
                "start -D \"" + database + "\" -l \"" + Path.Combine(database, "logs", "startup.log") + "\" -w -t 20",
                root, Path.Combine(runtime, "temp"), startSuspended: true, maximumProcesses: 64),
                value => CleanDatabase(value));
            try
            {
                worker = launch.Take(25000);
                worker.Resume();
                if (!worker.Wait((int)Math.Max(0, 25000 - startup.ElapsedMilliseconds)) || worker.ExitCode != 0)
                    throw new IOException("Owned database failed readiness.");
                postmaster = RetainPostmaster();
                if (postmaster == null) throw new IOException("Database readiness differs from the owned Job.");
                var publication = new Dictionary<string, object> {
                    { "schema", definition.IsCompanion ? "companion-database-ready-1" : "pilot-database-ready-2" },
                    { "instanceId", instance }, { "bootToken", boot }, { "port", Port }
                };
                if (!definition.IsCompanion)
                {
                    lifetimeStart = clock();
                    publication.Add("synthetic", true);
                    publication.Add("deadlineTick", checked(lifetimeStart + HostDeadline.TrialMilliseconds));
                }
                HostFiles.Publish(Path.Combine(runtime, "ready.json"), new JavaScriptSerializer().Serialize(publication));
                ready = true;
            }
            catch
            {
                lock (evidenceGate) terminalPhase = "startup_failed";
                launch.Dispose();
                var current = worker; worker = null;
                if (current != null) CleanDatabase(current);
                lock (evidenceGate) Record();
                WithdrawReadiness();
                throw;
            }
        }

        private MemberProcess RetainPostmaster()
        {
            if (worker == null || worker.Completed) return null;
            string[] lines = HostFiles.Read(Path.Combine(database, "data", "postmaster.pid"), 4096).Split('\n');
            uint pid;
            if (lines.Length < 8 || !UInt32.TryParse(lines[0].Trim(), NumberStyles.None, CultureInfo.InvariantCulture, out pid)
                || !String.Equals(Path.GetFullPath(lines[1].Trim()), Path.Combine(database, "data"), StringComparison.OrdinalIgnoreCase)
                || lines[3].Trim() != Port.ToString(CultureInfo.InvariantCulture) || lines[7].Trim() != "ready") return null;
            return worker.RetainLiveProcess(pid);
        }

        public void Stop()
        {
            lock (evidenceGate)
            {
                if (terminalPhase != null || launch == null) return;
                terminalPhase = "stopped";
            }
            try
            {
                bool canRequestStop = ready && !postmaster.Exited;
                ready = false;
                WithdrawReadiness();
                if (canRequestStop)
                {
                    lock (evidenceGate) controlEmpty = false;
                    SignalPostmaster();
                }
            }
            finally
            {
                launch.Dispose();
                var current = worker; worker = null;
                if (current != null) CleanDatabase(current, 25000);
            }
            lock (evidenceGate)
                if (!databaseEmpty || !controlEmpty) throw new IOException("Database process cleanup unverified.");
        }

        private void SignalPostmaster()
        {
            var completed = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            // PostgreSQL 17 src/port/kill.c: one byte SIGINT (fast shutdown),
            // one-byte acknowledgement. No mutable PID file is read here.
            // CallNamedPipe's timeout bounds pipe availability, not all I/O.
            // This thread retains the process object through any late return;
            // the caller's finite wait never releases that identity early.
            new Thread(() => {
                try
                {
                    if (beforeSignal != null) beforeSignal();
                    byte[] request = { 2 }, reply = new byte[1];
                    uint received;
                    if (!postmaster.Exited)
                        CallNamedPipe("\\\\.\\pipe\\pgsignal_" + postmaster.ProcessId.ToString(CultureInfo.InvariantCulture),
                            request, 1, reply, 1, out received, 1000);
                    // An acknowledgement is not process cleanup. The retained
                    // Job must still become empty before any success receipt.
                }
                catch (Exception) { } // Failed signal falls back to the owned Job deadline.
                finally
                {
                    try { lock (evidenceGate) { controlEmpty = true; Record(); } }
                    catch (Exception) { } // Missing evidence remains unverified.
                    completed.TrySetResult(true);
                }
            }) { IsBackground = true, Name = "pcmrp-database-stop" }.Start();
            completed.Task.Wait(2000);
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CallNamedPipeW")]
        private static extern bool CallNamedPipe(string name, byte[] input, uint inputSize,
            byte[] output, uint outputSize, out uint bytesRead, uint timeout);

        private void WithdrawReadiness()
        {
            try { File.Delete(Path.Combine(runtime, "ready.json")); }
            catch (IOException) { }
            catch (UnauthorizedAccessException) { }
        }

        private void CleanDatabase(OwnedWorker current) { CleanDatabase(current, 0); }
        private void CleanDatabase(OwnedWorker current, int grace)
        {
            bool empty = false, wasForced = false;
            uint? exit = null;
            try
            {
                if (current != null)
                {
                    empty = current.StopAndVerify(grace);
                    wasForced = current.ForcedStop;
                    if (current.Exited) exit = current.ExitCode;
                }
            }
            finally
            {
                if (current != null) current.Dispose();
                lock (evidenceGate) { databaseEmpty = empty; forced |= wasForced; startExit = exit; Record(); }
            }
        }

        private void Record()
        {
            if (terminalPhase == null) return;
            if (databaseEmpty && controlEmpty && postmaster != null) { postmaster.Dispose(); postmaster = null; }
            var value = new Dictionary<string, object> {
                {"schema", definition.IsCompanion ? "companion-database-supervisor-1" : "pilot-database-supervisor-1"}, {"phase", terminalPhase},
                {"instanceId", instance}, {"bootToken", boot}, {"jobEmpty", databaseEmpty && controlEmpty},
                {"forcedStop", forced}, {"startExitCode", startExit}, {"observedAtUtc", DateTime.UtcNow.ToString("o")}
            };
            if (!definition.IsCompanion) value.Add("synthetic", true);
            HostFiles.Publish(Path.Combine(runtime, "supervisor.json"), new JavaScriptSerializer().Serialize(value));
        }

        public void Dispose() { Stop(); }
    }
}
