using System;
using System.Collections.Generic;
using System.Data;
using System.Data.OleDb;
using System.Globalization;
using System.IO;
using System.Linq;
using System.Text;
using Map = System.Collections.Generic.Dictionary<string, object>;

namespace Companion.BomWriter
{
    sealed partial class NativeSession : IDisposable
    {
        readonly OleDbConnection connection;
        OleDbTransaction transaction;
        readonly string directory;

        public NativeSession(string dir, bool createMaster, ProductionEnrollment enrollment, bool copy = false)
        {
            directory = dir;
            var builder = new OleDbConnectionStringBuilder { Provider = "VFPOLEDB.1", DataSource = dir };
            connection = new OleDbConnection(builder.ConnectionString);
            try
            {
                connection.Open();
                // A BOM editor can buffer a change with no record locks. Own the complete
                // BOM and routing work areas. Routine delivery never writes Part Master and
                // holds its native table lock for the complete compare-and-commit interval.
                bool production = enrollment != null;
                string access = production || copy ? "EXCLUSIVE" : "SHARED";
                string masterAccess = production && enrollment.Routine ? "SHARED" : access;
                try {
                    Script("SET MULTILOCKS ON\nSET DELETED ON\nSET REPROCESS TO 1 SECONDS\nSET EXACT ON\n" +
                        "USE bom " + access + " IN 0\nUSE rtmplate " + access + " IN 0\nUSE partmast " + masterAccess + " IN 0\nRETURN .T.");
                }
                catch (OleDbException) {
                    // The provider can report a generic E_FAIL when exclusive USE
                    // encounters an open table. No transaction or write has begun.
                    if (production || copy) throw new Guard("native_lock", "busy");
                    throw;
                }
                if (!Convert.ToBoolean(Script("RETURN MAKETRANSACTABLE('bom') AND MAKETRANSACTABLE('rtmplate')")))
                    throw new Guard("transaction_unavailable");
                if (createMaster && !Convert.ToBoolean(Script("RETURN EMPTY(NDX(1,'partmast')) AND MAKETRANSACTABLE('partmast')")))
                    throw new Guard("master_transaction_unavailable");
                transaction = connection.BeginTransaction(IsolationLevel.ReadCommitted);
                foreach (string a in new[] { "bom", "rtmplate", "partmast" })
                {
                    CheckPath("DBF('" + a + "')", a + ".dbf");
                    CheckPath("CDX(1,'" + a + "')", a + ".cdx");
                }
                if (!Convert.ToBoolean(Script("RETURN EMPTY(NDX(1,'bom')) AND EMPTY(NDX(1,'rtmplate'))")))
                    throw new Guard("unexpected_native_index");
                if (!Convert.ToBoolean(Script("RETURN FLOCK('bom') AND FLOCK('rtmplate') AND FLOCK('partmast')")))
                    throw new Guard("native_lock", "busy");
            }
            catch { Dispose(); throw; }
        }
        void CheckPath(string expr, string leaf)
        {
            if (!String.Equals(Convert.ToString(Script("RETURN " + expr)), Path.Combine(directory, leaf), StringComparison.OrdinalIgnoreCase))
                throw new Guard("unexpected_native_file");
        }
        object Script(string text)
        {
            using (var cmd = new OleDbCommand("EXECSCRIPT", connection, transaction))
            {
                cmd.CommandType = CommandType.StoredProcedure;
                cmd.Parameters.Add("source", OleDbType.LongVarChar).Value = text.Replace("\n", "\r\n");
                return cmd.ExecuteScalar();
            }
        }
        static object ReadValue(string col, object val)
        {
            if (col == "ITEMNO")
                return Convert.ToInt32(val);
            if (col == "QTY")
                return Convert.ToDecimal(val, Model.Inv).ToString("0.0000", Model.Inv);
            if (col == "SDATE" || col == "EDATE")
            {
                if (val == DBNull.Value || Convert.ToDateTime(val) == new DateTime(1899, 12, 30))
                    return null;
                return Convert.ToDateTime(val).ToString("yyyy-MM-dd", Model.Inv);
            }
            var s = val == DBNull.Value ? "" : Convert.ToString(val, Model.Inv);
            return col == "REFDESMEMO" ? s : s.TrimEnd(' ');
        }
        List<Map> Query(string sql, params string[] values)
        {
            using (var cmd = new OleDbCommand(sql, connection, transaction))
            {
                foreach (string val in values)
                    cmd.Parameters.Add("p" + cmd.Parameters.Count, OleDbType.VarChar).Value = val;
                using (var reader = cmd.ExecuteReader())
                {
                    var list = new List<Map>();
                    while (reader.Read())
                    {
                        var r = new Map();
                        for (int i = 0; i < reader.FieldCount; i++)
                        {
                            string col = reader.GetName(i).ToUpperInvariant();
                            r[col] = ReadValue(col, reader.GetValue(i));
                        }
                        list.Add(r);
                    }
                    return list;
                }
            }
        }
        Map Master(string number)
        {
            var result = Query("SELECT part_assy,revlevel FROM partmast WHERE UPPER(ALLTRIM(partno))==?", number);
            if (result.Count != 1)
                throw new Guard("missing_or_ambiguous_master", "conflict");
            return result[0];
        }
        public Map Inspect(string parent)
        {
            var master = Master(parent);
            var rows = Query("SELECT " + String.Join(",", Model.Fields) + ",RECNO('bom') AS physical FROM bom WHERE UPPER(ALLTRIM(bomno))==? ORDER BY itemno,physical", parent);
            foreach (var row in rows)
                row.Remove("PHYSICAL");
            var header = Query("SELECT " + String.Join(",", Model.Comments) + " FROM rtmplate WHERE UPPER(ALLTRIM(bomno))==?", parent);
            if (header.Count > 1)
                throw new Guard("ambiguous_routing", "conflict");
            return new Map{{"kind",master["PART_ASSY"]},{"revision",master["REVLEVEL"]},{"rows",rows.ToArray()},
                {"header",header.Count==0?null:Model.Comments.Select(c=>(string)header[0][c]).ToArray()}};
        }
        public void CheckParts(Map[] before, Map[] proposed, bool verifyMasterIndexes = false)
        {
            var known = before.ToDictionary(r => (string)r["KEYID"], StringComparer.OrdinalIgnoreCase);
            var kinds = new Dictionary<string, string>(StringComparer.OrdinalIgnoreCase);
            foreach (var row in proposed)
            {
                var key = (string)row["KEYID"];
                var part = (string)row["PARTNO"];
                Map old;
                bool retained = known.TryGetValue(key, out old);
                if (!retained || !Equals(old["PARTNO"], part) || !Equals(old["PART_ASSY"], row["PART_ASSY"]))
                {
                    string kind;
                    if (!kinds.TryGetValue(part, out kind))
                    {
                        kinds[part] = kind = (string)Master(part)["PART_ASSY"];
                        if (verifyMasterIndexes) VerifyDesignMaster(part);
                    }
                    if (kind != (string)row["PART_ASSY"])
                        throw new Guard("component_classification_changed", "conflict");
                }
                if (!retained)
                {
                    // pc/MRP may retain logically deleted keys until it packs the table.
                    Script("SET DELETED OFF\nRETURN .T.");
                    try
                    {
                        if (Query("SELECT keyid FROM bom WHERE keyid=?", key).Count != 0)
                            throw new Guard("key_collision", "conflict");
                    }
                    finally { Script("SET DELETED ON\nRETURN .T."); }
                }
            }
        }
        string Bind(OleDbCommand cmd, string col, object value)
        {
            string name = "p" + cmd.Parameters.Count;
            OleDbParameter p;
            if (col == "SDATE" || col == "EDATE")
            {
                if (value == null)
                    return "CTOD('')";
                p = cmd.Parameters.Add(name, OleDbType.Date);
                p.Value = DateTime.ParseExact((string)value, "yyyy-MM-dd", Model.Inv);
            }
            else if (col == "ITEMNO")
            {
                p = cmd.Parameters.Add(name, OleDbType.Integer);
                p.Value = value;
            }
            else if (col == "QTY")
            {
                p = cmd.Parameters.Add(name, OleDbType.Decimal);
                p.Precision = 12;
                p.Scale = 4;
                p.Value = Decimal.Parse((string)value, Model.Inv);
            }
            else
            {
                p = cmd.Parameters.Add(name, col == "REFDESMEMO" ? OleDbType.LongVarChar : OleDbType.VarChar);
                // VFPOLEDB does not bind an empty string parameter reliably. Use a native empty literal.
                if ((string)value == "")
                {
                    cmd.Parameters.Remove(p);
                    return "''";
                }
                p.Value = value;
            }
            return "?";
        }
        void Change(string table, string[] keys, Map original, Map target)
        {
            if (original == null && target == null)
                return;
            using (var cmd = new OleDbCommand())
            {
                cmd.Connection = connection;
                cmd.Transaction = transaction;
                if (original == null)
                {
                    var cols = target.Keys.ToArray();
                    cmd.CommandText = "INSERT INTO " + table + " (" + String.Join(",", cols) + ") VALUES (" +
                        String.Join(",", cols.Select(c => Bind(cmd, c, target[c]))) + ")";
                }
                else
                {
                    if (target == null)
                        cmd.CommandText = "DELETE FROM " + table;
                    else
                    {
                        var changed = target.Keys.Where(c => !Equals(target[c], original[c])).ToArray();
                        if (changed.Length == 0)
                            return;
                        cmd.CommandText = "UPDATE " + table + " SET " + String.Join(",", changed.Select(c => c + "=" + Bind(cmd, c, target[c])));
                    }
                    cmd.CommandText += " WHERE " + String.Join(" AND ", keys.Select(c => c + "=" + Bind(cmd, c, original[c])));
                }
                if (cmd.ExecuteNonQuery() != 1)
                    throw new Guard("native_row_count", "recovery_required");
            }
        }
        static Map Header(string parent, object slots)
        {
            if (slots == null)
                return null;
            var values = (string[])slots;
            var row = new Map { { "BOMNO", parent } };
            for (int i = 0; i < values.Length; i++)
                row[Model.Comments[i]] = values[i];
            return row;
        }
        public void Write(string parent, Map before, Map after)
        {
            var old = Model.Rows(before).ToDictionary(r => (string)r["KEYID"]);
            var fresh = Model.Rows(after).ToDictionary(r => (string)r["KEYID"]);
            foreach (var r in old.Values.Where(r => !fresh.ContainsKey((string)r["KEYID"])))
                Change("bom", new[] { "BOMNO", "KEYID" }, r, null);
            foreach (var r in Model.Rows(after))
            {
                Map prior;
                old.TryGetValue((string)r["KEYID"], out prior);
                Change("bom", new[] { "BOMNO", "KEYID" }, prior, r);
            }
            Change("rtmplate", new[] { "BOMNO" }, Header(parent, before["header"]), Header(parent, after["header"]));
        }
        public void Commit()
        {
            transaction.Commit();
            transaction.Dispose();
            transaction = null;
            Script("FLUSH FORCE\nRETURN .T.");
        }
        public void VerifyIndexes(string parent)
        {
            string literal = String.Join("+", Model.FoxText.GetBytes(parent).Select(b => "CHR(" + b + ")"));
            VerifyTable("bom", literal, new[] { "BOMNDX", "BOMBYPN", "BOMBYDES", "BOMBYITM", "BOMKEY", "BOMNOUNI", "BOMDESUNI", "FULLBOM" },
                new[]{"UPPER(SUBSTR(BOMNO,1,9)+SUBSTR(PARTNO,1,9))","UPPER(SUBSTR(PARTNO,1,9)+SUBSTR(BOMNO,1,9))",
                    "UPPER(BOMDESCRI+SUBSTR(BOMNO,1,9))","UPPER(LEFT(BOMNO,9)+STR(ITEMNO,4)+LEFT(PARTNO,9))","UPPER(KEYID)",
                    "UPPER(LEFT(BOMNO,9)+BOMDESCRI)","UPPER(BOMDESCRI+SUBSTR(BOMNO,1,9))","UPPER(BOMNO)"});
            VerifyTable("rtmplate", literal, new[] { "RTMPLATE" }, new[] { "UPPER(LEFT(BOMNO,9))" });
        }
        void VerifyTable(string table, string parent, string[] tags, string[] keys)
        {
            // For each physical occurrence, seek its actual native expression through every qualified
            // index. UNIQUE summary tags intentionally hold one representative per distinct key.
            var src = new StringBuilder("LOCAL lnHits,lnI,lnTarget,lcSearch\nLOCAL ARRAY aHits[3001]\nSELECT " + table +
                "\nSET ORDER TO 0\nlnHits=0\nSCAN FOR UPPER(ALLTRIM(" + (table == "partmast" ? "PARTNO" : "BOMNO") + "))==" + parent +
                "\nlnHits=lnHits+1\nIF lnHits>3000\nRETURN 'limit'\nENDIF\naHits[lnHits]=RECNO()\nENDSCAN\n");
            for (int i = 0; i < tags.Length; i++)
            {
                int n = i + 1;
                bool unique = table == "bom" && i >= 5;
                src.Append("IF TAG(" + n + ")!='" + tags[i] + "' OR KEY(" + n + ")!='" + keys[i] + "' OR UNIQUE(" + n + ")!=" + (unique ? ".T." : ".F.") +
                    "\nRETURN 'tag" + n + "'\nENDIF\nSET ORDER TO " + n +
                    "\nFOR lnI=1 TO lnHits\nlnTarget=aHits[lnI]\nGO lnTarget\nlcSearch=EVALUATE(KEY(" + n + "))\n" +
                    "IF !SEEK(lcSearch) OR EOF() OR EVALUATE(KEY(" + n + "))!=lcSearch\nRETURN 'seek" + n + "'\nENDIF\n");
                if (!unique)
                    src.Append("DO WHILE !EOF() AND RECNO()!=lnTarget AND EVALUATE(KEY(" + n + "))==lcSearch\nSKIP\nENDDO\n" +
                        "IF EOF() OR RECNO()!=lnTarget\nRETURN 'missing" + n + "'\nENDIF\n");
                src.Append("ENDFOR\n");
            }
            src.Append("SET ORDER TO 0\nRETURN IIF(EMPTY(TAG(" + (tags.Length + 1) + ")),'ok','extra')");
            var check = Convert.ToString(Script(src.ToString()));
            if (check != "ok")
                throw new Guard("native_index_" + table + "_" + check, "recovery_required");
        }
        public void Dispose()
        {
            try
            {
                if (transaction != null)
                {
                    try
                    {
                        transaction.Rollback();
                    }
                    finally { transaction.Dispose(); transaction = null; }
                }
            }
            finally { connection.Dispose(); }
        }
    }
}
