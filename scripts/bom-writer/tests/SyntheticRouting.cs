// Standalone test entry point. No arguments, release command, or existing table path.
// The working directory and every table are created solely for this process.
using System;
using System.Data;
using System.Data.OleDb;
using System.IO;
using System.Linq;
using Map = System.Collections.Generic.Dictionary<string,object>;

namespace Companion.BomWriter
{
    internal static class SyntheticRouting
    {
        static void Require(bool ok, string detail)
        {
            if (!ok) throw new InvalidOperationException(detail);
        }

        static void Seed(string path)
        {
            var db = new OleDbConnectionStringBuilder { Provider = "VFPOLEDB.1", DataSource = path };
            using (var cn = new OleDbConnection(db.ConnectionString))
            using (var cmd = new OleDbCommand("EXECSCRIPT", cn))
            {
                cn.Open();
                // Three assemblies share a part. No record, an issued comment and
                // a record with twenty blank slots must stay distinguishable.
                var columns = String.Join(",", Enumerable.Range(1,20).Select(i => "COMMENT" + i + " C(78)"));
                var commands = new[] {
                    "SET DELETED ON", "SET SAFETY ON", "SET EXCLUSIVE ON", "SET PATH TO",
                    "CREATE TABLE PARTMAST FREE (PARTNO C(31),PART_ASSY C(1),REVLEVEL C(3),DETAIL M)",
                    "INSERT INTO PARTMAST (PARTNO,PART_ASSY,REVLEVEL) VALUES ('SYN-FIRST','A','01')",
                    "INSERT INTO PARTMAST (PARTNO,PART_ASSY,REVLEVEL) VALUES ('SYN-OTHER','A','02')",
                    "INSERT INTO PARTMAST (PARTNO,PART_ASSY,REVLEVEL) VALUES ('SYN-PLATE','P','')",
                    "INSERT INTO PARTMAST (PARTNO,PART_ASSY,REVLEVEL) VALUES ('SYN-BLANK','A','03')",
                    "INDEX ON UPPER(PARTNO) TAG PARTNO",
                    "USE",
                    "CREATE TABLE RTMPLATE FREE (BOMNO C(31)," + columns + ")",
                    "INSERT INTO RTMPLATE (BOMNO,COMMENT1,COMMENT20) VALUES ('SYN-OTHER','Start','Finish')",
                    "INSERT INTO RTMPLATE (BOMNO) VALUES ('SYN-BLANK')",
                    "INDEX ON UPPER(LEFT(BOMNO,9)) TAG RTMPLATE",
                    "USE",
                    "CREATE TABLE BOM FREE (BOMNO C(31),BOMDESCRI C(90),PRODCODE C(2),CATINDEX C(3)," +
                        "PARTNO C(31),ITEMNO N(4),QTY N(12,4),PART_ASSY C(1),REFDES C(40),REFDES2 C(40)," +
                        "REFDES3 C(40),REFDES4 C(40),ALTPART1 C(31),ALTPART2 C(31),ALTPART3 C(31)," +
                        "ALTPART4 C(31),ALTPART5 C(31),ALTPART6 C(31),REFDESMEMO M,KEYID C(32)," +
                        "STAGEBIN C(14),PARTDESC C(90),SDATE D,EDATE D)",
                    "INSERT INTO BOM (BOMNO,BOMDESCRI,PARTNO,ITEMNO,QTY,PART_ASSY,KEYID,REFDESMEMO) " +
                        "VALUES ('SYN-FIRST','Assembly one','SYN-PLATE',10,0.0950,'P','ROW-FIRST','Before one')",
                    "INSERT INTO BOM (BOMNO,BOMDESCRI,PARTNO,ITEMNO,QTY,PART_ASSY,KEYID,REFDESMEMO) " +
                        "VALUES ('SYN-OTHER','Assembly two','SYN-PLATE',20,1.2500,'P','ROW-OTHER','Before two')",
                    "INSERT INTO BOM (BOMNO,BOMDESCRI,PARTNO,ITEMNO,QTY,PART_ASSY,KEYID,REFDESMEMO) " +
                        "VALUES ('SYN-BLANK','Assembly three','SYN-PLATE',30,2.0000,'P','ROW-BLANK','Before three')",
                    "INDEX ON UPPER(SUBSTR(BOMNO,1,9)+SUBSTR(PARTNO,1,9)) TAG BOMNDX",
                    "INDEX ON UPPER(SUBSTR(PARTNO,1,9)+SUBSTR(BOMNO,1,9)) TAG BOMBYPN",
                    "INDEX ON UPPER(BOMDESCRI+SUBSTR(BOMNO,1,9)) TAG BOMBYDES",
                    "INDEX ON UPPER(LEFT(BOMNO,9)+STR(ITEMNO,4)+LEFT(PARTNO,9)) TAG BOMBYITM",
                    "INDEX ON UPPER(KEYID) TAG BOMKEY",
                    "INDEX ON UPPER(LEFT(BOMNO,9)+BOMDESCRI) TAG BOMNOUNI UNIQUE",
                    "INDEX ON UPPER(BOMDESCRI+SUBSTR(BOMNO,1,9)) TAG BOMDESUNI UNIQUE",
                    "INDEX ON UPPER(BOMNO) TAG FULLBOM UNIQUE",
                    "USE", "RETURN .T."
                };
                cmd.CommandType = CommandType.StoredProcedure;
                cmd.Parameters.Add("source",OleDbType.LongVarChar).Value = String.Join("\r\n", commands);
                Require(Convert.ToBoolean(cmd.ExecuteScalar()), "Seeding the synthetic fixture failed");
            }
        }

