using System;
using System.Configuration;
using System.IO;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web;

namespace Pcmrp.AuthProof
{
    // Synthetic only. IIS establishes the Windows principal; no client identity header is trusted.
    public sealed class ProbeHandler : HttpTaskAsyncHandler
    {
        public override Task ProcessRequestAsync(HttpContext context)
        {
            return ProcessAsync(new HttpContextWrapper(context), ConfigurationManager.AppSettings["AllowedSid"]);
        }

        internal static async Task ProcessAsync(HttpContextBase context, string allowedSid)
        {
            var request = context.Request;
            var response = context.Response;
            response.TrySkipIisCustomErrors = true;
            response.BufferOutput = false;
            response.Cache.SetCacheability(HttpCacheability.NoCache);
            response.Cache.SetNoStore();
            response.Headers["X-Content-Type-Options"] = "nosniff";

            if (!request.IsSecureConnection || request.Headers["Origin"] != null || request.Url.Query.Length != 0)
            {
                response.StatusCode = 400;
                return;
            }
            var identity = context.User == null ? null : context.User.Identity as WindowsIdentity;
            if (identity == null || !identity.IsAuthenticated || identity.User == null)
            {
                response.StatusCode = 401;
                return;
            }
            if (String.IsNullOrEmpty(allowedSid) || !String.Equals(identity.User.Value, allowedSid, StringComparison.Ordinal))
            {
                response.StatusCode = 403;
                return;
            }
            var path = request.Url.AbsolutePath;
            if (path != "/whoami" && path != "/echo" && path != "/events")
            {
                response.StatusCode = 404;
                return;
            }
            var method = path == "/echo" ? "POST" : "GET";
            if (request.HttpMethod != method)
            {
                response.StatusCode = 405;
                response.Headers["Allow"] = method;
                return;
            }
            response.StatusCode = 200;
            response.ContentType = "application/json";
            if (path == "/whoami")
            {
                // Windows generates SID syntax, so it cannot introduce JSON delimiters.
                await WriteAsync(response, "{\"synthetic\":true,\"authenticated\":true,\"sid\":\"" + identity.User.Value + "\"}");
            }
            else if (path == "/echo")
            {
                if (request.Headers["X-PCMRP-Probe"] != "1" || request.ContentType != "application/json")
                {
                    response.StatusCode = 400;
                    return;
                }
                if (request.ContentLength < 0 || request.ContentLength > 1024)
                {
                    response.StatusCode = 413;
                    return;
                }
                // Read one extra byte to enforce the bound independently of Content-Length.
                var bytes = new byte[1025];
                int count = 0;
                while (count < bytes.Length)
                {
                    int read = await request.InputStream.ReadAsync(bytes, count, bytes.Length - count);
                    if (read == 0) break;
                    count += read;
                }
                if (count > 1024)
                {
                    response.StatusCode = 413;
                    return;
                }
                await response.OutputStream.WriteAsync(bytes, 0, count);
            }
            else
            {
                response.ContentType = "text/event-stream";
                var cancellation = response.ClientDisconnectedToken;
                for (int index = 1; index <= 3; index++)
                {
                    cancellation.ThrowIfCancellationRequested();
                    await WriteAsync(response, "id: " + index + "\nevent: fixture\ndata: {\"synthetic\":true}\n\n");
                    response.Flush();
                    if (index < 3) await Task.Delay(250, cancellation);
                }
            }
        }

        private static Task WriteAsync(HttpResponseBase response, string value)
        {
            var bytes = Encoding.UTF8.GetBytes(value);
            return response.OutputStream.WriteAsync(bytes, 0, bytes.Length);
        }
    }
}
