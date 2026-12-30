using System;
using System.Collections.Generic;
using System.Linq;
using System.Text;
using Companion.BomWriter;

namespace Companion.Purchasing
{
    sealed class Row : Dictionary<string, object>
    {
        public Row() : base(StringComparer.OrdinalIgnoreCase) { }
        public string Text(string field) { return Convert.ToString(this[field], Rules.Inv).TrimEnd(); }
        public decimal Value(string field) { return Convert.ToDecimal(this[field] ?? 0m, Rules.Inv); }
        public bool Yes(string field) { return Convert.ToBoolean(this[field] ?? false, Rules.Inv); }
        public string Fingerprint()
        {
            var text = new StringBuilder();
            foreach (string name in Keys.OrderBy(k => k, StringComparer.Ordinal)) {
                object v = this[name];
                string s = v is DateTime ? ((DateTime)v).ToString("O", Rules.Inv)
                    : v == null ? "" : Convert.ToString(v, Rules.Inv).TrimEnd();
                text.Append(name).Append(':').Append(s.Length).Append(':').Append(s);
            }
            return Model.Digest(text.ToString());
        }
    }
}
