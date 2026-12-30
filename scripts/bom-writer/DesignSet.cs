using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using Map = System.Collections.Generic.Dictionary<string, object>;

namespace Companion.BomWriter
{
    // Every target is new. Never edit a source, serial record or order here.
    static class DesignSet
    {
        public static bool Handles(string op)
        {
            return op == "probe_design_set" || op == "create_design_set" || op == "recover_design_set";
        }

        static string Id(object raw)
        {
            Guid id;
            if (!Guid.TryParseExact(raw as string, "D", out id) || id == Guid.Empty || id.ToString("D") != (string)raw)
                throw new Guard("invalid_id");
            return (string)raw;
        }

        static string Number(object raw)
        {
            string number = Model.Txt(raw, 31);
            if (String.IsNullOrWhiteSpace(number) || number != number.Trim().ToUpperInvariant() || number.Any(Char.IsControl))
                throw new Guard("invalid_parent");
            return number;
        }

        static string Derived(string scope, string name)
        {
            return Guid.ParseExact(Model.NameKey(scope, name), "N").ToString("D");
        }

        public static void RequireDestination(Map req, string op, string journal)
        {
            string binary = FileGuards.SafePath(typeof(DesignSet).Assembly.Location);
            string bin = Path.GetDirectoryName(binary);
            string root = Path.GetDirectoryName(bin);
            if (Path.GetFileName(bin) != "bom-writer" ||
                !String.Equals(journal, Path.Combine(root, "bom-writer-journal"), StringComparison.OrdinalIgnoreCase))
                throw new Guard("untrusted_journal");
            Map enrollment;
            using (var stream = FileGuards.ReadSingleFile(Path.Combine(root, "bom-release-practice.json")))
            using (var reader = new StreamReader(stream, new UTF8Encoding(false, true)))
            {
                if (stream.Length > 4096) throw new Guard("invalid_configuration");
                enrollment = Model.Obj(Model.Json.DeserializeObject(reader.ReadToEnd()));
            }
            Model.Shape(enrollment, "schema", "instance_id", "source_instance_id", "writer_sha256", "target_id");
            string target = Id(req["target_id"]);
            Id(enrollment["source_instance_id"]);
            string service = Id(enrollment["instance_id"]);
            using (var stream = FileGuards.ReadSingleFile(binary))
            using (var hash = SHA256.Create())
                if (!Equals(enrollment["schema"], "companion-bom-release-practice-1") ||
                    !Equals(enrollment["target_id"], target) ||
                    !Equals(enrollment["writer_sha256"], BitConverter.ToString(hash.ComputeHash(stream)).Replace("-", "")))
                    throw new Guard("unexpected_practice_target");
            if (op == "probe_design_set")
            {
                Model.Shape(req, "operation", "operation_id", "parent", "target_id");
                if (!Equals(req["parent"], "COPY") || !Equals(req["operation_id"], target))
                    throw new Guard("invalid_probe");
                return;
            }
            string scope = "copy:" + target + ":" + Id(req["proposal_id"]) + ":" + Id(req["submission_id"]);
            string fingerprint = Model.Txt(req["content_hash"], 64);
            if (Id(req["operation_id"]) != Derived(service, scope) || fingerprint.Length != 64 ||
                fingerprint.Any(c => !Uri.IsHexDigit(c))) throw new Guard("invalid_copy_scope");
        }

        sealed class Branch
        {
            public readonly string Number, Source;
            public readonly Map Before, After, Master, Target;

            public Branch(Map item, string operation)
            {
                Model.Shape(item, "parent", "source", "branch_id", "expected", "desired", "new_master");
                Number = DesignSet.Number(item["parent"]);
                Source = DesignSet.Number(item["source"]);
                string id = Id(item["branch_id"]);
                if (id != Derived(operation, Number)) throw new Guard("invalid_branch_id");
                Target = NewDesign.PrepareTarget(item, Number, id, true, out Before, out After, out Master);
                // The unit must exactly match the captured original, including
                // the blank value on some legacy assemblies (checked below).
            }
        }

