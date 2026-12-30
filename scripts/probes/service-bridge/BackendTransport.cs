using System;
using System.Collections.Generic;
using System.IO;
using System.Net;
using System.Net.Http;
using System.Net.Security;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Threading;
using System.Threading.Tasks;
using Pcmrp.BridgeSigning;
using Pcmrp.CompanionBridge;

namespace Pcmrp.BridgeProof
{
    internal sealed class BackendTransport : IDisposable
    {
        internal const int CompanionShortSlots = 5;
        private readonly HttpClient client;
        private readonly Uri origin;
        private sealed class Limits
        {
            internal readonly int TotalSeconds, HeaderSeconds, IdleSeconds, ChunkBytes;
            internal Limits(int total, int headers, int idle, int chunk)
            { TotalSeconds = total; HeaderSeconds = headers; IdleSeconds = idle; ChunkBytes = chunk; }
            internal static readonly Limits Proof = new Limits(5, 5, 5, 512);
            internal static readonly Limits PilotRequest = new Limits(8, 8, 8, 4096);
            internal static readonly Limits PilotEvents = new Limits(30, 8, 2, 4096);
        }

        internal BackendTransport(string endpoint, string certificateSha256, bool companionFiles = false)
        {
            Uri parsed;
            if (!Uri.TryCreate(endpoint, UriKind.Absolute, out parsed) || parsed.Scheme != "https"
                || parsed.Host != "127.0.0.1" || parsed.AbsolutePath != "/" || parsed.Query != ""
                || parsed.Fragment != "" || parsed.UserInfo != "" || parsed.Port < 1024
                || endpoint != "https://127.0.0.1:" + parsed.Port.ToString(System.Globalization.CultureInfo.InvariantCulture) + "/"
                || certificateSha256 == null || !System.Text.RegularExpressions.Regex.IsMatch(certificateSha256, @"\A[0-9A-F]{64}\z"))
                throw new ArgumentException("Invalid private proof enrollment.");
            origin = parsed;
            var handler = new HttpClientHandler
            {
                AllowAutoRedirect = false,
                UseProxy = false,
                UseCookies = false,
                UseDefaultCredentials = false,
                Credentials = null,
                // Sign-ins, legacy streams and original downloads each keep two.
                MaxConnectionsPerServer = companionFiles ? CompanionShortSlots + 6 : 4,
                AutomaticDecompression = DecompressionMethods.None,
                SslProtocols = SslProtocols.Tls12,
                ServerCertificateCustomValidationCallback = (request, certificate, chain, errors) =>
                    ValidateCertificate(certificate, chain, errors, certificateSha256)
            };
            client = new HttpClient(handler) { Timeout = Timeout.InfiniteTimeSpan };
        }

        // Scoped trust for one retained, self-signed synthetic leaf only. Normal
        // hostname/time/usage/signature checks still apply; no Windows store edit.
        internal static bool ValidateCertificate(X509Certificate2 certificate, X509Chain chain,
            SslPolicyErrors errors, string expected)
        {
            if (certificate == null || chain == null
                || (errors & (SslPolicyErrors.RemoteCertificateNameMismatch | SslPolicyErrors.RemoteCertificateNotAvailable)) != 0)
                return false;
            string observed;
            using (var sha = SHA256.Create()) observed = BitConverter.ToString(sha.ComputeHash(certificate.RawData)).Replace("-", "");
            if (!String.Equals(observed, expected, StringComparison.Ordinal)
                || DateTime.UtcNow < certificate.NotBefore.ToUniversalTime()
                || DateTime.UtcNow >= certificate.NotAfter.ToUniversalTime()
                || chain.ChainElements.Count != 1)
                return false;
            foreach (var status in chain.ChainStatus)
                if (status.Status != X509ChainStatusFlags.NoError && status.Status != X509ChainStatusFlags.UntrustedRoot)
                    return false;
            if (errors != SslPolicyErrors.None && errors != SslPolicyErrors.RemoteCertificateChainErrors) return false;
            bool serverUsage = false;
            bool digitalSignature = false;
            foreach (var extension in certificate.Extensions)
            {
                var usages = extension as X509EnhancedKeyUsageExtension;
                if (usages != null)
                    foreach (var usage in usages.EnhancedKeyUsages)
                        if (usage.Value == "1.3.6.1.5.5.7.3.1") serverUsage = true;
                var keyUsage = extension as X509KeyUsageExtension;
                if (keyUsage != null) digitalSignature = (keyUsage.KeyUsages & X509KeyUsageFlags.DigitalSignature) != 0;
            }
            using (var rsa = certificate.GetRSAPublicKey())
                return serverUsage && digitalSignature && rsa != null && rsa.KeySize >= 2048;
        }

