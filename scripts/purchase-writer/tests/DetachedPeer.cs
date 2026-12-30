// A second native work area on a fresh qualification clone. No update, append or delete verbs.
using System;
using System.Data;
using System.Data.OleDb;
using System.IO;
using System.Text.RegularExpressions;
using System.Threading;

internal static class DetachedPeer
{
    static string Company(string fixture, string target)
    {
        if (!Regex.IsMatch(fixture, @"\A[0-9a-f]{12}\z") || Guid.ParseExact(target, "D").ToString() != target)
            throw new InvalidOperationException();
        string local = Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        string directory = Path.Combine(local, @"PCMRPCompanion\Rehearsals\Purchasing", fixture,
            @"PCMRPCompanion\Rehearsals\engineering-bom-970p\UTEM-Practice");
        if (!String.Equals(Path.GetPathRoot(directory), Path.GetPathRoot(Environment.SystemDirectory),
                           StringComparison.OrdinalIgnoreCase))
            throw new InvalidOperationException();
        for (string item = directory; item != null; item = Path.GetDirectoryName(item))
            if ((File.GetAttributes(item) & FileAttributes.ReparsePoint) != 0) throw new InvalidOperationException();
        foreach (var member in Directory.EnumerateFileSystemEntries(directory))
            if ((File.GetAttributes(member) & FileAttributes.ReparsePoint) != 0) throw new InvalidOperationException();
        if (File.ReadAllText(Path.Combine(directory, ".purchase-practice")) != target) throw new InvalidOperationException();
        return directory;
    }

    static string Open(string table, string mode, int position)
    {
        switch (table) {
            case "reference":
                if (mode != "read") throw new InvalidOperationException();
                return "USE addrbook SHARED IN 0\nUSE partvend SHARED IN 0\nUSE partmast SHARED IN 0\n" +
                       "SELECT partmast\nGO TOP\nRETURN !EOF()";
            case "partmast": case "partvend": case "addrbook":
            case "purchase": case "receive": case "stocktra": break;
            default: throw new InvalidOperationException();
        }
        string script = "USE " + table + " SHARED IN 0\nSELECT " + table + "\nGO TOP\n";
        if (table == "partmast" && mode == "record")
            script += "GO " + position.ToString(System.Globalization.CultureInfo.InvariantCulture) + "\n";
        switch (mode) {
            case "read": return script + "RETURN .T.";
            case "record": return script + "RETURN !EOF() AND RLOCK()";
            case "table": return script + "RETURN FLOCK()";
            case "exclusive": return "USE " + table + " EXCLUSIVE IN 0\nRETURN .T.";
            default: throw new InvalidOperationException();
        }
    }

    [STAThread]
    static int Main(string[] args)
    {
        try {
            int position;
            if (args.Length != 5 || !Int32.TryParse(args[4], out position) || position < 1) return 2;
            string path = Company(args[0], args[1]);
            var provider = new OleDbConnectionStringBuilder { Provider = "VFPOLEDB.1", DataSource = path };
            using (var expiry = new Timer(_ => Environment.Exit(4), null, 170000, Timeout.Infinite))
            using (var session = new OleDbConnection(provider.ConnectionString)) {
                session.Open();
                using (var command = new OleDbCommand("EXECSCRIPT", session)) {
                    command.CommandType = CommandType.StoredProcedure;
                    string script = "SET DELETED ON\nSET REPROCESS TO 1 SECONDS\n" + Open(args[2], args[3], position);
                    command.Parameters.Add("source", OleDbType.LongVarChar).Value = script.Replace("\n", "\r\n");
                    if (!Convert.ToBoolean(command.ExecuteScalar())) return 3;
                    Console.WriteLine("held");
                    Console.Out.Flush();
                    Console.ReadLine();
                }
            }
            return 0;
        } catch { return 5; }
    }
}
