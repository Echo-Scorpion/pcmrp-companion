// Standalone entry point. Accept no release command, journal or company path.
using System;
using System.IO;

namespace Companion.BomWriter
{
    static class SyntheticJournal
    {
        static int Main()
        {
            try { Probe(); return 0; }
            catch (PathTooLongException) { Console.WriteLine("PathTooLongException"); return 5; }
        }
        static void Probe()
        {
            string root = FileGuards.SafePath(Directory.GetCurrentDirectory());
            string id = new Guid("12345678-1234-1234-1234-123456789012").ToString("D");
            foreach (int length in new[] { 188, 199, 211 })
            {
                string folder = Path.Combine(root, new string('j', length - root.Length - 1));
                if (Directory.Exists(folder)) throw new InvalidOperationException("fixture exists");
                Directory.CreateDirectory(folder);
                foreach (string suffix in new[] { ".intent", ".committed" })
                {
                    string path = FileGuards.SafePath(Path.Combine(folder, id + suffix));
                    string hash = new string('d', 64);
                    Program.Record(path, hash);
                    // An identical retry must not even rewrite the file.
                    using (File.Open(path, FileMode.Open, FileAccess.Read, FileShare.Read))
                    {
                        Program.Record(path, hash);
                        try
                        {
                            Program.Record(path, new string('e', 64));
                            throw new InvalidOperationException("accepted a different payload");
                        }
                        catch (Guard e)
                        {
                            if (e.Status != "conflict" || e.Message != "changed_operation") throw;
                        }
                    }
                }
            }
        }
    }
}
