using System;
using System.Collections.Generic;
using System.Globalization;
using System.Security.Cryptography;

namespace Pcmrp.BridgeSigning
{
    // Concrete surfaces validate their named routes before an instance escapes.
    internal abstract class ApiRequest
    {
        internal readonly string Method, Path, ContentType, Contract, Cursor, CommandId;
        private readonly byte[] body;
        private readonly AssertionPurpose purpose;

        protected ApiRequest(AssertionPurpose purpose, int maximumBody, string method, string path,
            byte[] bytes, string contentType, string contract, string cursor, string commandId)
        {
            if (method == null || path == null || contentType == null || contract == null
                || cursor == null || commandId == null || bytes == null || bytes.Length > maximumBody)
                throw new ArgumentException("Invalid API request fields.");
            this.purpose = purpose;
            Method = method; Path = path; ContentType = contentType;
            Contract = contract; Cursor = cursor; CommandId = commandId;
            body = (byte[])bytes.Clone();
        }

        protected void RequirePost(bool commandRequired)
        {
            Guid command;
            if (ContentType != "application/json" || body.Length == 0 || Cursor != ""
                || (commandRequired
                    ? !Guid.TryParseExact(CommandId, "D", out command) || command.ToString("D") != CommandId
                    : CommandId != ""))
                throw new ArgumentException("Invalid API POST fields.");
        }

        protected void RequireGet()
        {
            if (body.Length != 0 || ContentType != "" || CommandId != "")
                throw new ArgumentException("Invalid API GET fields.");
            if (Cursor != "")
            {
                long value;
                if ((Path != "/events" && Path != "/events/poll") || !Int64.TryParse(Cursor, NumberStyles.None, CultureInfo.InvariantCulture, out value)
                    || value < 0 || value.ToString(CultureInfo.InvariantCulture) != Cursor)
                    throw new ArgumentException("Invalid API cursor.");
            }
        }

        internal byte[] CopyBody() { return (byte[])body.Clone(); }

        internal string Sign(RSA key, string audience, string authenticatedSid)
        {
            return AssertionSigner.Sign(key, purpose, audience, authenticatedSid, new Dictionary<string, object> {
                { "method", Method }, { "path", Path }, { "body_sha256", AssertionSigner.BodyHash(body) },
                { "content_type", ContentType }, { "contract", Contract }, { "cursor", Cursor }, { "command_id", CommandId }
            });
        }
    }
}
