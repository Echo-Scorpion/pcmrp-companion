using System;
using System.Collections.Specialized;
using System.Configuration;
using System.IO;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Text;
using System.Text.RegularExpressions;
using Pcmrp.BridgeSigning;

namespace Pcmrp.BridgeProof
{
    // Administrator-enrolled files and certificate identity. Neither an HTTP
    // field nor the authenticated person's profile selects these resources.
    internal sealed class BridgeEnrollment : IDisposable
    {
        internal readonly string Authority;
        internal readonly BackendTransport Transport;
        private readonly string audiencePath, audiencePrefix, thumbprint;

        internal BridgeEnrollment(NameValueCollection settings, AssertionPurpose purpose)
        {
            string prefix, pathKey;
            switch (purpose)
            {
                case AssertionPurpose.BridgeProof:
                    prefix = "Proof";
                    pathKey = "ProofBootAudiencePath";
                    audiencePrefix = "urn:pcmrp:python-bridge-proof:";
                    break;
                case AssertionPurpose.PolicyPilot:
                    prefix = "Pilot";
                    pathKey = "PilotAudiencePath";
                    audiencePrefix = "urn:pcmrp:policy:";
                    break;
                case AssertionPurpose.CompanionService:
                    prefix = "Companion";
                    pathKey = "CompanionAudiencePath";
                    audiencePrefix = "urn:pcmrp:companion:";
                    break;
                default: throw new ConfigurationErrorsException("Invalid bridge purpose.");
            }
            Authority = settings[prefix + "PublicAuthority"];
            Uri origin;
            if (!Uri.TryCreate("https://" + Authority + "/", UriKind.Absolute, out origin)
                || origin.Authority != Authority || origin.UserInfo != ""
                || origin.AbsolutePath != "/" || origin.Query != "" || origin.Fragment != "")
                throw new ConfigurationErrorsException("Invalid bridge authority.");
            audiencePath = settings[pathKey];
            if (String.IsNullOrEmpty(audiencePath) || !Regex.IsMatch(audiencePath, @"\A[A-Za-z]:\\")
                || Path.GetFullPath(audiencePath) != audiencePath)
                throw new ConfigurationErrorsException("Invalid bridge audience path.");
            thumbprint = settings[prefix + "SigningCertificate"];
            if (thumbprint == null || !Regex.IsMatch(thumbprint, @"\A[0-9A-F]{40}\z"))
                throw new ConfigurationErrorsException("Invalid bridge signing enrollment.");
            Transport = new BackendTransport(settings[prefix + "BackendOrigin"], settings[prefix + "BackendCertificateSha256"],
                purpose == AssertionPurpose.CompanionService);
        }

        internal string Sign(Func<RSA, string, string> createAssertion)
        {
            string audience = ReadAudience();
            using (var store = new X509Store(StoreName.My, StoreLocation.LocalMachine))
            {
                store.Open(OpenFlags.ReadOnly | OpenFlags.OpenExistingOnly);
                var certificates = store.Certificates.Find(X509FindType.FindByThumbprint, thumbprint, false);
                try
                {
                    if (certificates.Count != 1 || !certificates[0].HasPrivateKey
                        || DateTime.UtcNow < certificates[0].NotBefore.ToUniversalTime()
                        || DateTime.UtcNow >= certificates[0].NotAfter.ToUniversalTime())
                        throw new CryptographicException("Signing enrollment unavailable.");
                    using (var key = certificates[0].GetRSAPrivateKey()) return createAssertion(key, audience);
                }
                finally { foreach (var certificate in certificates) certificate.Dispose(); }
            }
        }

        internal string ReadAudience()
        {
            using (var input = new FileStream(audiencePath, FileMode.Open, FileAccess.Read, FileShare.Read | FileShare.Delete))
            {
                var bytes = new byte[129];
                int count = 0;
                while (count < bytes.Length)
                {
                    int read = input.Read(bytes, count, bytes.Length - count);
                    if (read == 0) break;
                    count += read;
                }
                if (count == bytes.Length) throw new IOException("Bridge audience too large.");
                string audience = Encoding.ASCII.GetString(bytes, 0, count);
                if (!Regex.IsMatch(audience, @"\A" + Regex.Escape(audiencePrefix) + @"[0-9a-f]{32}\z"))
                    throw new IOException("Bridge audience unavailable.");
                return audience;
            }
        }

        public void Dispose() { Transport.Dispose(); }
    }
}
