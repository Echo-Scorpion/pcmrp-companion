using System;
using System.Collections.Generic;
using System.IO;
using System.Globalization;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using Pcmrp.BridgeHost;

namespace Pcmrp.CompanionSetup
{
    // Explicit administrator command owner, never invoked by normal startup.
    // Host orchestration verifies package/ACL/SCM ownership and database state.
    internal static class Program
    {
        private static string Identity(string text, string format)
        {
            Guid value;
            if (!Guid.TryParseExact(text, format, out value) || value == Guid.Empty || value.ToString(format) != text)
                throw new IOException("Invalid installation identity.");
            return text;
        }

        private static string ReadIdentity(string path) { return Identity(HostFiles.Read(path, 36), "D"); }

        private static Dictionary<string, object> Record(string text)
        {
            var value = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(text);
            if (value == null || value.ContainsKey("synthetic")) throw new IOException("Invalid Companion receipt.");
            return value;
        }

        private static void Equal(Dictionary<string, object> value, string key, object expected)
        {
            object actual;
            if (!value.TryGetValue(key, out actual) || !Equals(actual, expected))
                throw new IOException("Installation receipt differs from its enrollment.");
        }

        private static void VerifyPreparation(string root)
        {
            var value = Record(HostFiles.Read(Path.Combine(root, "admin", "cluster.complete.json"), 4096));
            Equal(value, "schema", "companion-cluster-prepared-1");
            Equal(value, "clusterId", ReadIdentity(Path.Combine(root, "admin", "cluster.id")));
            Equal(value, "instanceId", ReadIdentity(Path.Combine(root, "admin", "service.id")));
            Equal(value, "sourceInstanceId", ReadIdentity(Path.Combine(root, "admin", "source-instance.id")));
            Equal(value, "port", 15434); Equal(value, "bootstrapRole", "pcmrp_service_bootstrap");
        }

        private static string FileDigest(string path)
        {
            HostFiles.Ordinary(path, true);
            using (var input = File.OpenRead(path))
            using (var digest = SHA256.Create())
                return BitConverter.ToString(digest.ComputeHash(input)).Replace("-", "").ToLowerInvariant();
        }

        private static void VerifySource(string root, string directory, Dictionary<string, object> value,
            string instance, string source)
        {
            Equal(value, "schema", "companion-source-prepared-1");
            Equal(value, "instanceId", instance); Equal(value, "sourceInstanceId", source);
            Equal(value, "requestId", Path.GetFileName(directory));
            if (HostFiles.Read(Path.Combine(directory, "host.name"), 256) != Environment.MachineName)
                throw new IOException("Native source host identity differs.");
            string input = Path.Combine(root, "admin", "source-capture.json");
            var selected = Record(HostFiles.Read(input, 4096));
            Equal(selected, "schema", "companion-source-capture-1");
            Equal(selected, "instance_id", instance); Equal(selected, "source_instance_id", source);
            Equal(value, "selectionSha256", FileDigest(input));
            Equal(value, "captureId", Identity((string)selected["capture_id"], "N"));
            Equal(value, "readerConfigurationSha256", selected["reader_configuration_sha256"]);
            Equal(value, "receiptSha256", selected["receipt_sha256"]);
            string generation = Path.Combine(directory, "generation");
            var manifest = Record(HostFiles.Read(Path.Combine(generation, "generation.json"), 16384));
            Equal(manifest, "schema", "pcmrp-prepared-source-1");
            Equal(manifest, "backendPublished", false);
            Equal(value, "generationId", FileDigest(Path.Combine(generation, "generation.json")));
            Equal(value, "snapshotSha256", FileDigest(Path.Combine(generation, "snapshot.db")));
            Equal(manifest, "snapshotSha256", value["snapshotSha256"]);
            Equal(value, "capturedAtUtc", manifest["capturedAtUtc"]);
            Equal(value, "receiptSha256", FileDigest(Path.Combine(generation, "capture.json")));
        }

