using System;
using System.Configuration;
using System.Threading.Tasks;
using System.Web;
using Pcmrp.BridgeProof;
using Pcmrp.BridgeSigning;

namespace Pcmrp.CompanionBridge
{
    // Only a separately enrolled site explicitly mapping this handler exposes
    // the Companion surface. Existing proof and pilot mappings stay isolated.
    public sealed class ServiceHandler : HttpTaskAsyncHandler
    {
        private static readonly Lazy<IisBridge> Bridge = new Lazy<IisBridge>(Create);
        internal static IisBridge Enrolled { get { return Bridge.Value; } }
        public override async Task ProcessRequestAsync(HttpContext context)
        {
            try { await Bridge.Value.Process(new HttpContextWrapper(context)); }
            catch (Exception) { IisIo.Abort(new HttpResponseWrapper(context.Response)); }
        }
        private static IisBridge Create()
        {
            var enrollment = new BridgeEnrollment(ConfigurationManager.AppSettings, AssertionPurpose.CompanionService);
            return new IisBridge(enrollment.Authority, IisBridge.Surface.Companion, (sid, bound, start, write, cancellation) => {
                cancellation.ThrowIfCancellationRequested();
                string assertion = enrollment.Sign((key, audience) => bound.Sign(key, audience, sid));
                return enrollment.Transport.ForwardService(bound, assertion, start, write, cancellation);
            });
        }
    }

    // Separate visitor site for a posted guide or a shared Skills board.
    // The bridge allows only those two reads and rejects employee credentials.
    public sealed class PostedHandler : HttpTaskAsyncHandler
    {
        public override async Task ProcessRequestAsync(HttpContext context)
        {
            try { await ServiceHandler.Enrolled.ProcessPosted(new HttpContextWrapper(context)); }
            catch (Exception) { IisIo.Abort(new HttpResponseWrapper(context.Response)); }
        }
    }

    // Staff phone routes cover paired media, new procedure drafts and Kanban
    // cards. The bridge keeps approvals and general desktop actions separate.
    public sealed class CaptureHandler : HttpTaskAsyncHandler
    {
        public override async Task ProcessRequestAsync(HttpContext context)
        {
            try { await ServiceHandler.Enrolled.ProcessCapture(new HttpContextWrapper(context)); }
            catch (Exception) { IisIo.Abort(new HttpResponseWrapper(context.Response)); }
        }
    }

    // Disabled unless a site owner explicitly maps /training/api/* on the
    // enrolled HTTPS origin. Reuse admission capacity and the original signer.
    public sealed class TrainingHandler : HttpTaskAsyncHandler
    {
        public override async Task ProcessRequestAsync(HttpContext context)
        {
            try { await ServiceHandler.Enrolled.ProcessTraining(new HttpContextWrapper(context)); }
            catch (Exception) { IisIo.Abort(new HttpResponseWrapper(context.Response)); }
        }
    }
}
