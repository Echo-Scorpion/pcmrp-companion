using System;
using System.IO;

// Deliberately inert malformed installation child. It cannot run without the
// explicit fixture marker and never opens a database or starts another process.
internal static class Program
{
    private static int Main(string[] args)
    {
        string root = Environment.CurrentDirectory;
        string marker = Path.Combine(root, "synthetic.marker");
        if (!File.Exists(marker)) return 2;
        string selected = File.ReadAllText(marker);
        if (selected == "failed-child") return 7;
        if (selected == "missing-result") return 0;
        if (selected == "initializer-temp")
        {
            string expected = Path.Combine(root, "admin", "temp");
            if (Environment.GetEnvironmentVariable("TEMP") != expected
                || Environment.GetEnvironmentVariable("TMP") != expected) return 3;
            File.WriteAllText(Path.Combine(expected, "fixture-output"), "temporary write verified");
            return 0;
        }
        return 2;
    }
}