        static Dictionary<string, Map> Masters(object records)
        {
            var masters = new Dictionary<string, Map>();
            foreach (Map item in Model.List(records).Select(Model.Obj))
            {
                Model.Shape(item, "number", "description", "unit", "location", "kind", "revision", "model");
                masters.Add(Number(item["number"]), item);
            }
            return masters;
        }

        static Dictionary<string, Map> Sources(object records, Dictionary<string, Map> masters)
        {
            var sources = new Dictionary<string, Map>();
            foreach (Map item in Model.List(records).Select(Model.Obj))
            {
                Model.Shape(item, "number", "rows", "header");
                string number = Number(item["number"]);
                Map master = masters[number];
                var original = new Map {
                    { "kind", master["kind"] }, { "revision", master["revision"] },
                    { "rows", item["rows"] }, { "header", item["header"] }
                };
                sources.Add(number, Model.State(original, number, true));
            }
            return sources;
        }

        // Only the edited component, usage and reference may differ on the same
        // occurrence. Item numbers may repeat, so compare in physical tie order.
        static readonly string[] Preserved = Model.Fields.Except(new[] {
            "BOMNO", "BOMDESCRI", "PARTNO", "PART_ASSY", "PARTDESC", "REFDESMEMO", "QTY", "KEYID"
        }).ToArray();

        static void Validate(Branch[] branches, string parent, Dictionary<string, Map> sources,
                             Dictionary<string, Map> masters)
        {
            if (branches.Length == 0 || branches.Length > 100 || branches.Last().Number != parent)
                throw new Guard("invalid_copy_root");
            var numbers = new HashSet<string>(branches.Select(b => b.Number));
            if (numbers.Count != branches.Length || numbers.Overlaps(masters.Keys))
                throw new Guard("invalid_copy_number");
            var children = new Dictionary<string, Branch>();
            var inputs = new HashSet<string>(sources.Keys);
            foreach (var original in sources.Values)
                foreach (var row in Model.Rows(original)) inputs.Add(Number(row["PARTNO"]));
            foreach (var branch in branches)
            {
                Map source = sources[branch.Source];
                var before = Model.Rows(source);
                var after = Model.Rows(branch.After);
                if (before.Length != after.Length ||
                    !Model.Equal(source["header"], branch.After["header"]) ||
                    !Equals(branch.Master["unit"], masters[branch.Source]["unit"]))
                    throw new Guard("protected_copy_header");
                for (int i = 0; i < after.Length; i++)
                {
                    var old = before[i];
                    var row = after[i];
                    if (Preserved.Any(field => !Equals(row[field], old[field])) ||
                        !Equals(row["BOMDESCRI"], branch.Master["description"]))
                        throw new Guard("protected_copy_row");
                    string part = Number(row["PARTNO"]);
                    if (numbers.Contains(part))
                    {
                        // A new child must already be complete, be derived from
                        // exactly this placement and be used on just one path.
                        Branch child;
                        if (!children.TryGetValue(part, out child) || !children.Remove(part) ||
                            !Equals(old["PARTNO"], child.Source) || !Equals(row["PART_ASSY"], "A") ||
                            !Equals(row["PARTDESC"], child.Master["description"]))
                            throw new Guard("invalid_copy_path");
                    }
                    else
                    {
                        inputs.Add(part);
                        bool retained = Equals(old["PARTNO"], part);
                        Map identity = masters[part];
                        if (!Equals(row["PART_ASSY"], retained ? old["PART_ASSY"] : identity["kind"]) ||
                            !Equals(row["PARTDESC"], retained ? old["PARTDESC"] : identity["description"]))
                            throw new Guard("invalid_copy_component");
                    }
                }
                children.Add(branch.Number, branch);
            }
            if (children.Count != 1 || !children.ContainsKey(parent) || !inputs.SetEquals(masters.Keys))
                throw new Guard("disconnected_copy");
        }

        static Map Inspect(NativeSession db, Branch[] branches)
        {
            var observed = new Map();
            foreach (var branch in branches)
            {
                Map state = db.InspectDesign(branch.Number);
                if (!state.ContainsKey("missing"))
                {
                    db.RequireBlankDefaults(branch.Number, true);
                    db.VerifyDesignMaster(branch.Number);
                    db.VerifyIndexes(branch.Number);
                    observed.Add(branch.Number, state);
                }
            }
            return observed;
        }

