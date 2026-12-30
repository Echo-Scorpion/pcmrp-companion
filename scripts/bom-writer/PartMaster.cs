using System;
using System.IO;
using System.Linq;
using Map = System.Collections.Generic.Dictionary<string, object>;

namespace Companion.BomWriter
{
    sealed partial class NativeSession
    {
        public void EditMaster(string parent, Map before, Map desired)
        {
            // Update changed engineering fields only. Historic quantities and costs keep their native values.
            var columns = new Map { { "description", "descript" }, { "unit", "unit" },
                { "kind", "part_assy" }, { "location", "locate" } };
            var changes = columns.Where(c => !Equals(before[c.Key], desired[c.Key]))
                .Select(c => c.Value + " WITH " + FoxLiteral((string)desired[c.Key])).ToArray();
            if (changes.Length == 0) return;
            if (!Convert.ToBoolean(Script("SELECT partmast\nSET ORDER TO 0\nLOCATE FOR UPPER(ALLTRIM(PARTNO))==" +
                FoxLiteral(parent) + "\nIF !FOUND()\nRETURN .F.\nENDIF\nREPLACE " + String.Join(",", changes) +
                "\nRETURN .T."))) throw new Guard("missing_master", "conflict");
        }
    }

    static class PartMaster
    {
        internal static Map Fields(object value)
        {
            var row = Model.Obj(value);
            Model.Shape(row, "description", "unit", "kind", "location");
            var result = new Map { { "description", Model.Txt(row["description"], 90) }, { "unit", Model.Txt(row["unit"], 6) },
                { "kind", Model.Txt(row["kind"], 1) }, { "location", Model.Txt(row["location"], 6) } };
            if (!new[] { "P", "A" }.Contains((string)result["kind"]) ||
                result.Values.Cast<string>().Any(s => s.Any(Char.IsControl) || s.EndsWith(" ")))
                throw new Guard("invalid_master_fields");
            return result;
        }

        public static Map Release(Map request, NativeSession db, string data, string journal, string parent,
            string id, string operation, ProductionEnrollment enrollment)
        {
            var actual = db.InspectMaster(parent);
            db.VerifyDesignMaster(parent);
            if (operation == "inspect_master") return Program.Reply("observed", id, null, actual);

            bool creating = request["expected"] == null;
            var before = creating ? new Map { { "missing", true } } : Fields(request["expected"]);
            var after = Fields(request["desired"]);
            bool identityChange = !creating && (!Equals(before["kind"], after["kind"]) || !Equals(before["unit"], after["unit"]));
            if (enrollment != null && (enrollment.Scope == "edit_part_identity") != identityChange)
                throw new Guard("outside_release_scope");
            if (String.IsNullOrWhiteSpace((string)after["description"])) throw new Guard("invalid_description");
            var hash = Model.Digest(Model.Json.Serialize(new object[] { "part-master", data.ToUpperInvariant(),
                enrollment == null ? "" : enrollment.IntentScope, parent, before, after }));
            var intent = FileGuards.SafePath(Path.Combine(journal, id + ".intent"));
            var done = FileGuards.SafePath(Path.Combine(journal, id + ".committed"));
            bool started = File.Exists(intent), committed = File.Exists(done);
            if (started) Program.Record(intent, hash);
            if (committed)
            {
                if (!started) throw new Guard("missing_intent", "recovery_required");
                Program.Record(done, hash);
            }
            if (started && Model.Equal(actual, after))
            {
                Program.Record(done, hash);
                return Program.Reply("already_applied", id, null, actual);
            }
            if (committed || !Model.Equal(actual, before))
                return Program.Reply(started ? "recovery_required" : "conflict", id, "native_state_changed");
            if (operation == "recover_master")
                return Program.Reply("observed", id, started ? "rolled_back" : "not_started", actual);
            if (enrollment != null) enrollment.CheckWindow();
            Program.Record(intent, hash);
            if (creating) db.CreateMaster(parent, after);
            else if (!Model.Equal(before, after)) db.EditMaster(parent, before, after);
            if (!Model.Equal(after, db.InspectMaster(parent))) throw new Guard("master_readback_mismatch", "recovery_required");
            db.VerifyDesignMaster(parent);
            if (enrollment != null) enrollment.CheckWindow();
            db.Commit();
            Program.Record(done, hash);
            return Program.Reply("applied", id, null, after);
        }
    }
}
