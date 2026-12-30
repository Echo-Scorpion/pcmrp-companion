using System;
using System.Collections.Generic;
using System.Data;
using System.Data.OleDb;
using System.IO;
using System.Linq;
using System.Security.Cryptography;
using Companion.BomWriter;

namespace Companion.Purchasing
{
    // Keep all tables and their structural indexes in one provider session.
    // No free-form expression, file name or column name comes from Companion.
    sealed class NativeStore : IDisposable
    {
        internal static string Stage = "connect";
        static readonly Dictionary<string, string> Layout = new Dictionary<string, string> {
            {"partvend","07510FC6632E9BC65554E0D3E00F8C89A1942F01BCF6B6F4D819CCC9427EEF0D"},
            {"stocktra","312F3BBC2A8376FDBC00080E06632539EB0BA3F8203CCFC2C5BC2B9F80D1723E"},
            {"purchase","F5F526582EABC8CB8593E9877E969A2670653BB1EFAE09FC100123B350F450C5"},
            {"receive","8D3EEC4ABED26FB710663AB7FDCD55A1313E2AA3636C563B7DA3FEDEA2D74CEB"},
            {"partmast","8139E07032D22A9DB75BFE3D4199456C48930E44E61171EA59414BE07DD41A58"},
            {"addrbook","0BF79C3D340A285029E3BD5450F8E998F1DDF5C42DFD8B5C5749FC8F93300CBD"}
        };
        readonly OleDbConnection connection;
        readonly IReadOnlyList<Proof> history;
        OleDbTransaction transaction;

        // The purchasing and movement tables can have a buffered edit with no
        // visible row lock. Keep exclusive access to all three. Reference data
        // is allowed to be open for reading on these isolated rehearsals.
        static readonly string[] Shared = { "addrbook", "partvend", "partmast" };

        void OpenTable(string table)
        {
            // OLE DB wraps USE failures in E_FAIL. Ask FoxPro for the specific
            // number instead of mapping corrupt files and denied access to busy.
            string access = Shared.Contains(table) ? " SHARED" : " EXCLUSIVE";
            object code = Script("LOCAL lnCode\nlnCode = 0\nON ERROR lnCode = ERROR()\n" +
                "USE " + table + access + " IN 0\nON ERROR\nRETURN lnCode");
            int error = Convert.ToInt32(code);
            if (error == 108 || error == 109 || error == 1503)
                throw new Guard("pcmrp_busy","conflict");
            if (error != 0) throw new Guard("open_" + table + "_" + error,"unavailable");
        }

        static FileStream OpenMember(string path, bool shared)
        {
            try { return shared ? FileGuards.ReadSharedMember(path) : FileGuards.ReadSingleFile(path); }
            catch (IOException error) {
                if (error.HResult == unchecked((int)0x80070020) || error.HResult == unchecked((int)0x80070021))
                    throw new Guard("pcmrp_busy","conflict"); // Windows sharing or lock violation
                throw;
            }
        }

        static void CheckMembers(string path, bool locked = false)
        {
            if (File.Exists(Path.Combine(path,"RECSCOST.FLG"))) throw new Guard("different_standard_cost_policy");
            foreach (var table in Layout) {
                bool shared = Shared.Contains(table.Key);
                if (locked && !shared) continue;
                string stem = Path.Combine(path, table.Key);
                using (var file = OpenMember(stem + ".dbf",shared))
                using (var reader = new BinaryReader(file))
                using (var hash = SHA256.Create()) {
                    byte[] header = reader.ReadBytes(32);
                    if (header.Length != 32 || header[0] != 48 || header[28] != (HasMemo(table.Key) ? 3 : 1))
                        throw new Guard("unsupported_schema");
                    int n = BitConverter.ToUInt16(header, 8);
                    if (n < 33 || n > 8192 || BitConverter.ToString(hash.ComputeHash(reader.ReadBytes(n - 32))).Replace("-", "") != table.Value)
                        throw new Guard("changed_" + table.Key + "_layout");
                }
                foreach(string extension in HasMemo(table.Key) ? new[]{ ".fpt", ".cdx" } : new[]{ ".cdx" })
                    using(var file = OpenMember(stem + extension,shared))
                        if(file.Length < 32) throw new Guard("missing_native_member");
                if (File.Exists(stem + ".idx")) throw new Guard("unexpected_legacy_index");
            }
            // All inventory locations contribute to average cost in this qualification.
            // Check the actual practice settings and disable changes if the site's policy changes.
            Settings(path, "AREA.MEM", "19DF30C6F1353A435E91BD1CA98631518D7AA729F5086068DC29733D8ADBE9D6");
            Settings(path, "COSTAVE.MEM", "EF9FD09760712CC7C92E3C8B69970D8AED12856750599FA5EAC389951978C44B");
            Settings(path, "RECAREA.MEM", "FDB23359E7A571119A168D6D39D29D69A7C7FA5B3F63D5455BF8519102B86E80");
            Settings(path, "RECSETUP.MEM", "507371F16E4127F63DACAB2EBB1ABA60A25AB41EEDB151548778855E847120C2");
        }