        internal sealed class ResponseHead
        {
            internal readonly int Status, Limit;
            internal readonly string ContentType;
            internal readonly long? DeclaredLength;
            internal readonly Dictionary<string, string> Headers;
            internal ResponseHead(int status, string contentType, int limit, long? length, Dictionary<string, string> headers)
            { Status = status; ContentType = contentType; Limit = limit; DeclaredLength = length; Headers = headers; }
        }

        internal Task Forward(string method, string path, byte[] body, string assertion,
            Func<int, string, CancellationToken, Task> start, Func<byte[], int, CancellationToken, Task> write,
            CancellationToken disconnected)
        {
            if ((path != "/whoami" && path != "/echo" && path != "/events")
                || method != (path == "/echo" ? "POST" : "GET") || body == null || body.Length > 1024)
                throw new ArgumentException("Invalid private proof route.");
            var request = CreateRequest(method, path, assertion);
            request.Headers.Add("X-PCMRP-Contract", Signer.Contract);
            if (path == "/echo")
            {
                request.Headers.Add("X-PCMRP-Probe", "1");
                SetBody(request, body);
            }
            return ForwardCore(request, Limits.Proof,
                response => {
                    if ((int)response.StatusCode != 200) throw new IOException("Private proof response rejected.");
                    return Inspect(response, path == "/events" ? "text/event-stream" : "application/json", 2048, false);
                }, (head, cancellation) => start(head.Status, head.ContentType, cancellation), write, disconnected);
        }

        internal Task ForwardPilot(ApiRequest bound, string assertion,
            Func<ResponseHead, CancellationToken, Task> start, Func<byte[], int, CancellationToken, Task> write,
            CancellationToken disconnected)
        {
            if (!(bound is Pcmrp.PolicyBridge.PilotRequest)) throw new ArgumentException("Missing pilot request.");
            var request = CreateApiRequest(bound, assertion);
            return ForwardCore(request, bound.Path == "/events" ? Limits.PilotEvents : Limits.PilotRequest,
                response => {
                    int status = (int)response.StatusCode;
                    int expected = bound.Method == "POST" && bound.Path.StartsWith("/reports", StringComparison.Ordinal)
                        ? 202 : 200;
                    if (status != expected && status != 400 && status != 401 && status != 403
                        && status != 404 && status != 409 && status != 426 && status != 503)
                        throw new IOException("Private pilot status rejected.");
                    bool events = status == 200 && bound.Path == "/events";
                    bool artifact = status == 200 && bound.Path.EndsWith("/artifact", StringComparison.Ordinal);
                    return Inspect(response, artifact ? "application/pdf" : events ? "text/event-stream" : "application/json",
                        artifact ? 1048576 : events ? 65536 : 8192, artifact);
                }, start, write, disconnected);
        }

        internal Task ForwardService(ApiRequest bound, string assertion,
            Func<ResponseHead, CancellationToken, Task> start, Func<byte[], int, CancellationToken, Task> write,
            CancellationToken disconnected)
        {
            if (!(bound is ServiceRequest)) throw new ArgumentException("Missing service request.");
            var request = CreateApiRequest(bound, assertion);
            return ForwardCore(request, bound.Path == "/events" ? Limits.PilotEvents : Limits.PilotRequest,
                response => {
                    int status = (int)response.StatusCode;
                    if (status != 200 && status != 400 && status != 401 && status != 403 && status != 422 && status != 429
                        && status != 404 && status != 409 && status != 426 && status != 503)
                        throw new IOException("Private service status rejected.");
                    bool events = status == 200 && bound.Path == "/events";
                    return Inspect(response, events ? "text/event-stream" : "application/json",
                        events ? 65536 : 17 * 1024 * 1024, false);
                }, start, write, disconnected);
        }

        private HttpRequestMessage CreateApiRequest(ApiRequest bound, string assertion)
        {
            var request = CreateRequest(bound.Method, bound.Path, assertion);
            request.Headers.Add("X-PCMRP-Contract", bound.Contract);
            if (bound.Cursor != "") request.Headers.Add("Last-Event-ID", bound.Cursor);
            if (bound.CommandId != "") request.Headers.Add("X-PCMRP-Command-Id", bound.CommandId);
            if (bound.Method == "POST") SetBody(request, bound.CopyBody());
            return request;
        }

        private HttpRequestMessage CreateRequest(string method, string path, string assertion)
        {
            if (String.IsNullOrEmpty(assertion) || assertion.Length > 8192)
                throw new ArgumentException("Invalid private assertion.");
            var request = new HttpRequestMessage(new HttpMethod(method), new Uri(origin, path));
            request.Headers.ExpectContinue = false;
            request.Headers.Authorization = new System.Net.Http.Headers.AuthenticationHeaderValue("Bearer", assertion);
            return request;
        }

        private static void SetBody(HttpRequestMessage request, byte[] body)
        {
            request.Content = new ByteArrayContent(body);
            request.Content.Headers.ContentType = new System.Net.Http.Headers.MediaTypeHeaderValue("application/json");
        }

