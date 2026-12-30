using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Pcmrp.BridgeHost;

namespace Pcmrp.DocumentWorkerHost
{
    internal static class DocumentStandby
    {
        private const int StartupMilliseconds = 45000;
        private const string HexId = "[a-f0-9]{32}";

        // One bounded ASCII frame, followed by the same coordinator-EOF lease as cold execution.
        private static string ReadFrame(Stream input)
        {
            const int length = 32 + 1 + 32 + 1 + 64;
            byte[] frame = new byte[length];
            for (int i = 0; i < frame.Length; i++)
            {
                int next = input.ReadByte();
                if (next < 0) return null;
                if (next > 127 || next == '\n') return "";
                frame[i] = (byte)next;
            }
            return input.ReadByte() == '\n' ? Encoding.ASCII.GetString(frame) : "";
        }

        internal static int Run(string executable, string arguments, string workspace, string slotId, RequestProfile profile)
        {
            if (!Regex.IsMatch(slotId, @"\A" + HexId + @"\z")) return 64;
            string slot = Path.Combine(workspace, ".standby", slotId);
            HostFiles.Ordinary(workspace, false);
            HostFiles.Ordinary(slot, false);
            HostFiles.Ordinary(executable, true);
            string ready = Path.Combine(slot, "ready.json");
            // A newly enrolled slot must never adopt another worker's ready/dispatch files.
            if (Directory.GetFileSystemEntries(slot).Length != 0) return 64;
            using (var input = Console.OpenStandardInput())
            using (var worker = new OwnedWorker(executable, arguments, slot, slot, maximumMemoryBytes: 2147483648UL))
            using (var hash = SHA256.Create())
            {
                bool verified = false;
                try
                {
                    var dispatch = Task.Run(() => ReadFrame(input));
                    // Load the same request parser, receipt writer and hash provider while the child imports.
                    var parser = Program.RequestParser();
                    string expectedReady = parser.Serialize(new Dictionary<string, string> { { "slot", slotId } });
                    var startup = Stopwatch.StartNew();
                    while (!File.Exists(ready))
                    {
                        if (worker.Completed || startup.ElapsedMilliseconds >= StartupMilliseconds) return 75;
                        if (dispatch.IsCompleted && dispatch.Result == null) return 0;
                        Thread.Sleep(10);
                    }
                    string readyMessage = HostFiles.Read(ready, 256);
                    if (readyMessage != expectedReady) return 64;
                    var readyObject = parser.DeserializeObject(readyMessage) as Dictionary<string, object>;
                    if (readyObject == null || !Equals(readyObject["slot"], slotId)) return 64;
                    // Readiness has no periodic expiry. Parent EOF or a worker exit stops the idle Job.
                    while (!dispatch.Wait(250))
                        if (worker.Completed) return 75;
                    string frame = dispatch.Result;
                    if (frame == null) return 0;
                    if (!Regex.IsMatch(frame, @"\A" + HexId + " " + HexId + @" [a-f0-9]{64}\z")) return 64;
                    string[] members = frame.Split(' ');
                    string root = Path.Combine(workspace, members[0], members[1]);
                    DateTimeOffset expires;
                    var identity = Program.ReadRequest(root, members[2], hash, parser, out expires, profile);
                    if (identity == null) return 64;
                    var disconnected = Task.Run(() => input.ReadByte());
                    string message = parser.Serialize(new Dictionary<string, object> {
                        { "instance_id", members[0] }, { "attempt_id", members[1] }, { "configuration_sha256", members[2] }
                    });
                    return FiniteWorker.DispatchDocument(worker, slot, root, identity, expires, disconnected, message, out verified);
                }
                finally
                {
                    // Process exit relies on Job closure as a final backstop. A clean idle return also
                    // checks that no descended worker survives before the coordinator admits other work.
                    if (!verified && !worker.StopAndVerify(0)) throw new IOException("Standby cleanup unverified.");
                }
            }
        }
    }
}

namespace Pcmrp.BridgeHost
{
    // This member is linked only into DocumentWorkerHost. Its receipt uses the cold Job's exact writer.
    internal static partial class FiniteWorker
    {
        internal static int DispatchDocument(OwnedWorker worker, string slot, string root, Dictionary<string, object> identity,
            DateTimeOffset expires, Task<int> disconnected, string message, out bool verified)
        {
            verified = false;
            var elapsed = Stopwatch.StartNew();
            long budget = Math.Max(0, Math.Min(120000L, (long)(expires - DateTimeOffset.UtcNow).TotalMilliseconds));
            identity["worker_resumed"] = false;
            HostFiles.WriteNew(Path.Combine(root, "launch.json"), new JavaScriptSerializer().Serialize(identity));
            if (!disconnected.IsCompleted && !Expired(elapsed, budget, expires) && !worker.Completed)
            {
                string pending = Path.Combine(slot, "dispatch.pending.json");
                HostFiles.WriteNew(pending, message);
                if (!disconnected.IsCompleted && !Expired(elapsed, budget, expires))
                {
                    File.Move(pending, Path.Combine(slot, "dispatch.json")); // Exclusive one-shot release.
                    identity["worker_resumed"] = true;
                }
            }
            while (!worker.Completed && !disconnected.IsCompleted && !Expired(elapsed, budget, expires))
                Thread.Sleep(5);
            bool timedOut = Expired(elapsed, budget, expires);
            bool cancelled = disconnected.IsCompleted;
            verified = worker.StopAndVerify(0);
            uint? exitCode = worker.Exited ? (uint?)worker.ExitCode : null;
            Save(root, identity, true, verified, worker.ForcedStop, exitCode, timedOut, cancelled);
            return verified && (bool)identity["worker_resumed"] && !worker.ForcedStop && !timedOut && !cancelled && exitCode == 0 ? 0 : 75;
        }
    }
}