        static bool HasMemo(string table) { return table != "partvend" && table != "stocktra"; }

        static void Settings(string directory, string member, string expected)
        {
            using (var file = FileGuards.ReadSingleFile(Path.Combine(directory,member)))
            using (var sha = SHA256.Create())
                if (BitConverter.ToString(sha.ComputeHash(file)).Replace("-", "") != expected)
                    throw new Guard("different_receiving_configuration");
        }

        public NativeStore(string directory, IReadOnlyList<Proof> verified = null)
        {
            history = verified;
            bool writing = history != null;
            CheckMembers(directory);
            var builder = new OleDbConnectionStringBuilder { Provider = "VFPOLEDB.1", DataSource = directory };
            connection = new OleDbConnection(builder.ConnectionString);
            try {
                connection.Open();
                Stage="session";
                Script("SET MULTILOCKS ON\nSET REPROCESS TO 1 SECONDS\nSET EXACT ON\nSET DELETED ON\nSET CENTURY ON\nRETURN .T.");
                foreach (string t in Layout.Keys) {
                    Stage="open_"+t;
                    OpenTable(t);
                    CheckPath(directory, "DBF('" + t + "')", t + ".dbf");
                    CheckPath(directory, "CDX(1,'" + t + "')", t + ".cdx");
                    if (!Convert.ToBoolean(Script("RETURN EMPTY(NDX(1,'" + t + "'))"))) throw new Guard("unexpected_index");
                    if (writing && t != "addrbook" && t != "partvend" && !Convert.ToBoolean(Script("RETURN MAKETRANSACTABLE('" + t + "')")))
                        throw new Guard("native_transaction_unavailable");
                }
                Stage="begin";
                if (writing) transaction = connection.BeginTransaction(IsolationLevel.ReadCommitted);
                // Acquire every shared table lock before any business reads. FLOCK
                // also conflicts with another editor's record lock. Recheck the
                // table layouts while locked, including for read-only verification.
                Stage="table_lock";
                foreach (string table in Shared)
                    if (!Convert.ToBoolean(Script("RETURN FLOCK('" + table + "')")))
                        throw new Guard("pcmrp_busy","conflict");
                CheckMembers(directory, true);
            } catch { Dispose(); throw; }
        }

        object Script(string expression)
        {
            using (var cmd = new OleDbCommand("EXECSCRIPT", connection, transaction)) {
                cmd.CommandType = CommandType.StoredProcedure;
                cmd.Parameters.Add("source", OleDbType.LongVarChar).Value = expression.Replace("\n", "\r\n");
                return cmd.ExecuteScalar();
            }
        }

        void CheckPath(string directory, string expression, string member)
        {
            if (!String.Equals(Convert.ToString(Script("RETURN " + expression)), Path.Combine(directory,member), StringComparison.OrdinalIgnoreCase))
                throw new Guard("unexpected_file");
        }

        public void Commit()
        {
            Stage="commit";
            transaction.Commit();
            transaction.Dispose();
            transaction = null;
        }

        public void Dispose()
        {
            try {
                if (transaction != null) {
                    try { transaction.Rollback(); } finally { transaction.Dispose(); }
                }
            } finally { connection.Dispose(); }
        }

