using System;
using System.Collections.Generic;
using System.Globalization;
using System.Linq;
using System.Security.Cryptography;
using System.Text;
using System.Web.Script.Serialization;
using Map = System.Collections.Generic.Dictionary<string, object>;

namespace Companion.BomWriter
{
    sealed class Guard : Exception
    {
        public readonly string Status;
        public Guard(string code, string status = "rejected") : base(code) { Status = status; }
    }

    static class Model
    {
        public static readonly JavaScriptSerializer Json = new JavaScriptSerializer { MaxJsonLength = 4 * 1024 * 1024, RecursionLimit = 16 };
        public static readonly CultureInfo Inv = CultureInfo.InvariantCulture;
        public static readonly Encoding FoxText = Encoding.GetEncoding(1252, EncoderFallback.ExceptionFallback, DecoderFallback.ExceptionFallback);
        public static readonly string[] Fields = "BOMNO BOMDESCRI PRODCODE CATINDEX PARTNO ITEMNO QTY PART_ASSY REFDES REFDES2 REFDES3 REFDES4 ALTPART1 ALTPART2 ALTPART3 ALTPART4 ALTPART5 ALTPART6 REFDESMEMO KEYID STAGEBIN PARTDESC SDATE EDATE".Split();
        public static readonly int[] Widths = { 31, 90, 2, 3, 31, 4, 12, 1, 40, 40, 40, 40, 31, 31, 31, 31, 31, 31, 1024 * 1024, 32, 14, 90, 8, 8 };
        public static readonly string[] Comments = Enumerable.Range(1, 20).Select(i => "COMMENT" + i).ToArray();

