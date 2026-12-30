using System;
using System.Text.RegularExpressions;
using Pcmrp.BridgeSigning;

namespace Pcmrp.PolicyBridge
{
    // Mirrors Python BoundRequest. It never accepts an actor, role, endpoint or
    // signing profile from HTTP. The IIS owner must supply WindowsIdentity's SID.
    internal sealed class PilotRequest : ApiRequest
    {
        private const string ReportId = @"[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
        internal PilotRequest(string method, string path, byte[] bytes, string contentType,
            string contract, string cursor, string commandId)
            : base(AssertionPurpose.PolicyPilot, 4096, method, path, bytes, contentType, contract, cursor, commandId)
        {
            if (contract != "pilot-v1" && contract != "pilot-v2")
                throw new ArgumentException("Unsupported pilot contract.");
            bool areas = contract == "pilot-v2" && path == "/inventory-areas";
            bool read = method == "GET" && (path == "/policy" || path == "/events" || areas
                || (contract == "pilot-v2" && Regex.IsMatch(path, @"\A/inventory-areas/history/[1-9][0-9]{0,17}\z"))
                || Regex.IsMatch(path, @"\A/reports/" + ReportId + @"(/artifact)?\z"));
            bool write = method == "POST" && (path == "/policy" || path == "/reports" || areas
                || Regex.IsMatch(path, @"\A/reports/" + ReportId + @"/retry\z"));
            if (!read && !write) throw new ArgumentException("Invalid pilot route.");
            if (write) RequirePost(true);
            else RequireGet();
        }
    }
}
