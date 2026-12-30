using System.IO;
using System.Runtime.InteropServices;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;

namespace Companion.Vault;

// Windows verifies the embedded signature. Retrieve its selected signer from
// that very verification, not a certificate parsed separately from the file.
internal static class PublisherCheck
{
    const int UntrustedRoot = unchecked((int)0x800B0109);
    const uint NoUI = 2, FileChoice = 1, Verify = 1, Close = 2, CacheOnly = 0x1000;
    static readonly Guid VerifyEmbedded = new("00AAC56B-CD44-11D0-8CC2-00C04FC295EE");

    [StructLayout(LayoutKind.Sequential)]
    struct FileInfo
    {
        internal uint Size;
        internal IntPtr Path, Handle, Subject;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct TrustData
    {
        internal uint Size;
        internal IntPtr Policy, Client;
        internal uint UserInterface, Revocation, SubjectType;
        internal IntPtr File;
        internal uint Action;
        internal IntPtr State, Url;
        internal uint ProviderFlags, Context;
        internal IntPtr SignatureSettings;
    }

    [StructLayout(LayoutKind.Sequential)]
    struct ProviderCertificate
    {
        // Only the documented leading fields are accessed.
        internal uint Size;
        internal IntPtr Certificate;
    }

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("wintrust.dll", ExactSpelling = true)]
    static extern int WinVerifyTrust(IntPtr window, in Guid action, ref TrustData data);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("wintrust.dll", ExactSpelling = true)]
    static extern IntPtr WTHelperProvDataFromStateData(IntPtr state);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("wintrust.dll", ExactSpelling = true)]
    static extern IntPtr WTHelperGetProvSignerFromChain(IntPtr provider, uint signer, int counter, uint index);

    [DefaultDllImportSearchPaths(DllImportSearchPath.System32)]
    [DllImport("wintrust.dll", ExactSpelling = true)]
    static extern IntPtr WTHelperGetProvCertFromChain(IntPtr signer, uint index);

    internal static bool SamePublisher(string extension, string desktop)
    {
        try
        {
            var current = Signer(extension);
            return current != null && current == Signer(desktop);
        }
        catch (Exception) { return false; }
    }

    static string? Signer(string path)
    {
        using var input = new FileStream(path, FileMode.Open, FileAccess.Read, FileShare.Read);
        var data = new TrustData {
            Size = (uint)Marshal.SizeOf<TrustData>(), UserInterface = NoUI,
            SubjectType = FileChoice, Action = Verify, ProviderFlags = CacheOnly
        };
        var file = new FileInfo {
            Size = (uint)Marshal.SizeOf<FileInfo>(),
            Handle = input.SafeFileHandle.DangerousGetHandle(),
            Path = Marshal.StringToCoTaskMemUni(path)
        };
        try
        {
            data.File = Marshal.AllocHGlobal((int)file.Size);
            Marshal.StructureToPtr(file, data.File, false);
            int status = WinVerifyTrust(new IntPtr(-1), in VerifyEmbedded, ref data);
            if (data.State == IntPtr.Zero || (status != 0 && status != UntrustedRoot)) return null;

            var provider = WTHelperProvDataFromStateData(data.State);
            if (provider == IntPtr.Zero) return null;
            var signer = WTHelperGetProvSignerFromChain(provider, 0, 0, 0);
            if (signer == IntPtr.Zero) return null;
            var pointer = WTHelperGetProvCertFromChain(signer, 0);
            if (pointer == IntPtr.Zero) return null;
            var info = Marshal.PtrToStructure<ProviderCertificate>(pointer);
            if (info.Size < Marshal.SizeOf<ProviderCertificate>() || info.Certificate == IntPtr.Zero) return null;
            using var certificate = new X509Certificate2(info.Certificate);
            // Preserve the installed desktop rule. The only chain exception is
            // a self-issued private root and the pinned pair must still match.
            if (status == UntrustedRoot && certificate.Subject != certificate.Issuer) return null;
            var now = DateTime.UtcNow;
            if (now < certificate.NotBefore.ToUniversalTime() || now >= certificate.NotAfter.ToUniversalTime()) return null;
            if (!certificate.Extensions.OfType<X509EnhancedKeyUsageExtension>()
                    .Any(e => e.EnhancedKeyUsages.Cast<Oid>().Any(oid => oid.Value == "1.3.6.1.5.5.7.3.3")))
                return null;
            return certificate.GetCertHashString(HashAlgorithmName.SHA256);
        }
        finally
        {
            try
            {
                if (data.State != IntPtr.Zero)
                {
                    data.Action = Close;
                    WinVerifyTrust(new IntPtr(-1), in VerifyEmbedded, ref data);
                }
            }
            finally
            {
                Marshal.FreeHGlobal(data.File);
                Marshal.FreeCoTaskMem(file.Path);
            }
        }
    }
}
