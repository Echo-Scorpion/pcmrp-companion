using System;
using System.Configuration;
using System.Threading.Tasks;
using System.Web;
using Pcmrp.BridgeSigning;

namespace Pcmrp.BridgeProof
{
    // This entry point belongs only to the earlier finite proof site. The host
    // installer must enforce Windows authentication/extended protection and ACLs.
    public sealed class BridgeHandler : HttpTaskAsyncHandler
    {
        private static readonly Lazy<IisBridge> Bridge = new Lazy<IisBridge>(Create);

        public override async Task ProcessRequestAsync(HttpContext context)
        {
            try { await Bridge.Value.Process(new HttpContextWrapper(context)); }
            catch (Exception)
            {
                // No config paths, assertions, keys or framework traces on wire.
                IisIo.Abort(new HttpResponseWrapper(context.Response));
            }
        }

        private static IisBridge Create()
        {
            var enrollment = new BridgeEnrollment(ConfigurationManager.AppSettings, AssertionPurpose.BridgeProof);
            return new IisBridge(enrollment.Authority, (sid, method, path, body, start, write, cancellation) => {
                cancellation.ThrowIfCancellationRequested();
                string assertion = enrollment.Sign((key, audience) => Signer.Sign(key, audience, sid, method, path, body,
                    path == "/echo" ? "application/json" : "", path == "/echo" ? "1" : ""));
                return enrollment.Transport.Forward(method, path, body, assertion, start, write, cancellation);
            });
        }
    }
}
