using System;
using System.Collections.Generic;
using System.IO;
using System.Linq;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Text;
using Microsoft.Win32.SafeHandles;

namespace Companion.BomWriter
{
    static class FileGuards
    {
        static readonly string[] Required = { "BOM.DBF", "BOM.FPT", "BOM.CDX", "BOMPROOT.IDX", "RTMPLATE.DBF", "RTMPLATE.CDX", "RTMPLATE.IDX", "PARTMAST.DBF", "PARTMAST.FPT", "PARTMAST.CDX" };
        [StructLayout(LayoutKind.Sequential)]
        struct FileInfoByHandle
        {
            public uint attributes;
            public System.Runtime.InteropServices.ComTypes.FILETIME creation, access, write;
            public uint volume, high, low, links, indexHigh, indexLow;
        }
        [DllImport("kernel32.dll", SetLastError = true)]
        static extern bool GetFileInformationByHandle(SafeFileHandle h, out FileInfoByHandle info);

        public static string SafePath(string name)
        {
            if (String.IsNullOrEmpty(name) || name.Length < 3 || name[1] != ':' || !(name[2] == '\\' || name[2] == '/') ||
                name.IndexOf(':', 2) >= 0 || name.Split('\\', '/').Any(t => t == ".." || t == "."))
                throw new Guard("untrusted_path");
            string full = Path.GetFullPath(name).TrimEnd('\\');
            string root = Path.GetPathRoot(full);
            if (!String.Equals(full, name, StringComparison.OrdinalIgnoreCase) ||
                full.Substring(root.Length).Split('\\').Any(s => s.Length == 0 || s.TrimEnd(' ', '.') != s || s.Contains("~")) ||
                full.Length <= root.Length ||
                new DriveInfo(root).DriveType != DriveType.Fixed)
                throw new Guard("untrusted_path");
            for (string p = full; p != null; p = Path.GetDirectoryName(p))
                if ((File.Exists(p) || Directory.Exists(p)) && (File.GetAttributes(p) & FileAttributes.ReparsePoint) != 0)
                    throw new Guard("untrusted_path");
            return full;
        }
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern SafeFileHandle CreateFile(string path, uint access, uint share, IntPtr security,
                                                uint creation, uint flags, IntPtr template);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        static extern uint GetFinalPathNameByHandle(SafeFileHandle handle, StringBuilder name, uint size, uint flags);

