using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Pcmrp.BridgeHost;

namespace Pcmrp.DocumentWorkerHost
{
    internal enum RequestProfile { Cold, BookStandby, DocumentStandby }

    // Fixed coordinator-only profile; no listener, SQL or credential handling.
    internal static class Program
    {
        private const int MaximumConfigurationBytes = 20 * 1024 * 1024;

        private static int Main(string[] args)
        {
            try
            {
                if (args.Length == 5 && (args[0] == "--standby" || args[0] == "--document-standby"))
                    return DocumentStandby.Run(args[1], args[2], args[3], args[4],
                        args[0] == "--standby" ? RequestProfile.BookStandby : RequestProfile.DocumentStandby);
                if (args.Length != 4) return 64;
                var disconnected = Task.Run(() => Console.OpenStandardInput().ReadByte());
                HostFiles.Ordinary(args[0], true);
                DateTimeOffset expires;
                Dictionary<string, object> identity;
                using (var hash = SHA256.Create())
                    identity = ReadRequest(args[2], args[3], hash, RequestParser(), out expires);
                if (identity == null) return 64;
                return FiniteWorker.Run(args[0], args[1], args[2], identity, 120000, disconnected, expires);
            }
            catch { return 70; } // No source paths, captured policy or exception bodies.
        }

        internal static JavaScriptSerializer RequestParser()
        {
            return new JavaScriptSerializer { MaxJsonLength = MaximumConfigurationBytes };
        }

        internal static Dictionary<string, object> ReadRequest(
            string root, string digest, SHA256 hash, JavaScriptSerializer serializer,
            out DateTimeOffset expires, RequestProfile profile = RequestProfile.Cold)
        {
            expires = default(DateTimeOffset);
            HostFiles.Ordinary(root, false);
            if (!Regex.IsMatch(digest, @"\A[a-f0-9]{64}\z")) return null;
            string path = Path.Combine(root, "request.json");
            HostFiles.Ordinary(path, true);
            byte[] bytes;
            using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                long size = stream.Length;
                if (size < 1 || size > MaximumConfigurationBytes) throw new IOException("Invalid document request length.");
                bytes = new byte[(int)size];
                int offset = 0, count;
                while (offset < bytes.Length && (count = stream.Read(bytes, offset, bytes.Length - offset)) != 0) offset += count;
                if (offset != bytes.Length || stream.ReadByte() != -1) throw new IOException("Document request changed size.");
            }
            if (BitConverter.ToString(hash.ComputeHash(bytes)).Replace("-", "").ToLowerInvariant() != digest) return null;
            var request = serializer.DeserializeObject(new UTF8Encoding(false, true).GetString(bytes)) as Dictionary<string, object>;
            if (request == null || !request.ContainsKey("schema"))
                return null;
            bool individual = Equals(request["schema"], "companion-individual-request-1");
            bool book = Equals(request["schema"], "companion-book-request-1");
            if (book)
            {
                if (request.Count != 14 || !request.ContainsKey("book")) return null;
            }
            else if (individual)
            {
                if (request.Count != 14 || !request.ContainsKey("individual")) return null;
            }
            else if (!Equals(request["schema"], "companion-report-request-2") || request.Count != 13)
                return null;
            var identity = new Dictionary<string, object> {
                { "schema", "companion-document-process-2" }, { "configuration_sha256", digest },
                { "maximum_memory_bytes", 2147483648UL }
            };
            foreach (string field in new[] { "instance_id", "job_id", "attempt_id", "boot_id" })
            {
                object value; Guid id;
                if (!request.TryGetValue(field, out value) || !(value is string)
                    || !Guid.TryParseExact((string)value, "N", out id) || id == Guid.Empty
                    || id.ToString("N") != (string)value) return null;
                identity[field] = value;
            }
            if (!Equals(identity["attempt_id"], Path.GetFileName(root))
                || !Equals(identity["instance_id"], Path.GetFileName(Path.GetDirectoryName(root)))) return null;
            object seconds, stamp;
            if (!request.TryGetValue("deadline_seconds", out seconds) || !(seconds is int) || (int)seconds != 120
                || !request.TryGetValue("deadline_utc", out stamp) || !(stamp is string)
                || !DateTimeOffset.TryParseExact((string)stamp, "yyyy-MM-dd'T'HH:mm:ss.ffffff'Z'",
                    CultureInfo.InvariantCulture, DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out expires))
                return null;
            object operation;
            if (!request.TryGetValue("operation", out operation) || !(operation is string)
                || ((string)operation != "table" && (string)operation != "prepare" && (string)operation != "generate")) return null;
            if (book && (string)operation == "table") return null;
            identity["operation"] = operation;
            foreach (string field in new[] { "generation", "policy", "policy_revision", "selection", "retained_preparation_base64" })
                if (!request.ContainsKey(field)) return null;
            identity["deadline_seconds"] = seconds;
            identity["deadline_utc"] = stamp;
            // Old Book slots stay Book-only. Neither slot may open captured Work
            // Order inputs or generate a Book. The ordinary Report profile has no library.
            if (profile != RequestProfile.Cold && !(profile == RequestProfile.DocumentStandby && !book && !individual))
            {
                var inputs = book ? request["book"] as Dictionary<string, object> : null;
                object kind;
                if ((string)operation != "prepare" || inputs == null || !inputs.TryGetValue("kind", out kind)
                    || !Equals(kind, "prepare")) return null;
            }
            return identity;
        }
    }
}