        private static string Verify(string root, string operation, string directory)
        {
            string cluster = ReadIdentity(Path.Combine(root, "admin", "cluster.id"));
            string instance = ReadIdentity(Path.Combine(root, "admin", "service.id"));
            string source = ReadIdentity(Path.Combine(root, "admin", "source-instance.id"));
            if (cluster == instance || ReadIdentity(Path.Combine(root, "database", "instance.id")) != cluster)
                throw new IOException("Cluster enrollment differs.");
            if (operation == "Initialize")
            {
                VerifyPreparation(root);
                if (HostFiles.Read(Path.Combine(root, "database", "data", "PG_VERSION"), 16).Trim() != "17")
                    throw new IOException("Initialized database version differs.");
                return null;
            }
            string text = HostFiles.Read(Path.Combine(directory, "operation.json"), 16384);
            var value = Record(text);
            string profile = operation == "PrepareDatabaseBoot" ? "database" : "app";
            bool boot = operation == "PrepareAppBoot" || operation == "PrepareDatabaseBoot";
            bool reports = operation == "UpgradeReports" || operation == "ReconcileReports";
            if (operation == "InstallUserAccess")
            {
                Equal(value, "schema", "companion-users-schema-2");
                Equal(value, "request_id", Path.GetFileName(directory));
                Equal(value, "instance_id", instance);
                Equal(value, "source_instance_id", source);
                object sqlDigest, installed;
                if (value.Count != 6 || !value.TryGetValue("installed", out installed) || !(installed is bool)
                    || !value.TryGetValue("sql_sha256", out sqlDigest) || !(sqlDigest is string)
                    || !System.Text.RegularExpressions.Regex.IsMatch((string)sqlDigest, "\\A[a-f0-9]{64}\\z"))
                    throw new IOException("Invalid employee access schema receipt.");
            }
            else if (reports)
            {
                string selection = Path.Combine(root, "admin", "report-upgrade.json");
                string selectionDigest = FileDigest(selection);
                var selected = Record(HostFiles.Read(selection, 4096));
                if (selected.Count != 8 || value.Count != 12) throw new IOException("Unexpected Report maintenance fields.");
                Equal(selected, "schema", "companion-report-upgrade-1");
                Equal(selected, "instance_id", instance); Equal(selected, "source_instance_id", source);
                Equal(selected, "cluster_id", cluster);
                Equal(value, "schema", "companion-report-upgraded-1");
                Equal(value, "requestId", Path.GetFileName(directory));
                Equal(value, "instanceId", instance); Equal(value, "sourceInstanceId", source); Equal(value, "clusterId", cluster);
                Equal(value, "commandId", Identity((string)selected["command_id"], "D"));
                Equal(value, "selectionSha256", selectionDigest);
                foreach (string name in new[] { "previous", "next", "manifest" })
                {
                    string expected = (string)selected[name + "_sha256"];
                    if (!System.Text.RegularExpressions.Regex.IsMatch(expected, "\\A[a-f0-9]{64}\\z"))
                        throw new IOException("Invalid Report maintenance digest.");
                    Equal(value, name + "Sha256", expected);
                }
                if (HostFiles.Read(Path.Combine(directory, "selection.sha256"), 64) != selectionDigest
                    || HostFiles.Read(Path.Combine(root, "admin", "report-upgrade.launch"), 64) != selectionDigest
                    || FileDigest(Path.Combine(root, "payload-manifest.json")) != (string)selected["manifest_sha256"])
                    throw new IOException("Report maintenance package or selection changed.");
                string configuration = Path.Combine(root, "backend", "document-worker.json");
                var config = Record(HostFiles.Read(configuration, 4096));
                if (config.Count != 2) throw new IOException("Unexpected Report configuration fields.");
                Equal(config, "schema", "companion-document-worker-1"); Equal(config, "instance_id", instance);
                Equal(value, "documentConfigurationSha256", FileDigest(configuration));
                if (ReadIdentity(Path.Combine(root, "backend", "instance.id")) != instance
                    || ReadIdentity(Path.Combine(root, "backend", "source-instance.id")) != source)
                    throw new IOException("Report backend enrollment differs.");
                DateTimeOffset applied;
                object timestamp;
                if (!value.TryGetValue("appliedAtUtc", out timestamp) || !(timestamp is string)
                    || !((string)timestamp).EndsWith("Z", StringComparison.Ordinal)
                    || !DateTimeOffset.TryParse((string)timestamp, CultureInfo.InvariantCulture, DateTimeStyles.None, out applied))
                    throw new IOException("Invalid Report maintenance receipt timestamp.");
            }
            else if (operation == "PublishLibrary")
            {
                var selected = Record(HostFiles.Read(Path.Combine(root, "admin", "library-publication.json"), 8192));
                var active = Record(HostFiles.Read(Path.Combine(root, "library", "active.json"), 8192));
                Equal(selected, "schema", "companion-library-publish-1");
                Equal(selected, "instance_id", instance);
                Equal(value, "schema", "companion-library-published-1");
                Equal(value, "instanceId", instance);
                Equal(value, "requestId", Path.GetFileName(directory));
                string selectionDigest = FileDigest(Path.Combine(root, "admin", "library-publication.json"));
                Equal(value, "selectionSha256", selectionDigest);
                if (HostFiles.Read(Path.Combine(directory, "selection.sha256"), 64) != selectionDigest)
                    throw new IOException("Library publication input changed.");
                Equal(value, "resourceId", selected["resource_id"]);
                Equal(value, "generationId", selected["generation_id"]);
                Equal(active, "schema", "companion-library-publication-1");
                Equal(active, "instance_id", instance); Equal(active, "resource_id", value["resourceId"]);
                Equal(active, "generation_id", value["generationId"]);
                Equal(active, "publication_id", Guid.ParseExact(Path.GetFileName(directory), "N").ToString("D"));
                if (!(value["generationId"] is string) || !System.Text.RegularExpressions.Regex.IsMatch((string)value["generationId"], "\\A[a-f0-9]{64}\\z"))
                    throw new IOException("Invalid library generation identity.");
                string retained = Path.Combine(root, "library", "generations", (string)value["generationId"], "generation", "generation.json");
                Equal(value, "generationId", FileDigest(retained));
            }
            else if (operation == "PrepareSource")
            {
                VerifySource(root, directory, value, instance, source);
            }
            else
            {
                Equal(value, "schema", boot ? "companion-boot-prepared-1" :
                operation == "Prepare" ? "companion-cluster-prepared-1" :
                operation == "PublishInitial" ? "companion-initial-source-published-1" : "companion-backend-enrolled-1");
                Equal(value, "instanceId", boot && profile == "database" ? cluster : instance);
                if (!boot || profile == "app") Equal(value, "sourceInstanceId", source);
            }
            if (!boot && !reports && operation != "PrepareSource" && operation != "PublishLibrary" && operation != "InstallUserAccess")
            {
                Equal(value, "clusterId", cluster);
                string retained = Path.Combine(root, "admin", operation == "Prepare" ? "cluster.complete.json" :
                    operation == "PublishInitial" ? "initial-source.complete.json" : "backend.complete.json");
                if (text != HostFiles.Read(retained, 16384)) throw new IOException("Retained completion differs.");
                if (operation == "Prepare")
                {
                    Equal(value, "port", 15434); Equal(value, "bootstrapRole", "pcmrp_service_bootstrap");
                }
                else
                {
                    if (ReadIdentity(Path.Combine(root, "backend", "instance.id")) != instance
                        || ReadIdentity(Path.Combine(root, "backend", "source-instance.id")) != source)
                        throw new IOException("Backend enrollment differs.");
                    if (operation == "PublishInitial")
                    {
                        Equal(value, "cursor", "1"); Equal(value, "observationCount", 0);
                        var selection = Record(HostFiles.Read(Path.Combine(root, "admin", "initial-source.json"), 4096));
                        Equal(value, "generationId", selection["generation_id"]);
                        Equal(value, "selectionSha256", HostFiles.Read(Path.Combine(root, "admin", "initial-source.launch"), 64));
                    }
                }
            }
            else if (boot)
            {
                Equal(value, "profile", profile);
                object next, previous;
                if (!value.TryGetValue("bootToken", out next) || !(next is string)
                    || !value.TryGetValue("previousBoot", out previous) || (previous != null && !(previous is string)))
                    throw new IOException("Incomplete boot preparation.");
                Identity((string)next, "N");
                string archive = previous == null ? "initial" : Identity((string)previous, "N");
                string libraryConfiguration = Path.Combine(root, "backend", "library-worker.json");
                if (profile == "app" && File.Exists(libraryConfiguration))
                    Equal(value, "libraryConfigurationSha256", FileDigest(libraryConfiguration).ToLowerInvariant());
                else if (value.ContainsKey("libraryConfigurationSha256"))
                    throw new IOException("Unenrolled library boot binding.");
                string documentConfiguration = Path.Combine(root, "backend", "document-worker.json");
                if (profile == "app" && File.Exists(documentConfiguration))
                    Equal(value, "documentConfigurationSha256", FileDigest(documentConfiguration));
                else if (value.ContainsKey("documentConfigurationSha256"))
                    throw new IOException("Unenrolled Report boot binding.");
                string runtime = profile == "database" ? "database-runtime" : "runtime";
                if (HostFiles.Read(Path.Combine(root, runtime, "boot.id"), 32) != (string)next
                    || HostFiles.Read(Path.Combine(root, "admin", "boots", profile, archive, "complete.json"), 16384) != text)
                    throw new IOException("Current boot or archive differs.");
            }
            using (var digest = SHA256.Create())
                return BitConverter.ToString(digest.ComputeHash(new System.Text.UTF8Encoding(false, true).GetBytes(text))).Replace("-", "");
        }

