using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Pcmrp.BridgeHost;

namespace Pcmrp.LibraryWorkerHost
{
    // Private operator-owned invocation, never an HTTP/client-selected command.
    internal static class Program
    {
        private static int Main(string[] args)
        {
            if (args.Length != 4) return 64;
            var disconnected = Task.Run(() => Console.OpenStandardInput().ReadByte());
            try
            {
                string root = args[2], digest = args[3];
                HostFiles.Ordinary(root, false);
                HostFiles.Ordinary(args[0], true);
                Guid attempt;
                if (!Guid.TryParseExact(Path.GetFileName(root), "N", out attempt) || attempt == Guid.Empty
                    || !Regex.IsMatch(digest, @"\A[a-f0-9]{64}\z")) return 64;
                string raw = HostFiles.Read(Path.Combine(root, "request.json"), 8192);
                using (var hash = SHA256.Create())
                    if (BitConverter.ToString(hash.ComputeHash(Encoding.UTF8.GetBytes(raw))).Replace("-", "").ToLowerInvariant() != digest)
                        return 64;
                var request = new JavaScriptSerializer().DeserializeObject(raw) as Dictionary<string, object>;
                if (request == null || !request.ContainsKey("schema") || !Equals(request["schema"], "companion-library-request-1")
                    || !request.ContainsKey("attempt_id") || !Equals(request["attempt_id"], attempt.ToString("N"))
                    || !request.ContainsKey("deadline_seconds") || !(request["deadline_seconds"] is int)) return 64;
                int seconds = (int)request["deadline_seconds"];
                if (seconds < 1 || seconds > 1800) return 64;
                var identity = new Dictionary<string, object> {
                    { "schema", "companion-library-process-1" }, { "attempt_id", attempt.ToString("N") },
                    { "configuration_sha256", digest }, { "deadline_seconds", seconds },
                    { "maximum_memory_bytes", 2147483648UL }
                };
                return FiniteWorker.Run(args[0], args[1], root, identity, seconds * 1000L, disconnected);
            }
            catch { return 70; } // No source paths, certificate data or exception bodies.
        }

    }
}
