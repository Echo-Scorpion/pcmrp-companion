using System;
using System.Collections.Generic;
using System.Globalization;
using System.Security.Cryptography;
using System.Text.RegularExpressions;
using Microsoft.IdentityModel.JsonWebTokens;
using Microsoft.IdentityModel.Tokens;

namespace Pcmrp.BridgeSigning
{
    internal enum AssertionPurpose { BridgeProof, PolicyPilot, CompanionService }

    // Shared cryptographic/identity rules; each request owner validates its own
    // fixed routes and body limits before supplying the exact bound fields.
    internal static class AssertionSigner
    {
        internal static string Sign(RSA key, AssertionPurpose purpose, string audience,
            string sid, IDictionary<string, object> bindings)
        {
            if (key == null || key.KeySize < 2048 || key.KeySize > 4096)
                throw new ArgumentException("Invalid bridge signing key.");
            string issuer, tokenType, keyId, audiencePrefix;
            string[] fields;
            switch (purpose)
            {
                case AssertionPurpose.BridgeProof:
                    issuer = "urn:pcmrp:windows-bridge-proof";
                    tokenType = "pcmrp-bridge-proof+jwt";
                    keyId = "proof-rsa-1";
                    audiencePrefix = "urn:pcmrp:python-bridge-proof:";
                    fields = new[] { "method", "path", "body_sha256", "content_type", "contract", "probe" };
                    break;
                case AssertionPurpose.PolicyPilot:
                    issuer = "urn:pcmrp:windows-pilot";
                    tokenType = "pcmrp-pilot+jwt";
                    keyId = "pilot-rsa-1";
                    audiencePrefix = "urn:pcmrp:policy:";
                    fields = new[] { "method", "path", "body_sha256", "content_type", "contract", "cursor", "command_id" };
                    break;
                case AssertionPurpose.CompanionService:
                    issuer = "urn:pcmrp:windows-service";
                    tokenType = "pcmrp-service+jwt";
                    keyId = "service-rsa-1";
                    audiencePrefix = "urn:pcmrp:companion:";
                    fields = new[] { "method", "path", "body_sha256", "content_type", "contract", "cursor", "command_id" };
                    break;
                default: throw new ArgumentException("Unknown bridge assertion purpose.");
            }
            if (audience == null || !Regex.IsMatch(audience, @"\A" + Regex.Escape(audiencePrefix) + @"[0-9a-f]{32}\z"))
                throw new ArgumentException("Invalid bridge audience.");
            bool managed = purpose == AssertionPurpose.CompanionService && sid != null &&
                (sid == "auth:signin" || Regex.IsMatch(sid, @"\Asession:[a-f0-9]{64}\z"));
            if (sid == null || (!managed && !Regex.IsMatch(sid, @"\AS-1-5-21-(?:[0-9]{1,10}-){3}[0-9]{1,10}\z"))
                || (purpose == AssertionPurpose.CompanionService && sid.StartsWith("S-1-5-21-0-0-1-", StringComparison.Ordinal)))
                throw new ArgumentException("Invalid bridge SID.");
            var components = sid.Split('-');
            for (int index = 4; index < components.Length; index++)
            {
                uint value;
                if (!UInt32.TryParse(components[index], NumberStyles.None, CultureInfo.InvariantCulture, out value)
                    || value.ToString(CultureInfo.InvariantCulture) != components[index])
                    throw new ArgumentException("Invalid bridge SID.");
            }
            if (bindings == null || bindings.Count != fields.Length)
                throw new ArgumentException("Invalid bridge binding fields.");
            var claims = new Dictionary<string, object>();
            foreach (string field in fields)
            {
                object value;
                if (!bindings.TryGetValue(field, out value) || !(value is string))
                    throw new ArgumentException("Invalid bridge binding fields.");
                claims.Add(field, value);
            }
            var nonce = new byte[16];
            using (var random = RandomNumberGenerator.Create()) random.GetBytes(nonce);
            claims.Add("sub", sid);
            claims.Add("jti", Hex(nonce));
            var now = DateTime.UtcNow;
            var credentials = new SigningCredentials(new RsaSecurityKey(key) { KeyId = keyId }, SecurityAlgorithms.RsaSha256)
            {
                // The caller owns/disposes its key. Never cache a provider that
                // could outlive that key or use an unrelated signing algorithm.
                CryptoProviderFactory = new CryptoProviderFactory { CacheSignatureProviders = false }
            };
            return new JsonWebTokenHandler().CreateToken(new SecurityTokenDescriptor
            {
                Issuer = issuer, Audience = audience, IssuedAt = now, NotBefore = now,
                Expires = now.AddSeconds(10), TokenType = tokenType,
                SigningCredentials = credentials, Claims = claims
            });
        }

        internal static string BodyHash(byte[] body)
        {
            using (var sha = SHA256.Create()) return Hex(sha.ComputeHash(body));
        }

        private static string Hex(byte[] bytes)
        {
            return BitConverter.ToString(bytes).Replace("-", "").ToLowerInvariant();
        }
    }
}
