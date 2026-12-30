using System;
using System.Collections.Generic;
using System.Data.OleDb;
using System.IO;
using System.Linq;
using System.Text;
using Map = System.Collections.Generic.Dictionary<string, object>;

namespace Companion.BomWriter
{
    static class Program
    {
        // Each process handles one operation. After touching its durable journal,
        // an unclassified failure must keep that operation available for recovery.
        static bool journalAccessed;
        static string Input()
        {
            using (var input = Console.OpenStandardInput())
            using (var bytes = new MemoryStream())
            {
                var chunk = new byte[8192];
                int n;
                while ((n = input.Read(chunk, 0, chunk.Length)) != 0)
                {
                    if (bytes.Length + n > 4 * 1024 * 1024)
                        throw new Guard("request_too_large");
                    bytes.Write(chunk, 0, n);
                }
                return new UTF8Encoding(false, true).GetString(bytes.ToArray());
            }
        }
        internal static void Record(string path, string content)
        {
            journalAccessed = true;
            if (File.Exists(path))
            {
                if (!String.Equals(File.ReadAllText(FileGuards.SafePath(path)), content, StringComparison.Ordinal))
                    throw new Guard("changed_operation", "conflict");
                return;
            }
            // Stay on the journal volume and fit anywhere the final receipt fits.
            string temp = Path.Combine(Path.GetDirectoryName(path), Guid.NewGuid().ToString("N") + ".new");
            byte[] bytes = Encoding.ASCII.GetBytes(content);
            using (var f = new FileStream(temp, FileMode.CreateNew, FileAccess.Write, FileShare.None, 4096, FileOptions.WriteThrough))
            {
                f.Write(bytes, 0, bytes.Length);
                f.Flush(true);
            }
            File.Move(temp, path);
        }
        internal static Map Reply(string state, string id, string code = null, Map observed = null)
        {
            var d = new Map { { "operation_id", id }, { "status", state } };
            if (code != null)
                d["code"] = code;
            if (observed != null)
                d["observed"] = observed;
            return d;
        }
        static void PracticeDirectories(string[] args, out string data, out string journal)
        {
            if (args.Length != 4 || args[0] != "--data" || args[2] != "--journal")
                throw new Guard("invalid_configuration");
            data = FileGuards.SafePath(args[1]);
            journal = FileGuards.SafePath(args[3]);
#if COMPANION_DETACHED_PREVIEW
            string preview = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                @"PCMRPCompanion\Rehearsals\Companion-Preview\Home\PCMRPCompanion\Rehearsals\engineering-bom-970p");
            string enrollment = Path.Combine(preview, @"walkthrough\backend");
            if (!String.Equals(data, Path.Combine(preview, "UTEM-Practice"), StringComparison.OrdinalIgnoreCase) ||
                !String.Equals(journal, Path.Combine(enrollment, "bom-writer-journal"), StringComparison.OrdinalIgnoreCase) ||
                !String.Equals(AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'),
                               Path.Combine(enrollment, "bom-writer"), StringComparison.OrdinalIgnoreCase))
                throw new Guard("untrusted_preview");
#else
            string rehearsal = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                @"PCMRPCompanion\Rehearsals\engineering-bom-970p");
            var targets = new[] { Path.Combine(rehearsal, "UTEM-Practice"), Path.Combine(rehearsal, @"direct-writer-qualification\data") };
            // Each automated qualification run has a new local scratch company. A normal
            // enrolled practice worker always selects its fixed UTEM-Practice target.
            string proof = Path.GetDirectoryName(data);
            Guid fixtureId;
            bool isolatedFixture = Path.GetFileName(data) == "data" &&
                Guid.TryParseExact(Path.GetFileName(proof), "N", out fixtureId) &&
                String.Equals(Path.GetDirectoryName(proof), Path.Combine(rehearsal, @"direct-writer-qualification\runs"),
                              StringComparison.OrdinalIgnoreCase);
            if (!targets.Contains(data, StringComparer.OrdinalIgnoreCase) && !isolatedFixture)
                throw new Guard("untrusted_target");
            string binaryDirectory = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            string enrolledJournal = Path.Combine(Path.GetDirectoryName(binaryDirectory), "bom-writer-journal");
            bool qualifiedJournal = journal.StartsWith(rehearsal + "\\", StringComparison.OrdinalIgnoreCase) ||
                (String.Equals(Path.GetFileName(binaryDirectory), "bom-writer", StringComparison.OrdinalIgnoreCase) &&
                 String.Equals(journal, enrolledJournal, StringComparison.OrdinalIgnoreCase));
            string journalPrefix = journal + "\\";
            if (!qualifiedJournal || journalPrefix.StartsWith(data + "\\", StringComparison.OrdinalIgnoreCase) ||
                targets.Any(target => journalPrefix.StartsWith(target + "\\", StringComparison.OrdinalIgnoreCase)))
                throw new Guard("untrusted_journal");
#endif
            FileGuards.Separate(data, journal);
        }
        static Map Run(string[] args, Map req, ref string id)
        {
            string op = Convert.ToString(req["operation"]);
            Guid guid;
            if (!Guid.TryParseExact(req["operation_id"] as string, "D", out guid))
                throw new Guard("invalid_id");
            id = guid.ToString("D");
            string parent = Model.Txt(req["parent"], 31);
            if (String.IsNullOrWhiteSpace(parent) || parent != parent.Trim().ToUpperInvariant())
                throw new Guard("invalid_parent");
            bool production = args.Length == 1 && args[0] == "--production-existing";
            if (production && DesignSet.Handles(op)) throw new Guard("practice_only");
#if COMPANION_DETACHED_PREVIEW
            if (production) throw new Guard("untrusted_preview");
#endif
            using (var enrollment = production ? ProductionEnrollment.Open(req, parent) : null)
            {
                string data, journal;
                if (production)
                {
                    data = enrollment.Data;
                    journal = enrollment.Journal;
                    if (op == "probe")
                    {
                        Model.Shape(req, "operation", "operation_id", "parent");
                        return Reply("available", id);
                    }
                    enrollment.CheckOperation(op, req);
                }
                else PracticeDirectories(args, out data, out journal);
                return Release(req, id, op, parent, data, journal, enrollment);
            }
        }
        static Map Release(Map req, string id, string op, string parent, string data, string journal, ProductionEnrollment enrollment)
        {
            bool copy = DesignSet.Handles(op);
            if (copy)
            {
                if (enrollment != null) throw new Guard("practice_only");
                DesignSet.RequireDestination(req, op, journal);
                if (op == "probe_design_set") return Reply("available", id);
            }
            bool design = op == "create_design" || op == "recover_design" || op == "inspect_design";
            bool master = op == "inspect_master" || op == "apply_master" || op == "recover_master";
            bool convert = req.ContainsKey("convert_master");
            bool inspect = op == "inspect" || op == "inspect_design" || op == "inspect_master";
            if (copy)
                Model.Shape(req, "operation", "operation_id", "parent", "target_id", "proposal_id", "submission_id",
                            "content_hash", "masters", "sources", "branches");
            else if (inspect)
                Model.Shape(req, "operation", "operation_id", "parent");
            else
            {
                if (!design && !master && op != "apply" && op != "recover")
                    throw new Guard("invalid_operation");
                if (design) Model.Shape(req, "operation", "operation_id", "parent", "expected", "desired", "new_master");
                else if (convert && !master) Model.Shape(req, "operation", "operation_id", "parent", "expected", "desired", "convert_master");
                else Model.Shape(req, "operation", "operation_id", "parent", "expected", "desired");
            }
            FileGuards.Qualify(data);
            if (enrollment != null || design || master || convert || copy) FileGuards.CheckDesignMaster(data);
            var lockFile = FileGuards.SafePath(Path.Combine(journal, "writer.lock"));
            FileStream intentLock;
            try
            {
                intentLock = new FileStream(lockFile, FileMode.OpenOrCreate, FileAccess.Write, FileShare.None);
            }
            catch (IOException) { throw new Guard("writer_busy", "busy"); }
            using (intentLock)
            // This exact 9.70 practice copy retains two retired 2006/2007 index files. Keep their
            // bytes protected throughout the operation. The live native BOM uses structural CDX.
            using (FileGuards.PreserveLegacyIndex(data, "BOMPROOT.IDX", "C1DDA25FB905D9380637F8B621770DE40DFC444862A51A4B8248E159E0B5C1C1"))
            using (FileGuards.PreserveLegacyIndex(data, "RTMPLATE.IDX", "D99B93363F318052B580B78842620887720DC7CC2527D6A8B1C362D35923CD52"))
            using (var db = new NativeSession(data, design || master || convert || copy, enrollment, copy))
            {
                if (copy) return NewDesign.WithMasterIndexes(data, () => DesignSet.Release(req, db, data, journal, parent, id, op));
                if (master) return NewDesign.WithMasterIndexes(data, () => PartMaster.Release(req, db, data, journal, parent, id, op, enrollment));
                if (design) return NewDesign.WithMasterIndexes(data, () => NewDesign.Release(req, db, data, journal, parent, id, op, enrollment));
                if (convert) return NewDesign.WithMasterIndexes(data, () => WriteBom(req, db, data, journal, parent, id, op, enrollment, true));
                return WriteBom(req, db, data, journal, parent, id, op, enrollment, false);
            }
        }
        static Map WriteBom(Map req, NativeSession db, string data, string journal, string parent, string id, string op, ProductionEnrollment enrollment, bool convert)
        {
            var actual = db.Inspect(parent);
            bool routine = enrollment != null && enrollment.Routine;
            if (routine) db.VerifyDesignMaster(parent);
            if (enrollment != null && enrollment.Scope == "existing_bom" && Model.Rows(actual).Length == 0)
                throw new Guard("existing_bom_only");
            if (op == "inspect")
            {
                db.VerifyIndexes(parent);
                return Reply("observed", id, null, actual);
            }
            var before = Model.State(Model.Obj(req["expected"]), parent, true);
            var after = Model.State(Model.Obj(req["desired"]), parent, false);
            if (enrollment != null && (Model.Rows(after).Length == 0 || (enrollment.Scope == "first_bom" && (string)before["kind"] != "A") ||
                ((Model.Rows(before).Length == 0) != (enrollment.Scope == "first_bom" || convert))))
                throw new Guard(enrollment.Scope == "existing_bom" ? "existing_bom_only" : "outside_release_scope");
            Model.Prepare(before, after, id);
            var target = Model.WithParent(before, after);
            Map masterBefore = null, masterAfter = null, masterActual = null;
            if (convert)
            {
                masterBefore = PartMaster.Fields(req["convert_master"]);
                if ((string)masterBefore["kind"] != "P" || (string)before["kind"] != "P" ||
                    Model.Rows(before).Length != 0 || Model.Rows(after).Length == 0 ||
                    Model.Rows(after).Any(r => (string)r["PARTNO"] == parent)) throw new Guard("invalid_first_assembly");
                masterAfter = new Map(masterBefore);
                masterAfter["kind"] = target["kind"] = "A";
                masterActual = db.InspectMaster(parent);
                db.VerifyDesignMaster(parent);
            }
            string hash = Model.Digest(Model.Json.Serialize(new object[] { data.ToUpperInvariant(), parent, before, target }));
            if (convert) hash = Model.Digest(hash + "|" + Model.Json.Serialize(masterBefore));
            if (enrollment != null)
                hash = Model.Digest(enrollment.IntentScope + "|" + hash);
            string receipt = FileGuards.SafePath(Path.Combine(journal, id + ".intent")), done = FileGuards.SafePath(Path.Combine(journal, id + ".committed"));
            bool started = File.Exists(receipt), committed = File.Exists(done);
            if (started)
                Record(receipt, hash);
            if (committed)
            {
                if (!started)
                    throw new Guard("missing_intent", "recovery_required");
                Record(done, hash);
            }
            if (started && Model.Equal(actual, target) && (!convert || Model.Equal(masterActual, masterAfter)))
            {
                db.VerifyIndexes(parent);
                Record(done, hash);
                return Reply("already_applied", id, null, actual);
            }
            if (committed || !Model.Equal(actual, before) || (convert && !Model.Equal(masterActual, masterBefore)))
                return Reply(started ? "recovery_required" : "conflict", id, "native_state_changed");
            db.VerifyIndexes(parent);
            if (op == "recover")
                return Reply("observed", id, started ? "rolled_back" : "not_started", actual);
            db.CheckParts(Model.Rows(before), Model.Rows(after), routine);
            if (enrollment != null) enrollment.CheckWindow();
            Record(receipt, hash);
            if (convert) db.EditMaster(parent, masterBefore, masterAfter);
            db.Write(parent, before, after);
            if (convert)
            {
                if (!Model.Equal(db.InspectMaster(parent), masterAfter)) throw new Guard("master_readback_mismatch", "recovery_required");
                db.VerifyDesignMaster(parent);
            }
            if (!Model.Equal(db.Inspect(parent), target))
                throw new Guard("native_readback_mismatch", "recovery_required");
            db.VerifyIndexes(parent);
            if (enrollment != null) enrollment.CheckWindow();
            db.Commit();
            Record(done, hash);
            return Reply("applied", id, null, target);
        }
        static int Main(string[] args)
        {
            string opId = null;
            Map result;
            try
            {
                result = Run(args, Model.Obj(Model.Json.DeserializeObject(Input())), ref opId);
            }
            catch (Guard exc) { result = Reply(journalAccessed && exc.Status == "rejected" ? "recovery_required" : exc.Status, opId, exc.Message); }
            catch (OleDbException) { result = Reply("recovery_required", opId, "provider_error"); }
            catch (IOException exc)
            {
                // An exclusive native user can already deny the DBF header read before VFPOLEDB opens.
                int code = exc.HResult & 0xffff;
                result = !journalAccessed && (code == 32 || code == 33) ? Reply("busy", opId, "native_lock")
                    : Reply("recovery_required", opId, "file_error");
            }
            catch (UnauthorizedAccessException) { result = Reply(journalAccessed ? "recovery_required" : "rejected", opId, "access_denied"); }
            catch (Exception) { result = journalAccessed ? Reply("recovery_required", opId, "native_completion_uncertain")
                : Reply("rejected", opId, "malformed_or_unsupported_operation"); }
            Console.OutputEncoding = new UTF8Encoding(false);
            Console.WriteLine(Model.Json.Serialize(result));
            return 0;
        }
    }
}