        static bool Matches(Branch[] branches, Map observed)
        {
            return branches.Length == observed.Count && branches.All(b => Model.Equal(b.Target, observed[b.Number]));
        }

        public static Map Release(Map req, NativeSession db, string data, string journal,
                                  string parent, string id, string op)
        {
            var masters = Masters(req["masters"]);
            var sources = Sources(req["sources"], masters);
            var branches = Model.List(req["branches"]).Select(item => new Branch(Model.Obj(item), id)).ToArray();
            Validate(branches, parent, sources, masters);
            string hash = Model.Digest(Model.Json.Serialize(new object[] {
                "design-set-1", data.ToUpperInvariant(), id, req["target_id"], req["proposal_id"],
                req["submission_id"], req["content_hash"], masters, sources,
                branches.Select(b => new object[] { b.Number, b.Source, b.Target }).ToArray()
            }));
            string intent = FileGuards.SafePath(Path.Combine(journal, id + ".intent"));
            string done = FileGuards.SafePath(Path.Combine(journal, id + ".committed"));
            bool started = File.Exists(intent);
            if (started) Program.Record(intent, hash);
            if (File.Exists(done))
            {
                if (!started) throw new Guard("missing_intent", "recovery_required");
                Program.Record(done, hash);
            }

            // The captured source may legitimately have changed after a completed
            // write. Recovery only observes the exact previously bound new designs.
            if (started)
            {
                var observed = Inspect(db, branches);
                if (Matches(branches, observed))
                {
                    Program.Record(done, hash);
                    return Program.Reply("already_applied", id, null, observed);
                }
                if (observed.Count != 0 || File.Exists(done))
                    return Program.Reply("recovery_required", id, "native_state_changed");
            }
            // A pre-existing part belongs to someone else. It need not have
            // blank defaults or even a BOM. Never adopt it as a copy receipt.
            else if (branches.Any(branch => !db.InspectMaster(branch.Number).ContainsKey("missing")))
                return Program.Reply("conflict", id, "native_state_changed");
            if (op == "recover_design_set")
                return Program.Reply("observed", id, started ? "rolled_back" : "not_started");

            db.RequireMasterIdentities(masters);
            db.RequireCapturedDesigns(sources, masters.Keys);
            db.RequireUnusedCopyKeys(branches.SelectMany(b => Model.Rows(b.After)));
            foreach (var branch in branches)
            {
                db.RequireUnusedNumber(branch.Number);
                db.VerifyDesignMaster(branch.Number);
                db.VerifyIndexes(branch.Number);
            }
            Program.Record(intent, hash);
            foreach (var branch in branches)
            {
                db.CreateMaster(branch.Number, new Map(branch.Master) { { "kind", "A" }, { "location", "" } });
                db.Write(branch.Number, branch.Before, branch.After);
            }
            if (!Matches(branches, Inspect(db, branches)))
                throw new Guard("design_readback_mismatch", "recovery_required");
            db.Commit();
            Program.Record(done, hash);
            return Program.Reply("applied", id);
        }
    }

    sealed partial class NativeSession
    {
        // Under the same native locks, stream one normalized key per row.
        // Only materialize rows in the sealed set. A large aerial otherwise
        // scans the BOM and stock masters again for every small IN list.
        IEnumerable<Map> ReadMatches(string sql, ISet<string> keys)
        {
            if (keys.Count == 0) yield break;
            using (var command = new System.Data.OleDb.OleDbCommand(sql, connection, transaction))
            using (var rows = command.ExecuteReader())
            {
                string[] fields = Enumerable.Range(0, rows.FieldCount)
                    .Select(i => rows.GetName(i).ToUpperInvariant()).ToArray();
                while (rows.Read())
                {
                    if (!keys.Contains((string)ReadValue("MATCHKEY", rows.GetValue(0)))) continue;
                    var match = new Map();
                    for (int i = 1; i < fields.Length; ++i)
                        match[fields[i]] = ReadValue(fields[i], rows.GetValue(i));
                    yield return match;
                }
            }
        }

