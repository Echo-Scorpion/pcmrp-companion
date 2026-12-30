using System;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Pcmrp.BridgeHost;

namespace Pcmrp.InventoryViewHost
{
    internal static class Program
    {
        private static int Main(string[] args)
        {
            // Operator-owned executable/arguments. This helper has no listener,
            // source discovery, database connection or application dispatcher.
            if (args.Length != 4) return 64;
            var disconnected = Task.Run(() => Console.OpenStandardInput().ReadByte());
            try
            {
                string root = Path.GetFullPath(args[2]);
                Guid attempt;
                if (!Directory.Exists(root) || !Guid.TryParseExact(Path.GetFileName(root), "N", out attempt)
                    || attempt == Guid.Empty || args[3].Length != 64) return 64;
                string digest;
                using (var input = new FileStream(Path.Combine(root, "view.json"), FileMode.Open, FileAccess.Read, FileShare.Read))
                using (var hash = SHA256.Create())
                {
                    if (input.Length < 1 || input.Length > 17 * 1024 * 1024) return 64;
                    digest = BitConverter.ToString(hash.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
                }
                if (digest != args[3]) return 64;
                string identity = "\"attempt\":\"" + attempt.ToString("N") + "\",\"configuration_sha256\":\"" + digest + "\"";
                WriteNew(Path.Combine(root, "launch.json"), "{" + identity + "}");
                if (disconnected.IsCompleted)
                {
                    SaveReceipt(root, "{" + identity + ",\"workerStarted\":false,\"jobEmpty\":true,\"forcedStop\":false,\"exitCode\":null}");
                    return 0;
                }
                using (var worker = new OwnedWorker(args[0], args[1], root, root))
                {
                    while (!worker.Completed && !disconnected.IsCompleted) Thread.Sleep(10);
                    // The parent writes stop.request before closing its private
                    // pipe. Allow that exact worker a short graceful exit.
                    bool empty = worker.StopAndVerify(1000);
                    string result = "{" + identity + ",\"workerStarted\":true,\"jobEmpty\":" + (empty ? "true" : "false")
                        + ",\"forcedStop\":" + (worker.ForcedStop ? "true" : "false")
                        + ",\"exitCode\":" + (worker.Exited ? worker.ExitCode.ToString() : "null") + "}";
                    SaveReceipt(root, result);
                    return empty ? 0 : 75;
                }
            }
            catch { return 70; }
        }

        private static void SaveReceipt(string root, string value)
        {
            string pending = Path.Combine(root, "process.pending");
            WriteNew(pending, value);
            File.Move(pending, Path.Combine(root, "process.json"));
        }

        private static void WriteNew(string path, string value)
        {
            byte[] bytes = new UTF8Encoding(false).GetBytes(value);
            using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                stream.Write(bytes, 0, bytes.Length);
                stream.Flush(true);
            }
        }
    }
}