        public static Map Obj(object o)
        {
            var d = o as Map;
            if (d == null)
                throw new Guard("invalid_shape");
            return d;
        }
        public static object[] List(object o)
        {
            var a = o as object[];
            if (a == null)
                throw new Guard("invalid_shape");
            return a;
        }
        public static void Shape(Map m, params string[] fields)
        {
            if (m.Count != fields.Length || fields.Any(f => !m.ContainsKey(f)))
                throw new Guard("invalid_fields");
        }
        public static string Txt(object o, int width)
        {
            var s = o as string;
            if (s == null || s.IndexOf('\0') >= 0 || FoxText.GetByteCount(s) > width)
                throw new Guard("unrepresentable_text");
            return s;
        }
        public static Map Row(Map raw, string parent)
        {
            Shape(raw, Fields);
            var row = new Map();
            for (int i = 0; i < Fields.Length; i++)
            {
                string f = Fields[i];
                object value = raw[f];
                if (f == "ITEMNO")
                {
                    if (!(value is int) || (int)value < 0 || (int)value > 9999)
                        throw new Guard("invalid_item");
                }
                else if (f == "QTY")
                {
                    string s = value as string;
                    decimal qty;
                    if (s == null || !decimal.TryParse(s, NumberStyles.AllowLeadingSign | NumberStyles.AllowDecimalPoint, Inv, out qty)
                        || qty.ToString("0.0000", Inv) != s || s.Length > 12)
                        throw new Guard("invalid_quantity");
                }
                else if (f == "SDATE" || f == "EDATE")
                {
                    DateTime date;
                    if (value != null && (!DateTime.TryParseExact(value as string, "yyyy-MM-dd", Inv, DateTimeStyles.None, out date)
                       || date == new DateTime(1899, 12, 30)))
                        throw new Guard("invalid_date");
                }
                else
                    Txt(value, Widths[i]);
                row[f] = value;
            }
            if ((string)row["BOMNO"] != parent || String.IsNullOrWhiteSpace((string)row["PARTNO"])
                || !new[] { "A", "P", "L" }.Contains((string)row["PART_ASSY"]))
                throw new Guard("invalid_component");
            return row;
        }
        public static Map State(Map raw, string parent, bool expected)
        {
            if (expected)
                Shape(raw, "kind", "revision", "rows", "header");
            else
                Shape(raw, "rows", "header");
            var result = new Map();
            if (expected)
            {
                result["kind"] = Txt(raw["kind"], 1);
                result["revision"] = Txt(raw["revision"], 3);
            }
            var rows = List(raw["rows"]).Select(r => Row(Obj(r), parent)).ToArray();
            if (rows.Length > 3000 || !rows.Select(r => (int)r["ITEMNO"]).SequenceEqual(rows.Select(r => (int)r["ITEMNO"]).OrderBy(i => i)))
                throw new Guard("invalid_item_order");
            result["rows"] = rows;
            if (raw["header"] == null)
                result["header"] = null;
            else
            {
                var header = List(raw["header"]).Select(v => Txt(v, 78)).ToArray();
                if (header.Length != 20)
                    throw new Guard("invalid_routing");
                result["header"] = header;
            }
            return result;
        }
        public static string Digest(string text)
        {
            using (var h = SHA256.Create())
                return BitConverter.ToString(h.ComputeHash(Encoding.UTF8.GetBytes(text))).Replace("-", "");
        }
        static string NewKey(string operationId, int position)
        {
            return NameKey(operationId, position.ToString(Inv));
        }
        internal static string NameKey(string operationId, string name)
        {
            // RFC 9562 UUIDv5, using the operation UUID in network byte order as the namespace.
            string ns = Guid.Parse(operationId).ToString("N");
            byte[] prefix = Enumerable.Range(0, 16).Select(i => Convert.ToByte(ns.Substring(2 * i, 2), 16)).ToArray();
            using (var sha = SHA1.Create())
            {
                byte[] bytes = sha.ComputeHash(prefix.Concat(Encoding.UTF8.GetBytes(name)).ToArray());
                bytes[6] = (byte)((bytes[6] & 0x0f) | 0x50);
                bytes[8] = (byte)((bytes[8] & 0x3f) | 0x80);
                return BitConverter.ToString(bytes, 0, 16).Replace("-", "");
            }
        }
        public static bool Equal(object left, object right)
        {
            return Json.Serialize(left) == Json.Serialize(right);
        }
        public static Map[] Rows(Map state)
        {
            return (Map[])state["rows"];
        }
        public static void Prepare(Map before, Map after, string operationId, bool allowCopiedOccurrences = false)
        {
            var original = Rows(before);
            var target = Rows(after);
            var ids = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            foreach (var r in original)
            {
                string key = (string)r["KEYID"];
                if (String.IsNullOrWhiteSpace(key) || !ids.Add(key))
                    throw new Guard("ambiguous_key");
            }
            var seen = new HashSet<string>(StringComparer.OrdinalIgnoreCase);
            for (int i = 0; i < target.Length; i++)
            {
                var r = target[i];
                string key = (string)r["KEYID"];
                if (key == "")
                {
                    r["KEYID"] = key = NewKey(operationId, i);
                    if (ids.Contains(key))
                        throw new Guard("key_collision", "conflict");
                }
                else if (!ids.Contains(key))
                    throw new Guard("unknown_key");
                if (!seen.Add(key))
                    throw new Guard("ambiguous_key");
            }
            if (allowCopiedOccurrences) return; // A complete duplicated BOM may contain repeated components and item numbers.
            foreach (string field in new[] { "PARTNO", "ITEMNO" })
            {
                foreach (var group in target.GroupBy(r => Convert.ToString(r[field], Inv), StringComparer.OrdinalIgnoreCase).Where(g => g.Count() > 1))
                {
                    var retained = new HashSet<string>(original.Where(r => String.Equals(Convert.ToString(r[field], Inv), group.Key, StringComparison.OrdinalIgnoreCase))
                        .Select(r => (string)r["KEYID"]), StringComparer.OrdinalIgnoreCase);
                    if (group.Any(r => !retained.Contains((string)r["KEYID"])))
                        throw new Guard(field == "PARTNO" ? "duplicate_part" : "duplicate_item");
                }
            }
        }
        public static Map WithParent(Map before, Map target)
        {
            return new Map { { "kind", before["kind"] }, { "revision", before["revision"] }, { "rows", target["rows"] }, { "header", target["header"] } };
        }
    }
}
