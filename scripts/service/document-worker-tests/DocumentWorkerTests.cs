using System;
using System.Collections.Generic;
using System.Threading;
using System.Threading.Tasks;
using Pcmrp.BridgeHost;

namespace Pcmrp.DocumentWorkerTests
{
    internal static class Program
    {
        // Inert test-only executable; never packaged as a service component.
        private static int Main(string[] args)
        {
            if (args.Length != 2) return 64;
            HostFiles.Ordinary(args[0], true);
            HostFiles.Ordinary(args[1], false);
            var disconnected = Task.Run(() => Console.OpenStandardInput().ReadByte());
            var identity = new Dictionary<string, object> { { "schema", "document-deadline-test-1" } };
            string script = "-c \"import time;from pathlib import Path;Path('unexpected-start').write_text('started');time.sleep(60)\"";
            return FiniteWorker.Run(args[0], script, args[1], identity, 150, disconnected,
                DateTimeOffset.UtcNow.AddMilliseconds(150), (path, value) =>
                {
                    Thread.Sleep(300); // Actual durable launch I/O consumes the attempt budget.
                    HostFiles.WriteNew(path, value);
                });
        }
    }
}
