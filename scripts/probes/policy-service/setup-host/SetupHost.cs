using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using Pcmrp.BridgeHost;

namespace Pcmrp.PilotSetup
{
    // The caller verifies stopped service identities, protects inputs and owns
    // database lifetime. This helper owns only one fixed preparation command.
    internal static class Program
    {
        private static string Identity(string path)
        {
            string value = HostFiles.Read(path, 36);
            Guid parsed;
            if (!Guid.TryParseExact(value, "D", out parsed) || parsed == Guid.Empty || parsed.ToString("D") != value)
                throw new IOException("Invalid cluster identity.");
            return value;
        }

        private static Dictionary<string, object> Record(string path, string schema, string instance, string identityKey)
        {
            var result = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(HostFiles.Read(path, 16384));
            object actual, kind;
            if (result == null || !result.TryGetValue("schema", out kind) || !Equals(kind, schema)
                || !result.TryGetValue(identityKey, out actual) || !Equals(actual, instance))
                throw new IOException("Preparation result differs from enrollment.");
            return result;
        }

        private static void Synthetic(Dictionary<string, object> result)
        {
            object value;
            if (!result.TryGetValue("synthetic", out value) || !(value is bool) || !(bool)value)
                throw new IOException("Preparation result is not synthetic.");
        }

        private static string Digest(string path)
        {
            using (var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read))
            using (var hash = SHA256.Create())
                return BitConverter.ToString(hash.ComputeHash(input)).Replace("-", "");
        }

        private static string VerifyOperation(string root, string operation, string directory, string instance,
            PrincipalCommand principal, string administrator, string stockroom)
        {
            string path = Path.Combine(directory, "operation.json");
            if (operation == "Prepare")
            {
                string cluster = Path.Combine(root, "admin", "cluster.complete.json");
                var result = Record(path, "pilot-cluster-prepared-1", instance, "instance_id");
                var retained = Record(cluster, "pilot-cluster-prepared-1", instance, "instance_id");
                Synthetic(result);
                Synthetic(retained);
                if (result.ContainsKey("bootstrapSha256") != (stockroom != null)
                    || retained.ContainsKey("bootstrapSha256") != (stockroom != null)
                    || result.ContainsKey("claimSha256") != (stockroom != null)
                    || retained.ContainsKey("claimSha256") != (stockroom != null))
                    throw new IOException("Unexpected pilot enrollment mode.");
                if (stockroom != null)
                {
                    string actual;
                    string claim = Path.Combine(root, "admin", "prepare.launch");
                    HostFiles.Read(claim, 128);
                    if (PrincipalCommand.ReadPeople(root, instance, out actual) != administrator || actual != stockroom
                        || Digest(path) != Digest(cluster)
                        || !Equals(result["claimSha256"], Digest(claim))
                        || !Equals(result["bootstrapSha256"], Digest(Path.Combine(root, "admin", "bootstrap.json"))))
                        throw new IOException("Prepared people differ from the two-person installation.");
                }
            }
            else if (principal != null)
            {
                var result = Record(path, operation == "ReadPrincipal" ? "pilot-principal-state-1" : "pilot-principal-change-1", instance, "instanceId");
                Synthetic(result);
                principal.Verify(result);
            }
            else if (operation == "ExportBackup")
            {
                var result = Record(path, "pilot-backup-export-1", instance, "instanceId");
                Synthetic(result);
                BackupCommand.Verify(root, directory, instance, result);
            }
            else
            {
                bool recovery = operation == "RecoverReport";
                var result = Record(path, recovery ? "pilot-service-recovery-1" : "pilot-boot-prepared-1", instance, "instanceId");
                string profile = operation == "PrepareDatabaseBoot" ? "database" : "app";
                string runtime = Path.Combine(root, profile == "database" ? "database-runtime" : "runtime");
                object boot, selected, status;
                Guid parsed;
                if (!result.TryGetValue("bootToken", out boot) || !(boot is string)
                    || !Guid.TryParseExact((string)boot, "N", out parsed) || parsed == Guid.Empty || parsed.ToString("N") != (string)boot
                    || HostFiles.Read(Path.Combine(runtime, "boot.id"), 32) != (string)boot)
                    throw new IOException("Preparation result differs from the current boot.");
                if (recovery)
                {
                    if (!result.TryGetValue("status", out status) || (!Equals(status, "reconciled") && !Equals(status, "no-change")))
                        throw new IOException("Report recovery requires further inspection.");
                }
                else
                {
                    Synthetic(result);
                    if (!result.TryGetValue("profile", out selected) || !Equals(selected, profile))
                        throw new IOException("Prepared boot belongs to a different service.");
                }
            }
            return Digest(path);
        }

