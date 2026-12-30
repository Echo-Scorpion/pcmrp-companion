using System;
using System.Collections.Generic;
using System.IO;
using System.Globalization;
using System.Text.RegularExpressions;

namespace Pcmrp.BridgeHost
{
    // Only these fixed installed profiles exist. No command-line service names,
    // identities, listener addresses or graceful-stop overrides are admitted.
    internal sealed class ServiceDefinition
    {
        private enum Profile { Bridge, Pilot, Database, Companion, CompanionDatabase }
        internal static readonly ServiceDefinition Bridge = new ServiceDefinition(Profile.Bridge,
            "PCMRPBridgeProof", "PCMRP isolated Python bridge proof", "PCMRPPythonBridgeProof",
            "Pcmrp.BridgeService.exe", "service", "BridgePythonWorker.exe", 15000, 5000);
        internal static readonly ServiceDefinition Pilot = new ServiceDefinition(Profile.Pilot,
            "PCMRPPolicyPilot", "PCMRP isolated policy and Report pilot", "PCMRPPolicyPilot",
            "Pcmrp.PilotService.exe", "service", "PilotServiceWorker.exe", 20000, 40000);
        internal static readonly ServiceDefinition Database = new ServiceDefinition(Profile.Database,
            "PCMRPPolicyDatabase", "PCMRP isolated pilot database", "PCMRPPolicyPilot",
            "Pcmrp.PilotDatabase.exe", "database-service", null, 25000, 35000);
        internal static readonly ServiceDefinition Companion = new ServiceDefinition(Profile.Companion,
            "PCMRPCompanion", "PCMRP Companion backend", "PCMRPCompanionService",
            "Pcmrp.CompanionService.exe", "service", "InventoryServiceWorker.exe", 40000, 30000);
        internal static readonly ServiceDefinition CompanionDatabase = new ServiceDefinition(Profile.CompanionDatabase,
            "PCMRPCompanionDatabase", "PCMRP Companion database", "PCMRPCompanionService",
            "Pcmrp.CompanionDatabase.exe", "database-service", null, 25000, 35000);
        internal bool IsPilot { get; private set; }
        internal bool IsCompanion { get; private set; }
        internal bool IsVersioned { get { return IsPilot || IsCompanion; } }
        internal string Name { get; private set; }
        internal string DisplayName { get; private set; }
        internal string DirectoryName { get; private set; }
        internal string ServiceExecutable { get; private set; }
        internal string ServiceDirectory { get; private set; }
        internal string WorkerExecutable { get; private set; }
        // Seven admitted views: helper + calculation process + optional source
        // redirector each, plus the main worker; preserve legacy limits.
        internal uint WorkerProcessLimit { get { return IsCompanion ? 24u : 8u; } }
        internal int StartupMilliseconds { get; private set; }
        internal int GracefulMilliseconds { get; private set; }
        internal string Root { get { return Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), DirectoryName); } }

        private ServiceDefinition(Profile profile, string name, string displayName, string directoryName,
            string serviceExecutable, string serviceDirectory, string workerExecutable, int startup, int graceful)
        {
            IsPilot = profile == Profile.Pilot;
            IsCompanion = profile == Profile.Companion || profile == Profile.CompanionDatabase;
            Name = name; DisplayName = displayName; DirectoryName = directoryName;
            ServiceExecutable = serviceExecutable; ServiceDirectory = serviceDirectory; WorkerExecutable = workerExecutable;
            StartupMilliseconds = startup; GracefulMilliseconds = graceful;
        }

        internal bool Ready(Dictionary<string, object> value, uint processId, string boot, string instance, string source = null)
        {
            if (WorkerExecutable == null) return false; // Database readiness has its own retained process owner.
            if (IsCompanion) return CompanionReady(value, processId, boot, instance, source);
            object process, synthetic, endpoint, audience, certificate;
            if (value == null || value.Count != (IsPilot ? 8 : 6)
                || !value.TryGetValue("process_id", out process) || !(process is int) || (int)process <= 0 || (uint)(int)process != processId
                || !value.TryGetValue("synthetic", out synthetic) || !(synthetic is bool) || !(bool)synthetic
                || !value.TryGetValue("endpoint", out endpoint) || !Equals(endpoint, IsPilot ? "https://127.0.0.1:18446/" : "https://127.0.0.1:18444/")
                || !value.TryGetValue("audience", out audience) || !(audience is string)
                || !value.TryGetValue("certificate_sha256", out certificate) || !(certificate is string)
                || !Regex.IsMatch((string)certificate, @"\A[0-9A-F]{64}\z")) return false;
            if (!IsPilot)
                return value.ContainsKey("jwt_version") && value["jwt_version"] is string
                    && Regex.IsMatch((string)audience, @"\Aurn:pcmrp:python-bridge-proof:[0-9a-f]{32}\z");
            Guid bootId, instanceId;
            return Guid.TryParseExact(boot, "N", out bootId) && bootId != Guid.Empty
                && Guid.TryParseExact(instance, "D", out instanceId) && instanceId != Guid.Empty
                && value.ContainsKey("schema") && Equals(value["schema"], "pilot-runtime-1")
                && value.ContainsKey("boot_id") && Equals(value["boot_id"], bootId.ToString("D"))
                && value.ContainsKey("instance_id") && Equals(value["instance_id"], instance)
                && Equals(audience, "urn:pcmrp:policy:" + instanceId.ToString("N"));
        }

        private static bool CompanionReady(Dictionary<string, object> value, uint processId, string boot, string instance, string source)
        {
            Guid bootId, instanceId, sourceId;
            object process;
            if (value == null || value.Count != 13
                || !Guid.TryParseExact(boot, "N", out bootId) || bootId == Guid.Empty || bootId.ToString("N") != boot
                || !Guid.TryParseExact(instance, "D", out instanceId) || instanceId == Guid.Empty || instanceId.ToString("D") != instance
                || !Guid.TryParseExact(source, "D", out sourceId) || sourceId == Guid.Empty || sourceId.ToString("D") != source
                || !value.TryGetValue("process_id", out process) || !(process is int) || (int)process <= 0 || (uint)(int)process != processId)
                return false;
            var expected = new Dictionary<string, string> {
                { "schema", "companion-runtime-1" }, { "contract", "companion-v1" },
                { "instance_id", instance }, { "source_instance_id", source }, { "boot_id", bootId.ToString("D") },
                { "endpoint", "https://127.0.0.1:18450/" }, { "audience", "urn:pcmrp:companion:" + instanceId.ToString("N") }
            };
            foreach (var item in expected)
            {
                object actual;
                if (!value.TryGetValue(item.Key, out actual) || !Equals(actual, item.Value)) return false;
            }
            string certificate = Text(value, "certificate_sha256"), generation = Text(value, "generation_id"), day = Text(value, "planning_as_of");
            DateTime date;
            return certificate != null && Regex.IsMatch(certificate, @"\A[0-9A-F]{64}\z")
                && generation != null && Regex.IsMatch(generation, @"\A[0-9a-f]{64}\z")
                && Sequence(Text(value, "policy_revision"), false) && Sequence(Text(value, "cursor"), true)
                && day != null && DateTime.TryParseExact(day, "yyyy-MM-dd", CultureInfo.InvariantCulture, DateTimeStyles.None, out date);
        }

        private static string Text(Dictionary<string, object> value, string key)
        { object result; return value.TryGetValue(key, out result) ? result as string : null; }

        private static bool Sequence(string value, bool allowZero)
        {
            long parsed;
            return value != null && Regex.IsMatch(value, allowZero ? @"\A(?:0|[1-9][0-9]{0,18})\z" : @"\A[1-9][0-9]{0,18}\z")
                && Int64.TryParse(value, NumberStyles.None, CultureInfo.InvariantCulture, out parsed);
        }
    }
}
