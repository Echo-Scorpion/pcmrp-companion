using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Web.Script.Serialization;

namespace Pcmrp.SourceReader
{
    // Only raw byte acquisition lives here. The existing PCMRPReader remains the
    // authority for FoxPro interpretation; this is not another DBF parser.
    public static class SourceCapture
    {
        public const long MaximumFileBytes = 256L * 1024 * 1024;
        public const long MaximumCaptureBytes = 1024L * 1024 * 1024;
        // Before a new run, allow two retained captures plus bounded receipts.
        // The new capture still has its own 1 GiB limit; successful publication
        // retires the older pair through the Companion retention owner.
        public const long MaximumRetainedBytes = 2L * MaximumCaptureBytes + 1024L * 1024;
        public static readonly string[] Tables = { "PARTMAST", "BOM", "SALES", "INVOICE", "PURCHASE", "RTMPLATE", "PARTVEND", "ADDRBOOK" };
        private static readonly string[] Extensions = { "DBF", "FPT", "DBT" };

        public static void OrdinaryPath(string path, bool directory)
        {
            var attributes = File.GetAttributes(path);
            if ((attributes & FileAttributes.ReparsePoint) != 0 ||
                ((attributes & FileAttributes.Directory) != 0) != directory)
                throw new IOException("Unexpected source or destination file kind.");
        }

        private static Dictionary<string, FileInfo> Inventory(string root)
        {
            OrdinaryPath(root, true);
            var files = new Dictionary<string, FileInfo>(StringComparer.Ordinal);
            long total = 0;
            foreach (string table in Tables)
                foreach (string extension in Extensions)
                {
                    bool supplier = table == "PARTVEND" || table == "ADDRBOOK";
                    if ((table == "RTMPLATE" || supplier) && extension != "DBF") continue;
                    string name = table + "." + extension;
                    string path = Path.Combine(root, name);
                    try { OrdinaryPath(path, false); }
                    catch (FileNotFoundException)
                    {
                        if (extension == "DBF" && table != "INVOICE" && table != "RTMPLATE" && !supplier) throw;
                        continue;
                    }
                    var info = new FileInfo(path);
                    if (info.Length <= 0 || info.Length > MaximumFileBytes)
                        throw new IOException("Source length outside the admitted bound.");
                    total = checked(total + info.Length);
                    if (total > MaximumCaptureBytes) throw new IOException("Capture byte limit exceeded.");
                    // Cache these values before reading so subsequent comparisons
                    // cannot accidentally refresh our initial observation.
                    long ignored = info.LastWriteTimeUtc.Ticks;
                    files.Add(name, info);
                }
            // A catalog is useful only with both identities. Never capture standalone
            // address records, memo fields or secondary indexes for vendor pricing.
            if (!files.ContainsKey("PARTVEND.DBF") || !files.ContainsKey("ADDRBOOK.DBF"))
            {
                files.Remove("PARTVEND.DBF");
                files.Remove("ADDRBOOK.DBF");
            }
            if (files.Count > 16) throw new IOException("Too many source files.");
            return files;
        }

        private static void SameInventory(Dictionary<string, FileInfo> before, Dictionary<string, FileInfo> after)
        {
            if (before.Count != after.Count) throw new IOException("Source membership changed.");
            foreach (var pair in before)
            {
                FileInfo current;
                if (!after.TryGetValue(pair.Key, out current) || current.Length != pair.Value.Length ||
                    current.LastWriteTimeUtc.Ticks != pair.Value.LastWriteTimeUtc.Ticks)
                    throw new IOException("Source metadata changed.");
            }
        }

        public static string HashRead(Stream input, long length, Stream output)
        {
            var buffer = new byte[1024 * 1024];
            using (var hash = SHA256.Create())
            {
                long remaining = length;
                while (remaining > 0)
                {
                    int count = input.Read(buffer, 0, (int)Math.Min(buffer.Length, remaining));
                    if (count == 0) throw new IOException("Source truncated during read.");
                    if (output != null) output.Write(buffer, 0, count);
                    hash.TransformBlock(buffer, 0, count, null, 0);
                    remaining -= count;
                }
                if (input.ReadByte() != -1) throw new IOException("Source grew during read.");
                hash.TransformFinalBlock(new byte[0], 0, 0);
                return BitConverter.ToString(hash.Hash).Replace("-", "");
            }
        }

        private static FileStream OpenSource(string path)
        {
            // Never request write access or deny the application's existing writes.
            OrdinaryPath(path, false);
            return new FileStream(path, FileMode.Open, FileAccess.Read,
                FileShare.ReadWrite | FileShare.Delete, 1024 * 1024, FileOptions.SequentialScan);
        }

