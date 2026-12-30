using System;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Security.AccessControl;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Text.RegularExpressions;
using Microsoft.Win32.SafeHandles;
using Map = System.Collections.Generic.Dictionary<string, object>;

namespace Companion.BomWriter
{
    // Only the installed service or a paired disposable company can use this entry point.
    // The host enrollment owns the destination, principal, parent and maintenance interval.
    sealed class ProductionEnrollment : IDisposable
    {
        public string Data, Journal, IntentScope, Scope = "existing_bom";
        public bool Routine { get; private set; }
        DateTime start, end;
        FileStream configuration;
        SafeFileHandle company;

        internal static string Hash(Stream stream)
        {
            using (var sha = SHA256.Create())
                return BitConverter.ToString(sha.ComputeHash(stream)).Replace("-", "");
        }
        static string Uuid(Map config, string field)
        {
            Guid value;
            string text = config[field] as string;
            if (!Guid.TryParseExact(text, "D", out value) || value == Guid.Empty || value.ToString("D") != text)
                throw new Guard("invalid_enrollment");
            return text;
        }
        static DateTime Utc(Map config, string field)
        {
            DateTime value;
            if (!DateTime.TryParseExact(config[field] as string, "yyyy-MM-dd'T'HH:mm:ss'Z'", CultureInfo.InvariantCulture,
                DateTimeStyles.AssumeUniversal | DateTimeStyles.AdjustToUniversal, out value))
                throw new Guard("invalid_window");
            return value;
        }
        public void CheckWindow()
        {
            DateTime now = DateTime.UtcNow;
            if (!Routine && (now < start || now >= end)) throw new Guard("maintenance_window_closed");
        }
        public void CheckOperation(string operation, Map request)
        {
            if (request.ContainsKey("convert_master") && Scope != "convert_first_bom")
                throw new Guard("outside_release_scope");
            switch (Scope)
            {
                case "create_part":
                case "edit_part":
                case "edit_part_identity":
                    if (operation == "inspect_master") return;
                    if ((operation == "apply_master" || operation == "recover_master") &&
                        request.ContainsKey("expected") && (request["expected"] == null) == (Scope == "create_part")) return;
                    break;
                case "convert_first_bom":
                    if (operation == "inspect" || operation == "inspect_master") return;
                    if ((operation == "apply" || operation == "recover") && request.ContainsKey("convert_master")) return;
                    break;
                case "new_bom":
                    if (new[] { "create_design", "recover_design", "inspect_design" }.Contains(operation)) return;
                    break;
                default:
                    if (new[] { "apply", "recover", "inspect" }.Contains(operation)) return;
                    break;
            }
            throw new Guard(Scope == "existing_bom" ? "existing_bom_only" : "outside_release_scope");
        }
        static bool SamePath(string a, string b)
        {
            return String.Equals(a, b, StringComparison.OrdinalIgnoreCase);
        }
        static bool IsReleaseService(string sid)
        {
            foreach (string name in new[] { @"NT SERVICE\PCMRPCompanionBomRelease", @"NT SERVICE\PCMRPCompanion" })
                try { if (new NTAccount(name).Translate(typeof(SecurityIdentifier)).Value == sid) return true; }
                catch (IdentityNotMappedException) { }
            return false;
        }
        static void ProtectedByAdmin(string path, bool directory, string journalWriter = null)
        {
            FileSystemSecurity acl = directory ? (FileSystemSecurity)Directory.GetAccessControl(path) : File.GetAccessControl(path);
            var owner = acl.GetOwner(typeof(SecurityIdentifier)).Value;
            if (owner != "S-1-5-18" && owner != "S-1-5-32-544") throw new Guard("untrusted_enrollment_acl");
            var raw = new RawSecurityDescriptor(acl.GetSecurityDescriptorBinaryForm(), 0);
            if (raw.DiscretionaryAcl == null || !acl.AreAccessRulesCanonical)
                throw new Guard("untrusted_enrollment_acl");
            const FileSystemRights write = FileSystemRights.Write | FileSystemRights.Delete |
                FileSystemRights.DeleteSubdirectoriesAndFiles | FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership;
            foreach (FileSystemAccessRule rule in acl.GetAccessRules(true, true, typeof(SecurityIdentifier)))
                if (rule.AccessControlType == AccessControlType.Allow && (rule.FileSystemRights & write) != 0 &&
                    rule.IdentityReference.Value != "S-1-5-18" && rule.IdentityReference.Value != "S-1-5-32-544" &&
                    (rule.IdentityReference.Value != journalWriter || (rule.FileSystemRights &
                        (FileSystemRights.ChangePermissions | FileSystemRights.TakeOwnership)) != 0))
                    throw new Guard("untrusted_enrollment_acl");
        }
        public static ProductionEnrollment Open(Map request, string parent)
        {
            var result = new ProductionEnrollment();
            try { result.Load(request, parent); return result; }
            catch { result.Dispose(); throw; }
        }
        void Load(Map request, string parent)
        {
            string exe = FileGuards.SafePath(typeof(ProductionEnrollment).Assembly.Location);
            string binary = Path.GetDirectoryName(exe), backend = Path.GetDirectoryName(binary);
            if (!SamePath(Path.GetFileName(binary), "bom-writer") || !SamePath(Path.GetFileName(exe), "Pcmrp.BomWriter.exe"))
                throw new Guard("untrusted_installation");
            string serviceRoot = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData), "PCMRPCompanionService");
            bool installed = SamePath(backend, Path.Combine(serviceRoot, "backend"));
            string fixture = Path.GetDirectoryName(backend);
            string runs = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                @"PCMRPCompanion\Rehearsals\engineering-bom-970p\direct-writer-qualification\runs");
            Guid run;
            if (!installed && !(SamePath(Path.GetDirectoryName(fixture), runs) &&
                Guid.TryParseExact(Path.GetFileName(fixture), "N", out run) && SamePath(Path.GetFileName(backend), "backend")))
                throw new Guard("untrusted_installation");
            string file = FileGuards.SafePath(Path.Combine(backend, "bom-release-production.json"));
            string provider = FileGuards.SafePath(Path.Combine(binary, "vfpoledb.dll"));
            if (installed)
            {
                foreach (string dir in new[] {serviceRoot, backend, binary}) ProtectedByAdmin(dir, true);
                foreach (string path in new[] {exe, provider, file}) ProtectedByAdmin(path, false);
            }
            configuration = FileGuards.ReadSingleFile(file);
            if (configuration.Length < 2 || configuration.Length > 4096) throw new Guard("invalid_enrollment");
            object digest;
            if (!request.TryGetValue("enrollment_sha256", out digest) || (digest as string) != Hash(configuration))
                throw new Guard("enrollment_changed");
            request.Remove("enrollment_sha256");
            configuration.Position = 0;
            string json;
            using (var reader = new StreamReader(configuration, new UTF8Encoding(false, true), true, 4096, true))
                json = reader.ReadToEnd();
            var config = Model.Obj(Model.Json.DeserializeObject(json));
            // The enrollment is a flat object of strings. JavaScriptSerializer normally
            // accepts duplicate properties, which must not select different native settings.
            if (Regex.Matches(json, @"""(?:\\.|[^""\\])*""\s*:").Count != config.Count)
                throw new Guard("invalid_enrollment");
            Routine = config["schema"] as string == "companion-bom-routine-production-1";
            if (Routine)
            {
                Model.Shape(config, "schema", "instance_id", "source_instance_id", "target_id", "writer_sha256",
                    "data_path", "data_identity", "service_sid", "release_scope", "company_label");
                if (config["release_scope"] as string != "existing_bom") throw new Guard("invalid_enrollment");
            }
            else
            {
                if (config["schema"] as string == "companion-ecn-release-production-1")
                {
                    Scope = config["release_scope"] as string;
                    if (!new[] { "first_bom", "new_bom", "create_part", "edit_part", "edit_part_identity", "convert_first_bom" }.Contains(Scope))
                        throw new Guard("invalid_enrollment");
                    config.Remove("release_scope");
                }
                else if (config["schema"] as string != "companion-bom-release-production-1")
                    throw new Guard("invalid_enrollment");
                Model.Shape(config, "schema", "instance_id", "source_instance_id", "target_id", "writer_sha256",
                    "data_path", "data_identity", "service_sid", "window_start_utc", "window_end_utc", "allowed_parent", "company_label");
                if (parent != config["allowed_parent"] as string) throw new Guard("parent_outside_window");
                start = Utc(config, "window_start_utc");
                end = Utc(config, "window_end_utc");
                if (end <= start || end - start > TimeSpan.FromHours(4)) throw new Guard("invalid_window");
                CheckWindow();
            }
            string target = Uuid(config, "target_id"), service = Uuid(config, "instance_id"), source = Uuid(config, "source_instance_id");
            if (new[] {target, service, source}.Distinct().Count() != 3 || String.IsNullOrWhiteSpace(config["company_label"] as string))
                throw new Guard("invalid_enrollment");
            using (var token = WindowsIdentity.GetCurrent())
            {
                string sid = token.User.Value;
                if (sid != config["service_sid"] as string || (installed && !IsReleaseService(sid)))
                    throw new Guard("wrong_writer_identity");
            }
            using (var f = FileGuards.ReadSingleFile(exe))
                if (Hash(f) != config["writer_sha256"] as string) throw new Guard("writer_changed");
            using (var f = FileGuards.ReadSingleFile(provider))
                if (Hash(f) != "6C246C39A0DE062C6E238B788B050B226B8B1E03EDFD834C9010F3A1E5727BD5") throw new Guard("provider_changed");
            string configured = config["data_path"] as string;
            if (!installed && !SamePath(configured, Path.Combine(fixture, "data"))) throw new Guard("untrusted_target");
            Data = FileGuards.SafePath(configured);
            if (!String.Equals(new DriveInfo(Path.GetPathRoot(Data)).DriveFormat, "NTFS", StringComparison.OrdinalIgnoreCase))
                throw new Guard("untrusted_company_volume");
            Journal = FileGuards.SafePath(Path.Combine(backend, "bom-writer-journal"));
            if (installed) ProtectedByAdmin(Journal, true, config["service_sid"] as string);
            FileGuards.Separate(Data, backend);
            FileGuards.Separate(Data, Journal);
            string identity = config["data_identity"] as string;
            company = FileGuards.PinDirectory(Data, identity);
            IntentScope = String.Join("|", service, source, target, identity);
            if (Scope != "existing_bom") IntentScope += "|" + Scope;
        }
        public void Dispose()
        {
            if (company != null) company.Dispose();
            if (configuration != null) configuration.Dispose();
        }
    }
}
