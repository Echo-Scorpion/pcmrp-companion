using System;
using System.Collections.Specialized;
using System.Configuration;
using System.IO;
using Pcmrp.BridgeProof;
using Pcmrp.BridgeSigning;

static partial class IisBridgeTests
{
    private static void EnrollmentReject(Action action)
    {
        bool rejected = false;
        try { action(); }
        catch (Exception error) when (error is ConfigurationErrorsException || error is ArgumentException || error is IOException)
        { rejected = true; }
        Check(rejected, "invalid or unavailable enrollment rejected");
        passed++;
    }

    private static void Enrollment(string root)
    {
        if (!Path.IsPathRooted(root) || !Directory.Exists(root) || Directory.GetFileSystemEntries(root).Length != 0)
            throw new ArgumentException("Enrollment fixture needs an empty owned directory.");
        root = Path.GetFullPath(root); // Expand Windows' temporary 8.3 alias in this fixture.
        foreach (var purpose in new[] { AssertionPurpose.BridgeProof, AssertionPurpose.PolicyPilot, AssertionPurpose.CompanionService })
        {
            bool pilot = purpose == AssertionPurpose.PolicyPilot;
            bool service = purpose == AssertionPurpose.CompanionService;
            string prefix = service ? "Companion" : pilot ? "Pilot" : "Proof";
            string pathKey = service ? "CompanionAudiencePath" : pilot ? "PilotAudiencePath" : "ProofBootAudiencePath";
            string path = Path.Combine(root, prefix + "-audience.txt");
            string audience = (service ? "urn:pcmrp:companion:" : pilot ? "urn:pcmrp:policy:" : "urn:pcmrp:python-bridge-proof:") + new string('a', 32);
            var settings = new NameValueCollection {
                { prefix + "PublicAuthority", "fixture.invalid:18447" },
                { pathKey, path },
                { prefix + "SigningCertificate", new string('A', 40) },
                { prefix + "BackendOrigin", "https://127.0.0.1:18446/" },
                { prefix + "BackendCertificateSha256", new string('B', 64) }
            };
            File.WriteAllText(path, audience);
            using (var enrollment = new BridgeEnrollment(settings, purpose))
            {
                Check(enrollment.Authority == "fixture.invalid:18447" && enrollment.ReadAudience() == audience, "enrolled purpose");
                passed++;
                foreach (string invalid in new[] { "", audience + "\n", new string('x', 129),
                    (pilot ? "urn:pcmrp:python-bridge-proof:" : "urn:pcmrp:policy:") + new string('a', 32) })
                {
                    File.WriteAllText(path, invalid);
                    EnrollmentReject(() => enrollment.ReadAudience());
                }
                File.Delete(path);
                EnrollmentReject(() => enrollment.ReadAudience());
            }
            foreach (string name in settings.AllKeys)
            {
                var missing = new NameValueCollection(settings);
                missing.Remove(name);
                EnrollmentReject(() => { using (var ignored = new BridgeEnrollment(missing, purpose)) { } });
            }
            // A profile cannot silently fall back to the other site's settings.
            EnrollmentReject(() => { using (var ignored = new BridgeEnrollment(settings,
                pilot ? AssertionPurpose.BridgeProof : AssertionPurpose.PolicyPilot)) { } });
            var relative = new NameValueCollection(settings);
            relative[pathKey] = "audience.txt";
            EnrollmentReject(() => { using (var ignored = new BridgeEnrollment(relative, purpose)) { } });
        }
    }
}