        static void RoundTrip(string path, string parent, string text, bool commit)
        {
            Map before, next;
            using (var db = new NativeSession(path, false, null))
            {
                before = db.Inspect(parent);
                db.VerifyIndexes(parent);
                var rows = Model.Rows(before).Select(row => new Map(row)).ToArray();
                Require(rows.Length == 1 && (string)rows[0]["PARTNO"] == "SYN-PLATE", "Input rows");
                Require((before["header"] == null) == (parent == "SYN-FIRST"), "Initial routing");
                rows[0]["REFDESMEMO"] = text;
                next = new Map(before);
                next["rows"] = rows;
                Model.Prepare(before, next, Guid.NewGuid().ToString());
                db.CheckParts(Model.Rows(before), rows);
                db.Write(parent, before, next);
                Require(Model.Equal(db.Inspect(parent), next), "Transaction read");
                db.VerifyIndexes(parent);
                if (commit) db.Commit();
            }
            using (var db = new NativeSession(path, false, null))
            {
                db.VerifyIndexes(parent);
                Require(Model.Equal(db.Inspect(parent), commit ? next : before), "Reopened state");
            }
        }

        public static int Main()
        {
            try
            {
                string root = FileGuards.SafePath(AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\'));
                string scratch = FileGuards.SafePath(Path.Combine(root, "synthetic-" + Guid.NewGuid().ToString("N")));
                Require(!Directory.Exists(scratch), "Existing directory refused");
                Directory.CreateDirectory(scratch);
                Require(FileGuards.SafePath(scratch) == scratch && !Directory.EnumerateFileSystemEntries(scratch).Any(),
                    "Fresh empty directory required");
                Directory.SetCurrentDirectory(scratch);
                Seed(scratch);
                RoundTrip(scratch, "SYN-FIRST", "Rollback", false);
                RoundTrip(scratch, "SYN-FIRST", "Cut plate", true);
                RoundTrip(scratch, "SYN-OTHER", "", true);
                RoundTrip(scratch, "SYN-OTHER", "Check routing", true);
                RoundTrip(scratch, "SYN-BLANK", "Blank header", true);
                RoundTrip(scratch, "SYN-FIRST", "Rollback again", false);
                Console.WriteLine(Path.GetFileName(scratch));
                return 0;
            }
            catch (Exception err)
            {
                Console.Error.WriteLine(err.ToString());
                return 1;
            }
        }
    }
}