        private static int Execute(string root, string operation, string request)
        {
            if (operation != "Prepare" && operation != "Initialize" && operation != "Enroll" && operation != "PublishInitial"
                && operation != "PrepareAppBoot" && operation != "PrepareDatabaseBoot" && operation != "PrepareSource" && operation != "PublishLibrary"
                && operation != "UpgradeReports" && operation != "ReconcileReports" && operation != "InstallUserAccess")
                throw new ArgumentException("Unknown Companion installation operation.");
            Identity(request, "N");
            // A trailing separator would escape the closing quote in Windows
            // argv parsing. Admitted roots use one canonical non-root spelling.
            if (root.EndsWith("\\", StringComparison.Ordinal) || root.EndsWith("/", StringComparison.Ordinal))
                throw new IOException("Installation root cannot end with a separator.");
            HostFiles.Ordinary(root, false);
            string admin = Path.Combine(root, "admin"), operations = Path.Combine(admin, "operations");
            HostFiles.Ordinary(admin, false); HostFiles.Ordinary(operations, false);
            string executable, arguments, temporary = null;
            if (operation == "Initialize")
            {
                string cluster = ReadIdentity(Path.Combine(admin, "cluster.id"));
                VerifyPreparation(root);
                if (ReadIdentity(Path.Combine(root, "database", "instance.id")) != cluster)
                    throw new IOException("Cluster identity differs.");
                string data = Path.Combine(root, "database", "data");
                HostFiles.Ordinary(Path.Combine(root, "database"), false);
                if (File.Exists(data) || Directory.Exists(data) || File.Exists(Path.Combine(admin, "initialize.launch")))
                    throw new IOException("Cluster initialization already attempted.");
                // initdb drops its Administrators SID. Only this directory has
                // the setup user's bounded temporary Modify grant.
                temporary = Path.Combine(admin, "temp");
                HostFiles.Ordinary(temporary, false);
                using (var entries = Directory.EnumerateFileSystemEntries(temporary).GetEnumerator())
                    if (entries.MoveNext()) throw new IOException("Initialization temporary files already exist.");
                string password = Path.Combine(admin, "initial-password");
                string secret = HostFiles.Read(password, 256);
                if (secret.Length < 32 || secret.IndexOfAny(new char[] {'\r', '\n', '\0'}) >= 0)
                    throw new IOException("Invalid initialization input.");
                executable = Path.Combine(root, "postgres", "bin", "initdb.exe");
                arguments = "-D \"" + data + "\" -U pcmrp_service_bootstrap -A scram-sha-256 --pwfile \""
                    + password + "\" --encoding=UTF8 --locale=C";
            }
            else
            {
                executable = Path.Combine(root, "enrollment", "CompanionEnrollment.exe");
                arguments = "--mode " + operation + " --root \"" + root + "\" --request " + request;
            }
            HostFiles.Ordinary(executable, true);
            string directory = Path.Combine(operations, request);
            if (Directory.Exists(directory) || File.Exists(directory)) throw new IOException("Installation request already exists.");
            Directory.CreateDirectory(directory);
            HostFiles.Ordinary(directory, false);
            // The create-only claim rejects a concurrent caller before launch.
            HostFiles.WriteNew(Path.Combine(directory, "setup.launch"), "companion-setup-1");
            if (operation == "PrepareSource")
                HostFiles.WriteNew(Path.Combine(directory, "host.name"), Environment.MachineName);
            if (operation == "PublishLibrary")
                HostFiles.WriteNew(Path.Combine(directory, "selection.sha256"), FileDigest(Path.Combine(admin, "library-publication.json")));
            if (operation == "UpgradeReports" || operation == "ReconcileReports")
                HostFiles.WriteNew(Path.Combine(directory, "selection.sha256"), FileDigest(Path.Combine(admin, "report-upgrade.json")));
            if (temporary == null)
            {
                temporary = Path.Combine(directory, "temp");
                Directory.CreateDirectory(temporary);
            }
            if (operation == "Initialize") HostFiles.WriteNew(Path.Combine(admin, "initialize.launch"), request);
            using (var child = new OwnedWorker(executable, arguments, root, temporary))
            {
                // Post-creation budget; native process creation remains synchronous.
                if (!child.StopAndVerify(60000)) throw new IOException("Installation child cleanup unverified.");
                bool verified = false;
                string hash = null;
                if (child.ExitCode == 0 && !child.ForcedStop)
                {
                    try { hash = Verify(root, operation, directory); verified = true; }
                    catch (Exception) { Console.Error.WriteLine("Installation result refused; child cleanup evidence retained."); }
                }
                var receipt = new Dictionary<string, object> {
                    {"schema", "companion-setup-result-1"}, {"requestId", request}, {"operation", operation},
                    {"exitCode", child.ExitCode}, {"jobEmpty", true}, {"forcedStop", child.ForcedStop},
                    {"operationVerified", verified}, {"operationSha256", hash}, {"observedAtUtc", DateTime.UtcNow.ToString("o")}
                };
                HostFiles.WriteNew(Path.Combine(directory, "setup.result.json"), new JavaScriptSerializer().Serialize(receipt));
                return verified ? 0 : 1;
            }
        }

        private static int Main(string[] args)
        {
            try
            {
                if (args.Length != 6 || args[0] != "--root" || args[2] != "--operation" || args[4] != "--request") return 2;
                return Execute(args[1], args[3], args[5]);
            }
            catch (Exception)
            {
                Console.Error.WriteLine("Companion setup failed; retain the request and inspect its protected receipt.");
                return 1;
            }
        }
    }
}
