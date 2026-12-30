using System;
using System.Configuration;
using System.Threading.Tasks;
using System.Web;
using Pcmrp.BridgeProof;
using Pcmrp.BridgeSigning;

namespace Pcmrp.PolicyBridge
{
    // A separately enrolled site must explicitly select this handler. The proof
    // site's existing handler mapping does not expose policy or Report routes.
    public sealed class PilotHandler : HttpTaskAsyncHandler
    {
        private static readonly Lazy<IisBridge> Bridge = new Lazy<IisBridge>(Create);

        public override async Task ProcessRequestAsync(HttpContext context)
        {
            try { await Bridge.Value.Process(new HttpContextWrapper(context)); }
            catch (Exception) { IisIo.Abort(new HttpResponseWrapper(context.Response)); }
        }

        private static IisBridge Create()
        {
            var enrollment = new BridgeEnrollment(ConfigurationManager.AppSettings, AssertionPurpose.PolicyPilot);
            return new IisBridge(enrollment.Authority, (sid, bound, start, write, cancellation) => {
                cancellation.ThrowIfCancellationRequested();
                string assertion = enrollment.Sign((key, audience) => bound.Sign(key, audience, sid));
                return enrollment.Transport.ForwardPilot(bound, assertion, start, write, cancellation);
            });
        }
    }
}
