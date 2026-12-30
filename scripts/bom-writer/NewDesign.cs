using System;
using System.Collections.Generic;
using System.Data.OleDb;
using System.IO;
using System.Linq;
using Map = System.Collections.Generic.Dictionary<string, object>;

namespace Companion.BomWriter
{
    // Use native blank master defaults. Engineering identity fields are the only
    // data supplied by a create operation.
    sealed partial class NativeSession
    {
        public Map InspectMaster(string parent)
        {
            Script("SET DELETED OFF\nRETURN .T.");
            List<Map> all;
            try { all = Query("SELECT partno FROM partmast WHERE UPPER(ALLTRIM(partno))==?", parent); }
            finally { Script("SET DELETED ON\nRETURN .T."); }
            if (all.Count == 0)
            {
                if (Query("SELECT bomno FROM bom WHERE UPPER(ALLTRIM(bomno))==?", parent).Count != 0 ||
                    Query("SELECT bomno FROM rtmplate WHERE UPPER(ALLTRIM(bomno))==?", parent).Count != 0)
                    throw new Guard("orphan_design", "conflict");
                return new Map { { "missing", true } };
            }
            if (all.Count != 1)
                throw new Guard("part_number_exists", "conflict");
            var identity = Query("SELECT descript,unit,part_assy,locate FROM partmast WHERE UPPER(ALLTRIM(partno))==?", parent);
            if (identity.Count != 1) throw new Guard("part_number_exists", "conflict");
            var row = identity[0];
            return new Map { { "description", row["DESCRIPT"] }, { "unit", row["UNIT"] },
                { "kind", row["PART_ASSY"] }, { "location", row["LOCATE"] } };
        }

        public Map InspectDesign(string parent)
        {
            var identity = InspectMaster(parent);
            if (identity.ContainsKey("missing")) return identity;
            var state = Inspect(parent);
            state["new_master"] = new Map { { "description", identity["description"] }, { "unit", identity["unit"] } };
            return state;
        }

        public void VerifyDesignMaster(string parent)
        {
            string literal = String.Join("+", Model.FoxText.GetBytes(parent).Select(b => "CHR(" + b + ")"));
            VerifyTable("partmast", literal,
                new[]{"BYPARTNO","BYMODELN","BYDESCRI","BYMANUFA","TRUNPART","OBSOLETE","FULLPN"},
                new[]{"UPPER(SUBSTR(PARTNO,1,9))","UPPER(MODELNO+PARTNO)","UPPER(DESCRIPT+PARTNO)",
                      "UPPER(MANUFACTER+PARTNO)","UPPER(SUBSTR(PARTNO,3,7))","OBSOLETE","UPPER(PARTNO)"});
        }

        static string FoxLiteral(string text)
        {
            return text.Length == 0 ? "''" : String.Join("+", Model.FoxText.GetBytes(text).Select(b => "CHR(" + b + ")"));
        }

        public void CreateMaster(string parent, Map identity)
        {
            string literal = FoxLiteral(parent);
            Script("SELECT partmast\nAPPEND BLANK\nREPLACE partno WITH " + literal + ",descript WITH " +
                FoxLiteral((string)identity["description"]) + ",unit WITH " + FoxLiteral((string)identity["unit"]) +
                ",part_assy WITH " + FoxLiteral((string)identity["kind"]) + ",locate WITH " +
                FoxLiteral((string)identity["location"]) + "\nRETURN .T.");
            RequireBlankDefaults(parent, false);
        }

        public void RequireBlankDefaults(string parent, bool includeLocation)
        {
            string literal = FoxLiteral(parent);
            string allowed = includeLocation ? "'PARTNO','DESCRIPT','UNIT','PART_ASSY'" :
                                               "'PARTNO','DESCRIPT','UNIT','PART_ASSY','LOCATE'";
            if (!Convert.ToBoolean(Script("SELECT partmast\nSET ORDER TO 0\nLOCATE FOR UPPER(ALLTRIM(PARTNO))==" + literal +
                "\nIF !FOUND()\nRETURN .F.\nENDIF\nLOCAL ln,lc\nFOR ln=1 TO FCOUNT()\nlc=FIELD(ln)\n" +
                "IF !INLIST(lc," + allowed + ") AND !EMPTY(EVALUATE(lc))\nRETURN .F.\nENDIF\nENDFOR\nRETURN .T.")))
                throw new Guard("unexpected_master_defaults", "recovery_required");
        }
    }