        // Pin the particular company directory, even if its name is reused after enrollment.
        // Omitting FILE_SHARE_DELETE also holds that identity across the native transaction.
        public static SafeFileHandle PinDirectory(string path, string expected)
        {
            var handle = CreateFile(SafePath(path), 0x80, 3, IntPtr.Zero, 3, 0x02200000, IntPtr.Zero);
            FileInfoByHandle info;
            var resolved = new StringBuilder(32768);
            if (!handle.IsInvalid && GetFileInformationByHandle(handle, out info) &&
                (info.attributes & 0x410) == 0x10 &&
                GetFinalPathNameByHandle(handle, resolved, (uint)resolved.Capacity, 0) > 0 &&
                String.Equals(resolved.ToString(), @"\\?\" + path, StringComparison.OrdinalIgnoreCase) &&
                String.Format("{0:X8}:{1:X8}{2:X8}", info.volume, info.indexHigh, info.indexLow) == expected)
                return handle;
            handle.Dispose();
            throw new Guard("company_identity_changed");
        }
        public static FileStream ReadSingleFile(string path)
        {
            return ReadMember(path, FileShare.Read);
        }
        internal static FileStream ReadSharedMember(string path)
        {
            return ReadMember(path, FileShare.ReadWrite);
        }
        static FileStream ReadMember(string path, FileShare share)
        {
            var stream = new FileStream(SafePath(path), FileMode.Open, FileAccess.Read, share);
            FileInfoByHandle info;
            if (GetFileInformationByHandle(stream.SafeFileHandle, out info) && info.links == 1) return stream;
            stream.Dispose();
            throw new Guard("untrusted_path");
        }
        public static void Separate(string data, string journal)
        {
            if (!Directory.Exists(data) || !Directory.Exists(journal) ||
                (data + "\\").StartsWith(journal + "\\", StringComparison.OrdinalIgnoreCase) ||
                (journal + "\\").StartsWith(data + "\\", StringComparison.OrdinalIgnoreCase))
                throw new Guard("untrusted_path");
        }
        static byte[] Prefix(string path, int count)
        {
            using (var s = ReadSharedMember(path))
            {
                var buffer = new byte[count];
                if (s.Read(buffer, 0, buffer.Length) != buffer.Length)
                    throw new Guard("unsupported_native_schema");
                return buffer;
            }
        }
        static void CheckDbf(string path, string[] names, int[] widths)
        {
            var baseHeader = Prefix(path, 32);
            if (baseHeader[0] != 0x30 || baseHeader[29] != 3)
                throw new Guard("unsupported_native_schema");
            int n = BitConverter.ToUInt16(baseHeader, 8);
            var header = Prefix(path, n);
            int off = 32;
            var fields = new List<string>();
            for (; off + 32 <= header.Length && header[off] != 13; off += 32)
            {
                string name = Encoding.ASCII.GetString(header, off, 11).TrimEnd('\0');
                fields.Add(name);
                if (names == null)
                    continue;
                int j = fields.Count - 1;
                string type = name == "QTY" || name == "ITEMNO" ? "N" : name == "REFDESMEMO" ? "M" : name == "SDATE" || name == "EDATE" ? "D" : "C";
                if (j >= names.Length || names[j] != name || header[off + 11] != (byte)type[0] ||
                   header[off + 16] != widths[j] || header[off + 17] != (name == "QTY" ? 4 : 0))
                    throw new Guard("unsupported_native_schema");
            }
            if ((names != null && fields.Count != names.Length) || off >= header.Length || header[off] != 13 ||
                header.Skip(off + 1).Any(b => b != 0))
                throw new Guard("unsupported_native_schema");
        }
        public static void Qualify(string dir)
        {
            foreach (string f in Required)
                Prefix(Path.Combine(dir, f), 16);
            CheckDbf(Path.Combine(dir, "BOM.DBF"), Model.Fields, Model.Widths.Select(x => x == 1024 * 1024 ? 4 : x).ToArray());
            CheckDbf(Path.Combine(dir, "RTMPLATE.DBF"), new[] { "BOMNO" }.Concat(Model.Comments).ToArray(), new[] { 31 }.Concat(Enumerable.Repeat(78, 20)).ToArray());
            CheckDbf(Path.Combine(dir, "PARTMAST.DBF"), null, null);
        }
        public static void CheckDesignMaster(string dir)
        {
            string file = Path.Combine(dir, "PARTMAST.DBF");
            var prefix = Prefix(file, 32);
            var fields = Prefix(file, BitConverter.ToUInt16(prefix, 8)).Skip(32).ToArray();
            using (var hash = SHA256.Create())
                if (BitConverter.ToString(hash.ComputeHash(fields)).Replace("-", "") !=
                    "8139E07032D22A9DB75BFE3D4199456C48930E44E61171EA59414BE07DD41A58")
                    throw new Guard("unsupported_master_schema");
        }

        public static FileStream PreserveLegacyIndex(string dir, string name, string digest)
        {
            var file = new FileStream(SafePath(Path.Combine(dir, name)), FileMode.Open, FileAccess.Read, FileShare.Read);
            try
            {
                using (var hash = SHA256.Create())
                    if (BitConverter.ToString(hash.ComputeHash(file)).Replace("-", "") != digest)
                        throw new Guard("unexpected_legacy_index");
                return file;
            }
            catch { file.Dispose(); throw; }
        }
    }
}