        private static int Execute(string root, string operation, string request, string allowedSid, string stockroomSid,
            string revision, string role, string enabled)
        {
            HostFiles.Ordinary(root, false);
            string admin = Path.Combine(root, "admin"), temporary = Path.Combine(admin, "temp");
            HostFiles.Ordinary(admin, false); HostFiles.Ordinary(temporary, false);
            bool requested = operation == "Prepare" || operation == "PrepareAppBoot" || operation == "PrepareDatabaseBoot"
                || operation == "RecoverReport" || operation == "ExportBackup" || PrincipalCommand.IsPrincipal(operation);
            Guid invocation;
            if (requested != (request != null) || (requested && (!Guid.TryParseExact(request, "N", out invocation)
                || invocation == Guid.Empty || invocation.ToString("N") != request)))
                throw new ArgumentException("Invalid preparation request identity.");
            if ((operation == "Prepare") != (allowedSid != null)) throw new ArgumentException("Person selection belongs to preparation.");
            if (allowedSid != null) PrincipalCommand.ValidatePerson(allowedSid);
            if (stockroomSid != null)
            {
                if (operation != "Prepare" || stockroomSid == allowedSid)
                    throw new ArgumentException("Stockroom requires a separate person at preparation.");
                PrincipalCommand.ValidatePerson(stockroomSid);
            }
            string identity = operation == "Prepare" ? null : Identity(Path.Combine(admin, "cluster.id"));
            PrincipalCommand principal = null;
            if (PrincipalCommand.IsPrincipal(operation)) principal = new PrincipalCommand(root, operation, identity, revision, role, enabled);
            else if (revision != null || role != null || enabled != null) throw new ArgumentException("Unexpected principal change inputs.");
            string executable, arguments;
            if (operation == "Initialize")
            {
                string data = Path.Combine(root, "database", "data");
                if (File.Exists(data) || Directory.Exists(data)) throw new IOException("Cluster data already exists.");
                HostFiles.Ordinary(Path.Combine(root, "database"), false);
                HostFiles.Ordinary(Path.Combine(admin, "initial-password"), true);
                executable = Path.Combine(root, "postgres", "bin", "initdb.exe");
                arguments = "-D \"" + data + "\" -U pcmrp_pilot_bootstrap -A scram-sha-256 --pwfile \""
                    + Path.Combine(admin, "initial-password") + "\" --encoding=UTF8 --locale=C";
            }
            else if (operation == "Enroll" || requested)
            {
                executable = Path.Combine(root, "enrollment", "PilotBackendEnrollment.exe");
                string mode = operation.StartsWith("Prepare") && operation.EndsWith("Boot") ? "PrepareBoot" : operation;
                arguments = "--mode " + mode + " --root \"" + root + "\"";
                if (mode == "PrepareBoot") arguments += " --profile " + (operation == "PrepareDatabaseBoot" ? "database" : "app");
                if (request != null) arguments += " --request " + request;
                if (allowedSid != null) arguments += " --allowed-sid " + allowedSid;
                if (stockroomSid != null) arguments += " --stockroom-sid " + stockroomSid;
            }
            else throw new ArgumentException("Unknown preparation operation.");
            HostFiles.Ordinary(executable, true);
            string directory = admin, prefix = Path.Combine(admin, operation.ToLowerInvariant());
            if (requested)
            {
                string operations = Path.Combine(admin, "operations");
                HostFiles.Ordinary(operations, false);
                directory = Path.Combine(operations, request);
                if (Directory.Exists(directory) || File.Exists(directory)) throw new IOException("Preparation request already exists.");
                Directory.CreateDirectory(directory);
                HostFiles.Ordinary(directory, false);
                prefix = Path.Combine(directory, "setup");
                temporary = Path.Combine(directory, "temp");
                Directory.CreateDirectory(temporary);
                HostFiles.Ordinary(temporary, false);
            }
            if (File.Exists(prefix + ".result.json")) throw new IOException("Preparation evidence already exists.");
            HostFiles.WriteNew(prefix + ".launch", identity ?? "pilot-cluster-prepare-1");
            if (principal != null) principal.WriteIntent(directory);
            using (var child = new OwnedWorker(executable, arguments, root, temporary))
            {
                // Post-launch budget only; native creation and filesystem I/O
                // are synchronous. Kill-on-owner-loss remains in effect.
                if (!child.StopAndVerify(60000)) throw new IOException("Preparation process cleanup unverified.");
                string operationHash = null;
                bool operationVerified = true;
                if (child.ExitCode == 0 && !child.ForcedStop)
                {
                    if (operation == "Prepare") identity = Identity(Path.Combine(admin, "cluster.id"));
                    if (requested)
                    {
                        try { operationHash = VerifyOperation(root, operation, directory, identity, principal, allowedSid, stockroomSid); }
                        catch (Exception) when (operation == "ExportBackup")
                        {
                            // Artifact verification cannot erase already observed
                            // process cleanup. A null hash never admits the archive.
                            operationVerified = false;
                            Console.Error.WriteLine("Backup verification failed; process cleanup evidence retained.");
                        }
                    }
                    else if (operation == "Enroll")
                        Synthetic(Record(Path.Combine(admin, "backend.complete.json"), "pilot-backend-enrolled-1", identity, "instance_id"));
                }
                var result = new Dictionary<string, object> {
                    {"schema", requested ? "pilot-setup-result-2" : "pilot-setup-result-1"}, {"synthetic", true}, {"instanceId", identity},
                    {"operation", operation}, {"exitCode", child.ExitCode}, {"jobEmpty", true},
                    {"forcedStop", child.ForcedStop}, {"observedAtUtc", DateTime.UtcNow.ToString("o")}
                };
                if (requested) { result.Add("requestId", request); result.Add("operationSha256", operationHash); }
                HostFiles.WriteNew(prefix + ".result.json", new JavaScriptSerializer().Serialize(result));
                return child.ExitCode == 0 && !child.ForcedStop && operationVerified ? 0 : 1;
            }
        }

        private static int Main(string[] args)
        {
            try
            {
                if ((args.Length != 4 && args.Length != 6 && args.Length != 8 && args.Length != 10 && args.Length != 12)
                    || args[0] != "--root" || args[2] != "--operation") return 2;
                if (args.Length >= 6 && args[4] != "--request") return 2;
                bool people = args.Length == 8 || args.Length == 10;
                if (people && args[6] != "--allowed-sid") return 2;
                if (args.Length == 10 && args[8] != "--stockroom-sid") return 2;
                if (args.Length == 12 && (args[6] != "--expected-revision" || args[8] != "--role" || args[10] != "--enabled")) return 2;
                return Execute(args[1], args[3], args.Length >= 6 ? args[5] : null, people ? args[7] : null,
                    args.Length == 10 ? args[9] : null,
                    args.Length == 12 ? args[7] : null, args.Length == 12 ? args[9] : null, args.Length == 12 ? args[11] : null);
            }
            catch (Exception)
            {
                Console.Error.WriteLine("Pilot preparation failed; retain owned inputs and inspect its exact receipt.");
                return 1;
            }
        }
    }
}