        public void RequireCapturedDesigns(Dictionary<string, Map> sources, IEnumerable<string> parts)
        {
            var selected = new HashSet<string>(parts);
            var components = sources.Keys.ToDictionary(n => n, n => new List<Map>());
            var comments = new Dictionary<string, string[]>();
            string bom = "SELECT UPPER(ALLTRIM(bomno)) AS matchkey," + String.Join(",", Model.Fields) +
                         ",RECNO('bom') AS physical FROM bom";
            foreach (var row in ReadMatches(bom, selected))
            {
                // Rows on a reviewed leaf, including a replacement without an
                // assembly flag, mean that the captured design has changed.
                List<Map> group;
                if (!components.TryGetValue((string)row["BOMNO"], out group))
                    throw new Guard("source_changed", "conflict");
                group.Add(row);
            }
            string routing = "SELECT UPPER(ALLTRIM(bomno)) AS matchkey,bomno," +
                             String.Join(",", Model.Comments) + " FROM rtmplate";
            foreach (var row in ReadMatches(routing, new HashSet<string>(sources.Keys)))
            {
                string n = (string)row["BOMNO"];
                if (!components.ContainsKey(n) || comments.ContainsKey(n))
                    throw new Guard("ambiguous_routing", "conflict");
                comments.Add(n, Model.Comments.Select(c => (string)row[c]).ToArray());
            }
            foreach (var entry in sources)
            {
                // Compare every occurrence in the same order as a single
                // design read, including duplicate and dated item numbers.
                var rows = components[entry.Key].OrderBy(r => (int)r["ITEMNO"])
                    .ThenBy(r => Convert.ToInt32(r["PHYSICAL"], Model.Inv)).ToArray();
                foreach (var row in rows) row.Remove("PHYSICAL");
                string[] header;
                comments.TryGetValue(entry.Key, out header);
                if (!Model.Equal(entry.Value["rows"], rows) || !Model.Equal(entry.Value["header"], header))
                    throw new Guard("source_changed", "conflict");
            }
        }

        public void RequireUnusedCopyKeys(IEnumerable<Map> proposed)
        {
            // Include deleted positions in the collision check.
            var keys = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var row in proposed)
                if (!keys.Add((string)row["KEYID"])) throw new Guard("key_collision", "conflict");
            Script("SET DELETED OFF\nRETURN .T.");
            try
            {
                if (ReadMatches("SELECT UPPER(ALLTRIM(keyid)) AS matchkey FROM bom", keys).Any())
                    throw new Guard("key_collision", "conflict");
            }
            finally { Script("SET DELETED ON\nRETURN .T."); }
        }

        public void RequireUnusedNumber(string number)
        {
            // Do not turn a dangling component or alternate into a reference to the new design.
            var fields = new[] { "partno", "altpart1", "altpart2", "altpart3", "altpart4", "altpart5", "altpart6" };
            string predicate = String.Join(" OR ", fields.Select(field => "UPPER(ALLTRIM(" + field + "))==?"));
            if (Query("SELECT TOP 1 partno FROM bom WHERE " + predicate + " ORDER BY partno",
                      fields.Select(field => number).ToArray()).Count != 0)
                throw new Guard("referenced_number", "conflict");
        }

        public void RequireMasterIdentities(Dictionary<string, Map> masters)
        {
            var found = new HashSet<string>();
            const string sql = "SELECT UPPER(ALLTRIM(partno)) AS matchkey,partno,descript,unit,locate," +
                               "part_assy,revlevel,modelno FROM partmast";
            foreach (var row in ReadMatches(sql, new HashSet<string>(masters.Keys)))
            {
                string part = (string)row["PARTNO"];
                Map item;
                if (!masters.TryGetValue(part, out item) || !found.Add(part) ||
                    !Equals(item["description"], row["DESCRIPT"]) || !Equals(item["unit"], row["UNIT"]) ||
                    !Equals(item["location"], row["LOCATE"]) || !Equals(item["kind"], row["PART_ASSY"]) ||
                    !Equals(item["revision"], row["REVLEVEL"]) || !Equals(item["model"], row["MODELNO"]))
                    throw new Guard("source_master_changed", "conflict");
            }
            if (found.Count != masters.Count) throw new Guard("source_master_missing", "conflict");
        }
    }
}
