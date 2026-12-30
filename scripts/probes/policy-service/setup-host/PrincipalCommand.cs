using System;
using System.Collections.Generic;
using System.Globalization;
using System.IO;
using System.Security.Principal;
using System.Text.RegularExpressions;
using System.Web.Script.Serialization;
using Pcmrp.BridgeHost;

namespace Pcmrp.PilotSetup
{
    // Fixed enrolled-person maintenance. No caller-selected SID, SQL or DSN.
    internal sealed class PrincipalCommand
    {
        private readonly string operation, instance, sid, role;
        private readonly long revision;
        private readonly bool enabled;

        internal static bool IsPrincipal(string operation)
        {
            return operation == "ReadPrincipal" || operation == "ChangePrincipal";
        }

        internal PrincipalCommand(string root, string operation, string instance,
            string expectedRevision, string role, string enabled)
        {
            this.operation = operation; this.instance = instance;
            if (operation == "ChangePrincipal")
            {
                if (expectedRevision == null || !Regex.IsMatch(expectedRevision, @"\A[1-9][0-9]{0,18}\z")
                    || !long.TryParse(expectedRevision, NumberStyles.None, CultureInfo.InvariantCulture, out revision)
                    || revision == long.MaxValue || (role != "Administrator" && role != "Operator")
                    || (enabled != "true" && enabled != "false"))
                    throw new ArgumentException("Invalid enrolled-person change.");
                this.role = role; this.enabled = enabled == "true";
            }
            else if (operation != "ReadPrincipal" || expectedRevision != null || role != null || enabled != null)
                throw new ArgumentException("Principal change inputs belong only to ChangePrincipal.");
            string stockroom;
            sid = ReadPeople(root, instance, out stockroom);
            if (stockroom != null && operation == "ChangePrincipal" && role != "Administrator")
                throw new ArgumentException("The two-person pilot has fixed roles.");
        }

        internal static void ValidatePerson(string sid)
        {
            if (sid == null || !Regex.IsMatch(sid, @"\AS-1-5-21-(?:[0-9]{1,10}-){3}[0-9]{1,10}\z")
                || new SecurityIdentifier(sid).Value != sid)
                throw new ArgumentException("Invalid enrolled person.");
        }

        internal static string ReadPeople(string root, string instance, out string stockroom)
        {
            var bootstrap = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(
                HostFiles.Read(Path.Combine(root, "admin", "bootstrap.json"), 16384));
            object value, second;
            bool paired = bootstrap != null && bootstrap.TryGetValue("schema", out value) && Equals(value, "pilot-bootstrap-2");
            if (bootstrap == null || bootstrap.Count != (paired ? 7 : 6)
                || !bootstrap.TryGetValue("schema", out value) || (!paired && !Equals(value, "pilot-bootstrap-1"))
                || !bootstrap.ContainsKey("bootstrap_token") || !bootstrap.ContainsKey("owner_conninfo")
                || !bootstrap.TryGetValue("synthetic", out value) || !Equals(value, true)
                || !bootstrap.TryGetValue("instance_id", out value) || !Equals(value, instance)
                || !bootstrap.TryGetValue("administrator_sid", out value) || !(value is string))
                throw new IOException("Principal enrollment differs from this instance.");
            string administrator = (string)value;
            ValidatePerson(administrator);
            stockroom = null;
            if (paired)
            {
                if (!bootstrap.TryGetValue("stockroom_sid", out second) || !(second is string) || Equals(second, administrator))
                    throw new IOException("Stockroom enrollment requires a separate person.");
                stockroom = (string)second;
                ValidatePerson(stockroom);
            }
            return administrator;
        }

        internal void WriteIntent(string directory)
        {
            var intent = new Dictionary<string, object> {
                {"schema", "pilot-principal-request-1"}, {"synthetic", true}, {"instanceId", instance},
                {"operation", operation}, {"sid", sid}
            };
            if (operation == "ChangePrincipal")
            {
                intent.Add("expectedRevision", revision); intent.Add("role", role); intent.Add("enabled", enabled);
            }
            HostFiles.WriteNew(Path.Combine(directory, "principal.intent.json"), new JavaScriptSerializer().Serialize(intent));
        }

        internal void Verify(Dictionary<string, object> result)
        {
            bool change = operation == "ChangePrincipal";
            object value;
            if (result.Count != (change ? 8 : 7)
                || !result.TryGetValue("sid", out value) || !Equals(value, sid)
                || !result.TryGetValue("role", out value) || (!Equals(value, "Administrator") && !Equals(value, "Operator"))
                || (change && !Equals(value, role))
                || !result.TryGetValue("enabled", out value) || !(value is bool) || (change && !Equals(value, enabled))
                || !result.TryGetValue("revision", out value) || (!(value is int) && !(value is long))
                || Convert.ToInt64(value) < 1 || (change && Convert.ToInt64(value) != revision + 1))
                throw new IOException("Principal result differs from this request.");
            if (change && (!result.TryGetValue("expectedRevision", out value) || (!(value is int) && !(value is long))
                || Convert.ToInt64(value) != revision))
                throw new IOException("Principal revision differs from this request.");
        }
    }
}
