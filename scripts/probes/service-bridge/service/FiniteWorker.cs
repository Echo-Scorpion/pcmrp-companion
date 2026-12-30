using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

namespace Pcmrp.BridgeHost
{
    // Shared finite Job lifetime. Each application admits its own fixed
    // configuration and constructs its own pinned receipt identity.
    internal static partial class FiniteWorker
    {
        internal static int Run(string executable, string arguments, string root,
            Dictionary<string, object> identity, long milliseconds, Task<int> disconnected,
            DateTimeOffset? absoluteDeadline = null, Action<string, string> writeLaunch = null)
        {
            var deadline = Stopwatch.StartNew();
            long budget = milliseconds;
            if (absoluteDeadline.HasValue)
            {
                budget = Math.Max(0, Math.Min(budget, (long)(absoluteDeadline.Value - DateTimeOffset.UtcNow).TotalMilliseconds));
                identity["worker_resumed"] = false;
            }
            if (writeLaunch == null) writeLaunch = HostFiles.WriteNew;
            writeLaunch(Path.Combine(root, "launch.json"), new JavaScriptSerializer().Serialize(identity));
            // Library's relative duration starts after its launch receipt.
            // Documents' persisted deadline includes that durable I/O.
            if (!absoluteDeadline.HasValue) deadline.Restart();
            bool cancelled = disconnected.IsCompleted, expired = Expired(deadline, budget, absoluteDeadline);
            if (cancelled || expired)
            {
                Save(root, identity, false, true, false, null, expired, cancelled);
                return 75;
            }
            using (var worker = new OwnedWorker(executable, arguments, root, root,
                startSuspended: absoluteDeadline.HasValue, maximumMemoryBytes: 2147483648UL))
            {
                // A late CreateProcess return must not resume a document child
                // after its deadline or after its coordinator disappeared.
                if (absoluteDeadline.HasValue && !disconnected.IsCompleted && !Expired(deadline, budget, absoluteDeadline))
                {
                    worker.Resume();
                    identity["worker_resumed"] = true;
                }
                while (!worker.Completed && !disconnected.IsCompleted && !Expired(deadline, budget, absoluteDeadline))
                    Thread.Sleep(10);
                expired = Expired(deadline, budget, absoluteDeadline);
                cancelled = disconnected.IsCompleted;
                bool empty = worker.StopAndVerify(0);
                uint? exitCode = worker.Exited ? (uint?)worker.ExitCode : null;
                Save(root, identity, true, empty, worker.ForcedStop, exitCode, expired, cancelled);
                return empty && !worker.ForcedStop && !expired && !cancelled && exitCode == 0 ? 0 : 75;
            }
        }

        private static bool Expired(Stopwatch elapsed, long budget, DateTimeOffset? absoluteDeadline)
        {
            return elapsed.ElapsedMilliseconds >= budget
                || (absoluteDeadline.HasValue && DateTimeOffset.UtcNow >= absoluteDeadline.Value);
        }

        private static void Save(string root, Dictionary<string, object> value, bool started, bool empty,
            bool forced, uint? exitCode, bool timedOut, bool cancelled)
        {
            value["worker_started"] = started;
            value["job_empty"] = empty;
            value["forced_stop"] = forced;
            value["exit_code"] = exitCode;
            value["deadline_expired"] = timedOut;
            value["cancelled"] = cancelled;
            string pending = Path.Combine(root, "process.pending");
            HostFiles.WriteNew(pending, new JavaScriptSerializer().Serialize(value));
            File.Move(pending, Path.Combine(root, "process.json"));
        }
    }
}
