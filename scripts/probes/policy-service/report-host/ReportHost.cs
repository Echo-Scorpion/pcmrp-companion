using System;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using Pcmrp.BridgeHost;

namespace Pcmrp.ReportHost
{
    internal static class Program
    {
        private static int Main(string[] args)
        {
            // Operator-owned executable/arguments, never an HTTP request field.
            if (args.Length != 8) return 64;
            int deadline;
            if (!Int32.TryParse(args[3], out deadline) || deadline < 100 || deadline > 20000) return 64;
            for (int i = 4; i < 8; i++)
            {
                Guid id;
                if (!Guid.TryParseExact(args[i], "D", out id) || id == Guid.Empty || id.ToString("D") != args[i]) return 64;
            }
            string directory = Path.GetFullPath(args[2]);
            string receipt = Path.Combine(directory, "process.json");
            if (!Directory.Exists(directory) || File.Exists(receipt)
                || Path.GetFileName(directory) != args[6] || Path.GetFileName(Path.GetDirectoryName(directory)) != args[4]) return 64;
            // The coordinator alone owns this pipe's writer. Its death/closure
            // ends this work, without looking up or terminating a parent PID.
            var disconnected = Task.Run(() => Console.OpenStandardInput().ReadByte());
            try
            {
                string captureHash;
                using (var capture = new FileStream(Path.Combine(directory, "capture.json"), FileMode.Open, FileAccess.Read, FileShare.Read))
                using (var hash = SHA256.Create())
                {
                    if (capture.Length < 1 || capture.Length > 262144) return 64;
                    captureHash = BitConverter.ToString(hash.ComputeHash(capture)).Replace("-", "").ToLowerInvariant();
                }
                string identity = "{\"version\":1,\"instanceId\":\"" + args[4] + "\",\"reportId\":\"" + args[5]
                    + "\",\"attemptId\":\"" + args[6] + "\",\"bootId\":\"" + args[7]
                    + "\",\"captureSha256\":\"" + captureHash + "\"}";
                // Atomic single-use launch fence. A late or duplicate helper
                // can never start another Job for an already launched attempt.
                WriteNew(Path.Combine(directory, "launch.json"), identity);
                using (var worker = new OwnedWorker(args[0], args[1], directory, directory))
                {
                    var timer = Stopwatch.StartNew();
                    while (!worker.Completed && !disconnected.IsCompleted && timer.ElapsedMilliseconds < deadline)
                        Thread.Sleep(25);
                    string outcome = disconnected.IsCompleted ? "coordinator_lost" :
                        worker.Completed ? "exited" : "deadline_exceeded";
                    // Completion includes every Job descendant, including the
                    // venv redirector's interpreter, within the same deadline.
                    bool empty = worker.StopAndVerify(0);
                    string json = "{\"identity\":" + identity + ",\"outcome\":\"" + outcome + "\",\"jobEmpty\":" + (empty ? "true" : "false")
                        + ",\"forcedStop\":" + (worker.ForcedStop ? "true" : "false")
                        + ",\"exitCode\":" + (worker.Exited ? worker.ExitCode.ToString() : "null") + "}";
                    // Partial writes are never visible as terminal receipts.
                    string pending = Path.Combine(directory, "process.pending");
                    WriteNew(pending, json);
                    File.Move(pending, receipt);
                    return empty ? 0 : 75;
                }
            }
            catch
            {
                // No false cleanup receipt after an incomplete launch/stop.
                return 70;
            }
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
