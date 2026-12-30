using System;
using System.Collections.Generic;
using System.Security.Cryptography;
using Pcmrp.BridgeSigning;

namespace Pcmrp.BridgeProof
{
    internal static class Signer
    {
        internal const string Contract = "bridge-proof-1";

        // The eventual IIS caller must supply WindowsIdentity.User.Value.
        // This standalone fixture does not authenticate any Windows person.
        internal static string Sign(RSA privateKey, string audience, string sid,
            string method, string path, byte[] body, string contentType, string probe)
        {
            if (body == null || body.Length > 1024) throw new ArgumentException("Invalid proof body.");
            if (path == "/echo")
            {
                if (method != "POST" || contentType != "application/json" || probe != "1")
                    throw new ArgumentException("Invalid echo request.");
            }
            else if ((path != "/whoami" && path != "/events") || method != "GET"
                || body.Length != 0 || contentType != "" || probe != "")
                throw new ArgumentException("Invalid proof route.");
            return AssertionSigner.Sign(privateKey, AssertionPurpose.BridgeProof, audience, sid,
                new Dictionary<string, object>
                {
                    { "method", method }, { "path", path }, { "body_sha256", AssertionSigner.BodyHash(body) },
                    { "content_type", contentType }, { "contract", Contract }, { "probe", probe }
                });
        }
    }
}