        public static Dictionary<string, object> Capture(string source, string freshDirectory)
        {
            if (Directory.Exists(freshDirectory) || File.Exists(freshDirectory))
                throw new IOException("Capture destination already exists.");
            OrdinaryPath(Path.GetDirectoryName(freshDirectory), true);
            var before = Inventory(source);
            Directory.CreateDirectory(freshDirectory);
            OrdinaryPath(freshDirectory, true);
            var descriptions = new List<Dictionary<string, object>>();
            foreach (var pair in before)
            {
                string hash;
                using (var input = OpenSource(pair.Value.FullName))
                using (var output = new FileStream(Path.Combine(freshDirectory, pair.Key),
                    FileMode.CreateNew, FileAccess.Write, FileShare.None))
                {
                    hash = HashRead(input, pair.Value.Length, output);
                    output.Flush(true);
                }
                descriptions.Add(new Dictionary<string, object> {
                    {"name", pair.Key}, {"bytes", pair.Value.Length}, {"sha256", hash},
                    {"lastWriteUtcTicks", pair.Value.LastWriteTimeUtc.Ticks}
                });
            }
            SameInventory(before, Inventory(source));
            // Re-read the source, not the copied bytes. Detect same-size writes
            // even when a filesystem timestamp has insufficient resolution.
            foreach (var description in descriptions)
            {
                using (var input = OpenSource(Path.Combine(source, (string)description["name"])))
                    if (HashRead(input, (long)description["bytes"], null) != (string)description["sha256"])
                        throw new IOException("Source bytes changed between passes.");
            }
            SameInventory(before, Inventory(source));
            return new Dictionary<string, object> {
                {"schema", "pcmrp-source-capture-2"}, {"files", descriptions},
                {"capturedAtUtc", DateTime.UtcNow.ToString("o")},
                {"sourceWriteAccessRequested", false}, {"twoReadPassesMatched", true},
                {"transactionalSnapshot", false}, {"backendPublished", false},
                {"limitation", "Observational raw-file capture; matching passes do not establish a FoxPro transaction boundary."}
            };
        }

        public static void WriteReceipt(string path, object result)
        {
            byte[] bytes = System.Text.Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(result));
            WriteReceiptBytes(path, bytes);
        }

        private static void WriteReceiptBytes(string path, byte[] bytes)
        {
            using (var stream = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            {
                stream.Write(bytes, 0, bytes.Length);
                stream.Flush(true);
            }
        }

        public static void WriteFailureReceipt(string root, object result)
        {
            OrdinaryPath(root, true);
            string lockPath = Path.Combine(root, "reader.lock");
            if (File.Exists(lockPath)) OrdinaryPath(lockPath, false);
            // The capture handle has unwound before this runs. Do not race a
            // reader or another failure writer; no wait, overwrite or deletion.
            using (var operation = new FileStream(lockPath, FileMode.OpenOrCreate,
                FileAccess.ReadWrite, FileShare.None))
            {
                int entries = 0, failures = 0;
                foreach (string path in Directory.EnumerateFileSystemEntries(root))
                {
                    if (++entries > 256) throw new IOException("Diagnostic entry limit exceeded.");
                    var attributes = File.GetAttributes(path);
                    if ((attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("Retained reparse point.");
                    string name = Path.GetFileName(path);
                    if (name.StartsWith("failure-", StringComparison.OrdinalIgnoreCase) &&
                        name.EndsWith(".json", StringComparison.OrdinalIgnoreCase))
                    {
                        OrdinaryPath(path, false);
                        if (new FileInfo(path).Length > 8192 || ++failures >= 32)
                            throw new IOException("Retained diagnostic budget exhausted.");
                    }
                }
                byte[] bytes = System.Text.Encoding.UTF8.GetBytes(new JavaScriptSerializer().Serialize(result));
                if (bytes.Length > 8192) throw new IOException("Diagnostic size limit exceeded.");
                WriteReceiptBytes(Path.Combine(root, "failure-" + Guid.NewGuid().ToString("N") + ".json"), bytes);
            }
        }

        public static void CheckOutputBudget(string root)
        {
            // Bounded, non-following traversal. Retained failures consume budget;
            // the reader never deletes evidence or chooses an old generation.
            var pending = new Stack<string>();
            pending.Push(root);
            long bytes = 0;
            int entries = 0;
            while (pending.Count != 0)
            {
                string directory = pending.Pop();
                OrdinaryPath(directory, true);
                foreach (string path in Directory.EnumerateFileSystemEntries(directory))
                {
                    if (++entries > 256) throw new IOException("Retained capture entry limit exceeded.");
                    var attributes = File.GetAttributes(path);
                    if ((attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("Retained reparse point.");
                    if ((attributes & FileAttributes.Directory) != 0) pending.Push(path);
                    else bytes = checked(bytes + new FileInfo(path).Length);
                    if (bytes > MaximumRetainedBytes) throw new IOException("Retained capture budget exhausted.");
                }
            }
        }
    }
}