    static class NewDesign
    {
        public static Map WithMasterIndexes(string data, Func<Map> operation)
        {
            // The legacy standalone indexes in this practice company predate the active
            // structural CDX. Hold their exact known bytes read-only if they are installed.
            using (Legacy(data, "PARTID1.IDX", "32E7DC77A4938A2761F9DEBAA05A77699FC8533FC5D769EEF6D93B3941BED7B3"))
            using (Legacy(data, "PARTID2.IDX", "7BD42829E421748364C97B3DC3FC92FC128C10C48256B8676114566681AB7F0A"))
            using (Legacy(data, "PARTID3.IDX", "F0C9E2D034E19762C940C9570AF29011F29284FAD93A62CB3D06EEF96582FA8F"))
            using (Legacy(data, "PNBOM.IDX", "B3F2ADF9B88DBA95AC554C0889E4E631E9B31D67E47D13091506B5470B83BA46"))
                return operation();
        }
        static FileStream Legacy(string data, string file, string hash)
        {
            return File.Exists(FileGuards.SafePath(Path.Combine(data,file))) ? FileGuards.PreserveLegacyIndex(data,file,hash) : null;
        }
        public static Map Release(Map req, NativeSession db, string data, string journal, string parent, string id, string operation, ProductionEnrollment enrollment)
        {
            Map actual = db.InspectDesign(parent);
            if (operation == "inspect_design")
            {
                db.VerifyDesignMaster(parent);
                db.VerifyIndexes(parent);
                return Program.Reply("observed", id, null, actual);
            }
            Map before, after, master;
            var target = PrepareTarget(req, parent, id, enrollment != null, out before, out after, out master);
            string hash = Model.Digest(Model.Json.Serialize(new object[]{"new-design",data.ToUpperInvariant(),parent,target}));
            if (enrollment != null) hash = Model.Digest(enrollment.IntentScope + "|" + hash);
            string intent = FileGuards.SafePath(Path.Combine(journal,id+".intent"));
            string done = FileGuards.SafePath(Path.Combine(journal,id+".committed"));
            bool started = File.Exists(intent);
            if (started) Program.Record(intent,hash);
            if (File.Exists(done))
            {
                if (!started) throw new Guard("missing_intent","recovery_required");
                Program.Record(done,hash);
            }
            if (started && Model.Equal(target,actual))
            {
                db.VerifyDesignMaster(parent);
                db.VerifyIndexes(parent);
                Program.Record(done,hash);
                return Program.Reply("already_applied",id,null,actual);
            }
            if (!actual.ContainsKey("missing") || File.Exists(done))
                return Program.Reply(started ? "recovery_required" : "conflict",id,"part_number_exists");
            if (operation == "recover_design")
                return Program.Reply("observed",id,started ? "rolled_back":"not_started",actual);
            db.VerifyDesignMaster(parent);
            db.VerifyIndexes(parent);
            db.CheckParts(Model.Rows(before),Model.Rows(after));
            if (enrollment != null) enrollment.CheckWindow();
            Program.Record(intent,hash);
            db.CreateMaster(parent, new Map(master) { { "kind", "A" }, { "location", "" } });
            db.Write(parent,before,after);
            if (!Model.Equal(target,db.InspectDesign(parent))) throw new Guard("design_readback_mismatch","recovery_required");
            db.VerifyDesignMaster(parent);
            db.VerifyIndexes(parent);
            if (enrollment != null) enrollment.CheckWindow();
            db.Commit();
            Program.Record(done,hash);
            return Program.Reply("applied",id,null,target);
        }

        internal static Map PrepareTarget(Map req, string parent, string id, bool requireRows,
                                          out Map before, out Map after, out Map master)
        {
            Map input = Model.Obj(req["new_master"]);
            Model.Shape(input, "description", "unit");
            master = new Map { {"description",Model.Txt(input["description"],90)}, {"unit",Model.Txt(input["unit"],6)} };
            if (String.IsNullOrWhiteSpace((string)master["description"])) throw new Guard("invalid_description");
            before = Model.State(Model.Obj(req["expected"]), parent, true);
            after = Model.State(Model.Obj(req["desired"]), parent, false);
            if ((string)before["kind"] != "A" || (string)before["revision"] != "" || before["header"] != null ||
                Model.Rows(before).Length != 0 || Model.Rows(after).Any(r => (string)r["KEYID"] != ""))
                throw new Guard("invalid_new_design");
            if (requireRows && Model.Rows(after).Length == 0) throw new Guard("empty_design");
            Model.Prepare(before, after, id, true);
            var target = Model.WithParent(before, after);
            target["new_master"] = master;
            return target;
        }
    }
}
