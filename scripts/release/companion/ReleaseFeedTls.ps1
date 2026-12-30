# Windows PowerShell calls the TLS callback on a network thread without a PowerShell runspace.
function Set-CompanionFeedCertificate($Handler, [string]$Pin) {
    if (-not $Pin) { return }
    if ($Pin -cnotmatch '^[A-F0-9]{64}$') { throw 'Invalid release feed certificate fingerprint.' }
    if (-not ('CompanionRelease.FeedTls' -as [type])) {
        Add-Type -ReferencedAssemblies ([Net.Http.HttpClient].Assembly.Location) -TypeDefinition @'
using System;
using System.Net.Http;
using System.Net.Security;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
namespace CompanionRelease {
    public static class FeedTls {
        public static Func<HttpRequestMessage, X509Certificate2, X509Chain, SslPolicyErrors, bool> ForPin(string pin) {
            return (request, certificate, chain, errors) => {
                if (errors == SslPolicyErrors.None) return true;
                if (errors != SslPolicyErrors.RemoteCertificateChainErrors || certificate == null || chain == null) return false;
                if (chain.ChainElements.Count != 1 || chain.ChainStatus.Length == 0 || certificate.Subject != certificate.Issuer) return false;
                foreach (var status in chain.ChainStatus) {
                    if (status.Status != X509ChainStatusFlags.UntrustedRoot) return false;
                }
                var now = DateTime.UtcNow;
                if (now < certificate.NotBefore.ToUniversalTime() || now >= certificate.NotAfter.ToUniversalTime()) return false;
                using (var sha = SHA256.Create()) {
                    return BitConverter.ToString(sha.ComputeHash(certificate.RawData)).Replace("-", "") == pin;
                }
            };
        }
    }
}
'@
    }
    $Handler.ServerCertificateCustomValidationCallback = [CompanionRelease.FeedTls]::ForPin($Pin)
}

function Receive-CompanionFile([uri]$Uri, [string]$Target, [long]$Limit, [switch]$AllowUnpublished, [string]$CertificateSha256=$feedCertificate) {
    Add-Type -AssemblyName System.Net.Http
    $handler = [Net.Http.HttpClientHandler]::new()
    $handler.AllowAutoRedirect = $false
    Set-CompanionFeedCertificate $handler $CertificateSha256
    $http = [Net.Http.HttpClient]::new($handler)
    $deadline = [Threading.CancellationTokenSource]::new([TimeSpan]::FromMinutes(9))
    try {
        $response = $http.GetAsync($Uri, [Net.Http.HttpCompletionOption]::ResponseHeadersRead, $deadline.Token).GetAwaiter().GetResult()
        try {
            if ($AllowUnpublished -and [int]$response.StatusCode -eq 404) { return $false }
            if ([int]$response.StatusCode -ne 200 -or $response.Content.Headers.ContentLength -gt $Limit) { throw 'Unexpected release server response.' }
            $inputStream = $response.Content.ReadAsStreamAsync().GetAwaiter().GetResult()
            $output = [IO.File]::Open($Target, [IO.FileMode]::CreateNew, [IO.FileAccess]::Write, [IO.FileShare]::None)
            try {
                $buffer = [byte[]]::new(65536)
                while (($count = $inputStream.ReadAsync($buffer, 0, $buffer.Length, $deadline.Token).GetAwaiter().GetResult()) -gt 0) {
                    if ($output.Length + $count -gt $Limit) { throw 'Release download exceeds its signed size limit.' }
                    $output.Write($buffer, 0, $count)
                }
            } finally { $output.Dispose(); $inputStream.Dispose() }
        } finally { $response.Dispose() }
    } finally { $deadline.Dispose(); $http.Dispose() }
    return $true
}
