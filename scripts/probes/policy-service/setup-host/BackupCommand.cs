using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Pcmrp.BridgeHost;

namespace Pcmrp.PilotSetup
{
    // Corroborate only the fixed child export. The outer protected controller
    // verifies SCM/ACL state and guarantees an independent shutdown attempt.
    internal static class BackupCommand
    {
        private static string Hash(string path, int maximum, out long length)
        {
            HostFiles.Ordinary(path, true);
            using (var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var hash = SHA256.Create())
            {
                length = input.Length;
                if (length < 1 || length > maximum) throw new IOException("Backup file exceeds its bound.");
                return BitConverter.ToString(hash.ComputeHash(input)).Replace("-", "");
            }
        }

        private static string Digest(Dictionary<string, object> value, string name)
        {
            object result;
            if (!value.TryGetValue(name, out result) || !(result is string)
                || !Regex.IsMatch((string)result, @"\A[A-F0-9]{64}\z"))
                throw new IOException("Invalid backup digest.");
            return (string)result;
        }

        internal static void Verify(string root, string directory, string instance, Dictionary<string, object> result)
        {
            object value;
            Guid boot;
            if (result.Count != 10
                || !result.TryGetValue("requestId", out value) || !Equals(value, Path.GetFileName(directory))
                || !result.TryGetValue("appBootToken", out value) || !(value is string)
                || !Guid.TryParseExact((string)value, "N", out boot) || boot == Guid.Empty || boot.ToString("N") != (string)value
                || HostFiles.Read(Path.Combine(root, "runtime", "boot.id"), 32) != (string)value)
                throw new IOException("Backup result differs from its owned invocation.");
            string bootText = (string)value;
            var terminal = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(
                HostFiles.Read(Path.Combine(root, "runtime", "supervisor.json"), 4096));
            if (terminal == null
                || !terminal.TryGetValue("schema", out value) || !Equals(value, "pilot-supervisor-1")
                || !terminal.TryGetValue("synthetic", out value) || !Equals(value, true)
                || !terminal.TryGetValue("instanceId", out value) || !Equals(value, instance)
                || !terminal.TryGetValue("bootToken", out value) || !Equals(value, bootText)
                || !terminal.TryGetValue("phase", out value) || (!Equals(value, "stopped") && !Equals(value, "startup_failed"))
                || !terminal.TryGetValue("jobEmpty", out value) || !Equals(value, true))
                throw new IOException("Backup app cleanup differs from its retained receipt.");
            long length;
            if (Hash(Path.Combine(root, "runtime", "supervisor.json"), 4096, out length) != Digest(result, "appCleanupSha256"))
                throw new IOException("Backup cleanup receipt changed.");
            var owner = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(
                HostFiles.Read(Path.Combine(root, "ownership.json"), 65536));
            if (owner == null || !owner.TryGetValue("packageIdentity", out value) || !Equals(value, Digest(result, "packageIdentity")))
                throw new IOException("Backup package differs from enrollment.");
            if (Hash(Path.Combine(directory, "archive", "manifest.json"), 65536, out length) != Digest(result, "manifestSha256"))
                throw new IOException("Backup manifest differs from the child result.");
            if (Hash(Path.Combine(directory, "archive", "data.dump"), 16 * 1024 * 1024, out length) != Digest(result, "archiveSha256")
                || !result.TryGetValue("archiveBytes", out value) || (!(value is int) && !(value is long))
                || Convert.ToInt64(value) != length)
                throw new IOException("Backup archive differs from the child result.");
        }
    }
}