        public T IncludingDeleted<T>(Func<T> read)
        {
            Script("SET DELETED OFF\nRETURN .T.");
            try { return read(); }
            finally { Script("SET DELETED ON\nRETURN .T."); }
        }
        List<Row> Query(string sql, params string[] args)
        {
            var rows = ReadRows(sql,args).Take(4097).ToList();
            Rules.Require(rows.Count <= 4096, "unexpected_row_count");
            return rows;
        }
        IEnumerable<Row> ReadRows(string sql, params string[] args)
        {
            Stage="query_"+sql.Split(new[]{" FROM "},StringSplitOptions.None)[1].Split(' ')[0];
            using (var cmd = new OleDbCommand(sql, connection, transaction)) {
                foreach(var value in args)
                    cmd.Parameters.Add("p" + cmd.Parameters.Count, OleDbType.VarChar).Value = value;
                using (var rd = cmd.ExecuteReader()) {
                    while (rd.Read()) {
                        var row = new Row();
                        for (int i = 0; i < rd.FieldCount; i++)
                            row.Add(rd.GetName(i).ToUpperInvariant(), rd.IsDBNull(i) ? null : rd.GetValue(i));
                        yield return row;
                    }
                }
            }
        }
        public Row Vendor(string vendor)
        {
            var rows = Query("SELECT id,name,pname,address,address2,city,state,zip,country,"+
                             "type,status,discount,taxr,fob,shipvia,phone,contact,faxno,e_mail "+
                             "FROM addrbook WHERE UPPER(ALLTRIM(id))==?",vendor.ToUpperInvariant());
            Rules.Require(rows.Count == 1 && rows[0].Text("TYPE") == "VEN" &&
                          new[]{"","APP"}.Contains(rows[0].Text("STATUS")), "vendor_missing_or_blocked");
            return rows[0];
        }
        public Row Part(string part)
        {
            var rows = Query("SELECT * FROM partmast WHERE UPPER(ALLTRIM(partno))==?",part.ToUpperInvariant());
            Rules.Require(rows.Count == 1 && rows[0].Text("PARTNO") == part, "unknown_component");
            return rows[0];
        }
        public void CheckOffer(Line line, string supplier)
        {
            var rows = Query("SELECT vendid,vendcurncy,vendpn FROM partvend WHERE UPPER(ALLTRIM(partno))==? AND UPPER(ALLTRIM(vendid))==?",
                             line.part_number.ToUpperInvariant(),supplier.ToUpperInvariant());
            line.CheckOffer(rows);
        }
        public List<Row> Orders(string po)
        {
            return Query("SELECT * FROM purchase WHERE pono=? ORDER BY itemno",po);
        }
        public string LastOrderFor(string part)
        {
            return Query("SELECT MAX(pono) AS largest FROM purchase WHERE partno=?",part)[0].Text("largest");
        }
        public List<Row> Transfers(string number)
        {
            return Query("SELECT * FROM stocktra WHERE stktrano=?",number);
        }
        public string Transfer(Row values)
        {
            // The practice installation has exhausted its six-digit range and uses A00000 ... Z99999.
            string next = IncludingDeleted(()=>{
                string last = Query("SELECT MAX(stktrano) AS largest FROM stocktra")[0].Text("largest");
                Rules.Require(last.Length == 6 && last[0] >= 'A' && last[0] <= 'Z' &&
                              last.Substring(1).All(c=>c >= '0' && c <= '9'), "unrecognized_stock_sequence");
                int suffix = Int32.Parse(last.Substring(1),Rules.Inv) + 1;
                int prefix = (int)last[0] + suffix / 100000;
                Rules.Require(prefix <= 'Z', "stock_sequence_exhausted");
                string candidate = (char)prefix + (suffix % 100000).ToString("D5",Rules.Inv);
                Journal.CheckAllocation(history,SequenceKind.Transfer,candidate);
                Rules.Require(Transfers(candidate).Count == 0,"stock_number_collision");
                return candidate;
            });
            values.Add("STKTRANO",next);
            Save("stocktra",values,null);
            Compare(values,Transfers(next).Single());
            return next;
        }
        public List<Row> PartReceipts(string part)
        {
            return Query("SELECT receiveno,pono,itemno,daterecd,qtyrec,intoarea,cost,lastchange "+
                         "FROM receive WHERE partno=? ORDER BY receiveno,pono,itemno",part);
        }
        public List<Row> HoldMovements(string part)
        {
            return Query("SELECT stktrano,action,inventarea,receiveno,dateissue,qtyissued,returnqty,lastchange "+
                         "FROM stocktra WHERE partno=? AND 'QC HOLD' $ UPPER(inventarea) ORDER BY stktrano",part);
        }
        public List<Row> Receipts(string po)
        {
            return Query("SELECT * FROM receive WHERE pono=? ORDER BY receiveno,itemno",po);
        }
        public void CheckOrderHistory()
        {
            // A restored journal can predate an entire PO. A replacement order
            // with a different ID must not incorporate its unexplained stock.
            // A native marker can stop a post. It can never prove success.
            var proved = new Dictionary<string,string>();
            foreach (var prior in history) {
                string marker = OrderEffects.OrderMarker(prior.OrderId);
                string existing;
                if (proved.TryGetValue(prior.Po,out existing) && existing != marker)
                    throw new Guard("invalid_journal","unknown");
                proved[prior.Po] = marker;
            }
            if (!IncludingDeleted(()=>MarkersAgree(proved)))
                throw new Guard("issued_without_history","unknown");
        }
        bool MarkersAgree(Dictionary<string,string> proved)
        {
            // Read at most the prefix, a 19-digit order id and separator.
            // Stream the rows so the order count is not limited by Query.
            var found = new HashSet<string>();
            foreach (var row in ReadRows("SELECT pono,LEFT(purchase.comment,40) AS compmark FROM purchase "+
                                         "WHERE AT(?,purchase.comment)=1",OrderEffects.OrderPrefix)) {
                string po = row.Text("PONO");
                string marker;
                if (!proved.TryGetValue(po,out marker) ||
                    !row.Text("COMPMARK").StartsWith(marker,StringComparison.Ordinal))
                    throw new Guard("issued_without_history","unknown");
                found.Add(po);
            }
            return found.Count == proved.Count;
        }
        public string Next(bool receiver)
        {
            // Tombstones must also reserve their document numbers.
            return IncludingDeleted(()=>{
                string field = receiver ? "receiveno" : "pono";
                string table = receiver ? "receive" : "purchase";
                string last = Query("SELECT MAX(" + field + ") AS largest FROM " + table)[0].Text("largest");
                Rules.Number(last);
                int n = Int32.Parse(last, Rules.Inv);
                Rules.Require(n < 999999, "number_range_exhausted");
                var next = (n + 1).ToString("D6", Rules.Inv);
                Journal.CheckAllocation(history,receiver ? SequenceKind.Receiver : SequenceKind.Purchase,next);
                Rules.Require(Query("SELECT " + field + " FROM " + table + " WHERE " + field + "=?",next).Count == 0,
                              "number_collision");
                return next;
            });
        }

