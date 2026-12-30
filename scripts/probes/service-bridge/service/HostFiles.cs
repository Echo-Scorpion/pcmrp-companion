using System;
using System.Diagnostics;
using System.IO;
using System.Text;
using System.Threading;

namespace Pcmrp.BridgeHost
{
    internal static class HostFiles
    {
        internal static void Ordinary(string path, bool file)
        {
            if (!Path.IsPathRooted(path) || Path.GetFullPath(path) != path || path.IndexOf('"') >= 0)
                throw new IOException("Invalid host path.");
            FileSystemInfo current = file ? (FileSystemInfo)new FileInfo(path) : new DirectoryInfo(path);
            if (!current.Exists) throw new IOException("Missing host path.");
            for (; current != null; current = current is FileInfo ? ((FileInfo)current).Directory : ((DirectoryInfo)current).Parent)
                if ((current.Attributes & FileAttributes.ReparsePoint) != 0) throw new IOException("Linked host path.");
        }

        internal static string Read(string path, int limit)
        {
            Ordinary(path, true);
            using (var stream = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.ReadWrite))
            {
                if (stream.Length < 1 || stream.Length > limit) throw new IOException("Invalid host metadata size.");
                byte[] bytes = new byte[limit + 1];
                int count = 0, received;
                while (count < bytes.Length && (received = stream.Read(bytes, count, bytes.Length - count)) != 0) count += received;
                if (count < 1 || count > limit) throw new IOException("Invalid host metadata size.");
                return new UTF8Encoding(false, true).GetString(bytes, 0, count);
            }
        }

        internal static void WriteNew(string path, string value)
        {
            Ordinary(Path.GetDirectoryName(path), false);
            byte[] bytes = new UTF8Encoding(false).GetBytes(value);
            using (var output = new FileStream(path, FileMode.CreateNew, FileAccess.Write, FileShare.None))
            { output.Write(bytes, 0, bytes.Length); output.Flush(true); }
        }

        internal static void Publish(string path, string value, Action<string, string> replace = null)
        {
            if (replace == null) replace = (source, destination) => File.Replace(source, destination, null);
            string pending = path + ".next";
            WriteNew(pending, value);
            var deadline = Stopwatch.StartNew();
            while (true)
            {
                try
                {
                    if (File.Exists(path)) { Ordinary(path, true); replace(pending, path); }
                    else File.Move(pending, path);
                    return;
                }
                catch (IOException error)
                {
                    int code = error.HResult & 0xffff;
                    // ReplaceFile error 1175 preserves both original names, so the same
                    // replacement can be retried. Errors 1176/1177 may have renamed or
                    // removed the destination and must retain their failure evidence.
                    if ((code != 32 && code != 33 && code != 1175) || deadline.ElapsedMilliseconds >= 500) throw;
                    Thread.Sleep(25);
                }
            }
        }
    }
}
