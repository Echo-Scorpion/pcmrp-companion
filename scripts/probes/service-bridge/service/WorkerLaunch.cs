using System;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;

namespace Pcmrp.BridgeHost
{
    // A creation deadline is not permission to abandon a late native process.
    // Factories return suspended workers; only an on-time caller may resume one.
    internal sealed class WorkerLaunch : IDisposable
    {
        private readonly Func<OwnedWorker> create;
        private readonly Action<OwnedWorker> cleanAbandoned;
        private readonly object gate = new object();
        private readonly TaskCompletionSource<bool> finished = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
        private OwnedWorker candidate;
        private bool started, abandoned;

        internal WorkerLaunch(Func<OwnedWorker> create, Action<OwnedWorker> cleanAbandoned)
        { this.create = create; this.cleanAbandoned = cleanAbandoned; }

        internal OwnedWorker Take(int milliseconds)
        {
            var deadline = Stopwatch.StartNew();
            lock (gate)
            {
                if (started || abandoned) throw new InvalidOperationException("Worker launch already used.");
                started = true;
            }
            new Thread(() => {
                OwnedWorker created = null;
                try { created = create(); } catch (Exception) { }
                lock (gate)
                {
                    if (!abandoned)
                    {
                        candidate = created;
                        finished.TrySetResult(true);
                        return;
                    }
                }
                Clean(created);
                finished.TrySetResult(false);
            }) { IsBackground = true, Name = "pcmrp-owned-launch" }.Start();
            bool completed = finished.Task.Wait(Math.Max(0, milliseconds));
            OwnedWorker accepted = null;
            lock (gate)
            {
                if (completed && deadline.ElapsedMilliseconds < milliseconds && !abandoned)
                { accepted = candidate; candidate = null; }
            }
            if (accepted != null) return accepted;
            Dispose();
            if (!completed || deadline.ElapsedMilliseconds >= milliseconds)
                throw new TimeoutException("Worker creation deadline.");
            throw new InvalidOperationException("Worker creation failed.");
        }

        private void Clean(OwnedWorker value)
        {
            try { cleanAbandoned(value); }
            catch (Exception) { if (value != null) value.Dispose(); }
            // Missing terminal evidence is deliberately retained as unverified.
        }

        public void Dispose()
        {
            OwnedWorker pending;
            lock (gate) { abandoned = true; pending = candidate; candidate = null; }
            if (pending != null) Clean(pending);
        }
    }
}