        static string Bind(OleDbCommand cmd, string col, object value)
        {
            if (value is string && (string)value == "") return "''";
            var name = "p" + cmd.Parameters.Count;
            var type = value is decimal ? OleDbType.Decimal : value is DateTime ? OleDbType.Date :
                       value is int ? OleDbType.Integer : value is bool ? OleDbType.Boolean :
                       col == "COMMENT" || col == "NOTES" ? OleDbType.LongVarChar : OleDbType.VarChar;
            var param = cmd.Parameters.Add(name, type);
            if(type == OleDbType.Decimal) {
                param.Precision = 18;
                param.Scale = 6;
            }
            param.Value = value;
            return "?";
        }

        // Values always originate in explicit allowlists in Posting. Validate every
        // changed column again through the provider before the transaction commits.
        void Save(string table, Row values, Row keys)
        {

            Stage= (keys == null ? "insert_" : "update_") + table;
            if(transaction == null) throw new Guard("read_only");
            var columns = values.Keys.ToArray();
            using(var cmd = new OleDbCommand("",connection,transaction)) {
                // APPEND BLANK uses FoxPro's active work area and maintains the structural CDX.
                // The new record stays inside this transaction, held exclusively until every readback agrees.
                int created = keys == null ? Convert.ToInt32(Script("SELECT "+table+"\nAPPEND BLANK IN "+table+
                        "\nRETURN RECNO('"+table+"')")) : 0;
                Stage = "bind_"+table;
                Rules.Require(keys != null || created > 0,"missing_new_record");
                string changed = String.Join(",",columns.Select(k=> k+"="+Bind(cmd,k,values[k])));
                string where = keys == null ? "RECNO()="+created.ToString(Rules.Inv) :
                    String.Join(" AND ",keys.Select(k=>k.Key+"="+Bind(cmd,k.Key,k.Value)));
                Stage = "save_"+table;
                cmd.CommandText = "UPDATE "+table+" SET "+changed+" WHERE "+where;
                Rules.Require(cmd.ExecuteNonQuery()==1, "wrong_row_count");
            }
        }
        public static void Compare(Row expected, Row current)
        {
            foreach(var kv in expected) {
                if (kv.Value is decimal) Rules.Require((decimal)kv.Value == current.Value(kv.Key), "decimal_" + kv.Key);
                else if (kv.Value is DateTime) Rules.Require((DateTime)kv.Value == Convert.ToDateTime(current[kv.Key]), "date_" + kv.Key);
                else Rules.Require(Convert.ToString(kv.Value,Rules.Inv).TrimEnd() == current.Text(kv.Key), "changed_" + kv.Key);
            }
        }
        public void UpdatePart(string number, Row values)
        {
            Save("partmast",values,new Row{{"PARTNO",number}});
            Compare(values,Part(number));
        }
        public void Order(string po, string item, Row values, bool insert)
        {
            if(insert) { values.Add("PONO",po); values.Add("ITEMNO",item); }
            Save("purchase",values,insert?null:new Row{{"PONO",po},{"ITEMNO",item}});
            Compare(values,Orders(po).Single(x=>x.Text("ITEMNO")==item));
        }
        public void Receipt(string po, string item, string receiver, Row values, bool insert)
        {
            if(insert) { values.Add("PONO",po); values.Add("ITEMNO",item); values.Add("RECEIVENO",receiver); }
            Save("receive",values,insert?null:new Row{{"PONO",po},{"ITEMNO",item},{"RECEIVENO",receiver}});
            Compare(values,Receipts(po).Single(x=>x.Text("RECEIVENO")==receiver && x.Text("ITEMNO")==item));
        }
    }
}