        private static ResponseHead Inspect(HttpResponseMessage response, string expectedType, int limit, bool artifact)
        {
            if (response.Content.Headers.ContentType == null || response.Content.Headers.ContentType.ToString() != expectedType
                || response.Content.Headers.ContentEncoding.Count != 0 || response.Headers.Location != null
                || response.Headers.Contains("Set-Cookie")
                || (response.Content.Headers.ContentLength.HasValue && response.Content.Headers.ContentLength.Value > limit))
                throw new IOException("Private response metadata rejected.");
            var allowedHeaders = new HashSet<string>(StringComparer.OrdinalIgnoreCase)
                { "Date", "Server", "Connection", "Transfer-Encoding", "Cache-Control", "X-Content-Type-Options" };
            if (artifact) { allowedHeaders.Add("X-PCMRP-Artifact-Sha256"); allowedHeaders.Add("X-PCMRP-Artifact-Pages"); }
            foreach (var header in response.Headers)
                if (!allowedHeaders.Contains(header.Key)) throw new IOException("Private response header rejected.");
            foreach (var header in response.Content.Headers)
                if (header.Key != "Content-Type" && header.Key != "Content-Length")
                    throw new IOException("Private response content header rejected.");
            var forwarded = new Dictionary<string, string>();
            if (artifact)
            {
                string hash = SingleHeader(response, "X-PCMRP-Artifact-Sha256");
                string pages = SingleHeader(response, "X-PCMRP-Artifact-Pages");
                long? length = response.Content.Headers.ContentLength;
                if (!length.HasValue || length.Value < 1
                    || !System.Text.RegularExpressions.Regex.IsMatch(hash, @"\A[0-9a-f]{64}\z")
                    || !System.Text.RegularExpressions.Regex.IsMatch(pages, @"\A[1-4]\z"))
                    throw new IOException("Private artifact metadata rejected.");
                forwarded.Add("Content-Length", length.Value.ToString(System.Globalization.CultureInfo.InvariantCulture));
                forwarded.Add("X-PCMRP-Artifact-Sha256", hash);
                forwarded.Add("X-PCMRP-Artifact-Pages", pages);
            }
            return new ResponseHead((int)response.StatusCode, expectedType, limit, response.Content.Headers.ContentLength, forwarded);
        }

        private static string SingleHeader(HttpResponseMessage response, string name)
        {
            IEnumerable<string> values;
            if (!response.Headers.TryGetValues(name, out values)) throw new IOException("Private artifact header absent.");
            string result = null;
            foreach (string value in values)
            {
                if (result != null) throw new IOException("Private artifact header repeated.");
                result = value;
            }
            if (result == null) throw new IOException("Private artifact header absent.");
            return result;
        }

        private async Task ForwardCore(HttpRequestMessage request, Limits limits,
            Func<HttpResponseMessage, ResponseHead> inspect, Func<ResponseHead, CancellationToken, Task> start,
            Func<byte[], int, CancellationToken, Task> write, CancellationToken disconnected)
        {
            using (request)
            using (var deadline = CancellationTokenSource.CreateLinkedTokenSource(disconnected))
            using (var progress = CancellationTokenSource.CreateLinkedTokenSource(deadline.Token))
            {
                deadline.CancelAfter(TimeSpan.FromSeconds(limits.TotalSeconds));
                progress.CancelAfter(TimeSpan.FromSeconds(limits.HeaderSeconds));
                var cancellation = progress.Token;
                using (var response = await client.SendAsync(request, HttpCompletionOption.ResponseHeadersRead, cancellation))
                {
                    progress.CancelAfter(TimeSpan.FromSeconds(limits.IdleSeconds));
                    var head = inspect(response);
                    await start(head, cancellation);
                    using (var stream = await response.Content.ReadAsStreamAsync())
                    using (cancellation.Register(() => stream.Dispose()))
                    {
                        var buffer = new byte[limits.ChunkBytes];
                        int total = 0;
                        while (true)
                        {
                            cancellation.ThrowIfCancellationRequested();
                            // Receiving progress resets only the idle budget.
                            // It never extends the request's total lifetime.
                            progress.CancelAfter(TimeSpan.FromSeconds(limits.IdleSeconds));
                            int count;
                            try { count = await stream.ReadAsync(buffer, 0, buffer.Length, cancellation); }
                            catch (ObjectDisposedException) when (cancellation.IsCancellationRequested)
                            {
                                // Framework SslStream can report disposal, rather
                                // than cancellation, after our abort callback.
                                throw new OperationCanceledException(cancellation);
                            }
                            if (count == 0) break;
                            total += count;
                            if (total > head.Limit) throw new IOException("Private response too large.");
                            await write(buffer, count, cancellation);
                        }
                        if (head.DeclaredLength.HasValue && total != head.DeclaredLength.Value)
                            throw new IOException("Private response length changed.");
                    }
                }
            }
        }

        public void Dispose() { client.Dispose(); }
    }
}
