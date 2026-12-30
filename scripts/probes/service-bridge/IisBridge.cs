using System;
using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Text;
using System.Security.Principal;
using System.Threading;
using System.Threading.Tasks;
using System.Web;
using Pcmrp.PolicyBridge;
using Pcmrp.CompanionBridge;
using Pcmrp.BridgeSigning;

namespace Pcmrp.BridgeProof
{
    // Framework request policy shared by the IIS entry point and local fixtures.
    // The fixture principal is not evidence of IIS Windows authentication.
    internal sealed class IisBridge
    {
        internal delegate Task ForwardRequest(string sid, string method, string path, byte[] body,
            Func<int, string, CancellationToken, Task> start,
            Func<byte[], int, CancellationToken, Task> write, CancellationToken cancellation);
        internal delegate Task ForwardApiRequest(string sid, ApiRequest request,
            Func<BackendTransport.ResponseHead, CancellationToken, Task> start,
            Func<byte[], int, CancellationToken, Task> write, CancellationToken cancellation);

        internal enum Surface { Pilot, Companion }
        private readonly Surface surface;
        private readonly string authority;
        private readonly ForwardRequest forward;
        private readonly ForwardApiRequest forwardApi;
        private readonly SemaphoreSlim streams = new SemaphoreSlim(2, 2);
        // Match the four Inventory readers and reserve one active place for
        // other work. Count both active and waiting toward the same bounds.
        private const int CompanionShortSlots = BackendTransport.CompanionShortSlots;
        private const int ShortQueue = 30 - CompanionShortSlots;
        private const int PlanningSlots = CompanionShortSlots - 1;
        private const int PlanningQueue = ShortQueue - 2;
        private readonly SemaphoreSlim shortRequests;
        private readonly SemaphoreSlim shortWaiters = new SemaphoreSlim(ShortQueue, ShortQueue);
        private readonly SemaphoreSlim planningRequests = new SemaphoreSlim(PlanningSlots, PlanningSlots);
        private readonly SemaphoreSlim planningWaiters = new SemaphoreSlim(PlanningQueue, PlanningQueue);
        private readonly SemaphoreSlim originalReads = new SemaphoreSlim(2, 2);
        private readonly SemaphoreSlim employeeSignIns = new SemaphoreSlim(2, 2);

        internal IisBridge(string publicAuthority, ForwardRequest forward)
            : this(publicAuthority, Surface.Pilot)
        {
            if (forward == null) throw new ArgumentException("Invalid bridge configuration.");
            this.forward = forward;
        }

        internal IisBridge(string publicAuthority, ForwardApiRequest forward)
            : this(publicAuthority, Surface.Pilot, forward) { }

        internal IisBridge(string publicAuthority, Surface surface, ForwardApiRequest forward)
            : this(publicAuthority, surface)
        {
            if (forward == null || (surface != Surface.Pilot && surface != Surface.Companion))
                throw new ArgumentException("Invalid bridge configuration.");
            forwardApi = forward;
        }

        private IisBridge(string publicAuthority, Surface surface)
        {
            if (String.IsNullOrEmpty(publicAuthority)) throw new ArgumentException("Invalid bridge configuration.");
            authority = publicAuthority;
            this.surface = surface;
            int slots = surface == Surface.Companion ? CompanionShortSlots : 2;
            shortRequests = new SemaphoreSlim(slots, slots);
        }

        private enum Entry { Desktop, Training, Posted, Capture }

        internal Task Process(HttpContextBase context) { return ProcessRequest(context, Entry.Desktop); }

        // Separate IIS mapping. No browser access to the general desktop or employee APIs.
        internal Task ProcessTraining(HttpContextBase context) { return ProcessRequest(context, Entry.Training); }
        internal Task ProcessPosted(HttpContextBase context) { return ProcessRequest(context, Entry.Posted); }
        internal Task ProcessCapture(HttpContextBase context) { return ProcessRequest(context, Entry.Capture); }

        private static string CaptureRoute(string path)
        {
            switch (path)
            {
                case "/capture/api/session": return "/users/access";
                case "/capture/api/check": return "/lean/sop-phone";
                case "/capture/api/send": return "/lean/sop-send";
                case "/capture/api/card": return "/lean/kanban-phone";
                case "/capture/api/save-card": return "/lean/kanban-phone-save";
                case "/capture/api/draft-route": return "/lean/sop-mobile-route";
                case "/capture/api/edit-source": return "/lean/sop-mobile-source";
                case "/capture/api/draft-media": return "/lean/sop-mobile-upload";
                case "/capture/api/save-draft": return "/lean/sop-mobile-save";
                case "/capture/api/witness": return "/lean/skills-witness-phone";
                case "/capture/api/sign": return "/lean/skills-sign";
                default: return null;
            }
        }

        private static string TrainingRoute(string path)
        {
            switch (path)
            {
                case "/training/api/session": return "/users/access";
                case "/training/api/lesson": return "/lean/skills-class";
                case "/training/api/manual": return "/lean/sop-staff-manual";
                case "/training/api/page": return "/lean/skills-page";
                case "/training/api/media": return "/lean/skills-illustration";
                case "/training/api/answer": return "/lean/skills-answer";
                case "/training/api/witness": return "/lean/skills-witness";
                case "/training/api/signoff": return "/lean/skills-signoff";
                default: return null;
            }
        }

        private async Task ProcessRequest(HttpContextBase context, Entry entry)
        {
            bool posted = entry == Entry.Posted;
            bool staff = entry == Entry.Training || entry == Entry.Capture;
            var request = context.Request;
            var response = context.Response;
            response.TrySkipIisCustomErrors = true;
            response.SuppressFormsAuthenticationRedirect = true;
            response.BufferOutput = false;
            response.Cache.SetCacheability(HttpCacheability.NoCache);
            response.Cache.SetNoStore();
            response.Headers["X-Content-Type-Options"] = "nosniff";
            response.Charset = "";

            if (!request.IsSecureConnection || request.Url == null
                || request.Headers["Host"] != authority || request.Url.Authority != authority
                || (entry == Entry.Desktop && request.Headers["Origin"] != null) || request.Url.Query != ""
                || request.RawUrl != request.Url.AbsolutePath
                || request.Headers["Transfer-Encoding"] != null || request.Headers["Content-Encoding"] != null)
            { Reject(response, 400); return; }
            var identity = context.User == null ? null : context.User.Identity as WindowsIdentity;
            string path = request.RawUrl;
            bool api = forwardApi != null;
            if (staff || posted)
            {
                if (!api || surface != Surface.Companion || request.HttpMethod != "POST"
                    || request.Headers["Origin"] != "https://" + authority
                    || request.Headers["Sec-Fetch-Site"] != "same-origin")
                { Reject(response, 400); return; }
                path = posted ? (path == "/posted/api/view" ? "/posted/current" :
                    path == "/posted/api/matrix" ? "/posted/matrix" : null) :
                    entry == Entry.Capture ? CaptureRoute(path) : TrainingRoute(path);
                if (path == null) { Reject(response, 404); return; }
            }
            bool employee = api && surface == Surface.Companion && path.StartsWith("/employee/", StringComparison.Ordinal);
            string subject;
            string session;
            try { session = ReadSemanticHeader(request, "X-Companion-Session"); }
            catch (ArgumentException) { Reject(response, 400); return; }
            if (posted)
            {
                if (session != "" || request.Headers["Authorization"] != null)
                { Reject(response, 400); return; }
                subject = "auth:signin";
            }
            else if (entry != Entry.Training && (path == "/lean/sop-staff-manual" || path == "/employee/lean/sop-staff-manual"))
            { Reject(response, 404); return; }
            else if (entry != Entry.Capture && (path == "/lean/sop-phone" || path == "/lean/sop-send"
                      || path.StartsWith("/lean/sop-mobile-", StringComparison.Ordinal)
                      || path.StartsWith("/employee/lean/sop-mobile-", StringComparison.Ordinal)
                      || path == "/lean/kanban-phone" || path == "/lean/kanban-phone-save"
                      || path == "/employee/lean/kanban-phone" || path == "/employee/lean/kanban-phone-save"
                      || path == "/lean/skills-witness-phone" || path == "/lean/skills-sign"
                      || path == "/employee/lean/skills-witness-phone" || path == "/employee/lean/skills-sign"
                      || path == "/employee/lean/sop-phone" || path == "/employee/lean/sop-send"))
            { Reject(response, 404); return; }
            else if (path == "/posted/current" || path == "/employee/posted/current"
                     || path == "/posted/matrix" || path == "/employee/posted/matrix")
            { Reject(response, 404); return; }
            else if (employee)
            {
                path = path.Substring("/employee".Length);
                if (path == "/auth/sign-in" || path == "/auth/activate"
                    || path == "/auth/request-code" || path == "/auth/use-code"
                    || path == "/auth/company-policy" || path == "/auth/company-start" || path == "/auth/company-finish")
                {
                    if (session != "") { Reject(response, 400); return; }
                    subject = "auth:signin";
                }
                else
                {
                    if (!System.Text.RegularExpressions.Regex.IsMatch(session, @"\A[A-Za-z0-9_-]{43}\z"))
                    { Reject(response, 401); return; }
                    subject = "session:" + AssertionSigner.BodyHash(Encoding.ASCII.GetBytes(session));
                }
            }
            else
            {
                if (session != "" || identity == null || !identity.IsAuthenticated || identity.User == null)
                { Reject(response, 401); return; }
                if (path.StartsWith("/auth/", StringComparison.Ordinal)) { Reject(response, 404); return; }
                subject = identity.User.Value;
            }
            string method = request.HttpMethod;
            string contract = "", cursor = "", commandId = "";
            int maximumBody = posted ? 4096 : api ? (surface == Surface.Companion ? ServiceRequest.MaximumBody : 4096) : 1024;
            if (request.ContentLength < 0 || request.ContentLength > maximumBody)
            { Reject(response, 413); return; }
            if (api)
            {
                try
                {
                    contract = ReadSemanticHeader(request, "X-PCMRP-Contract");
                    cursor = ReadSemanticHeader(request, "Last-Event-ID");
                    commandId = ReadSemanticHeader(request, "X-PCMRP-Command-Id");
                }
                catch (ArgumentException) { Reject(response, 400); return; }
                if (surface == Surface.Companion ? contract != ServiceRequest.SupportedContract : contract != "pilot-v1" && contract != "pilot-v2")
                { Reject(response, 426); return; }
            }
            else
            {
                if (path != "/whoami" && path != "/echo" && path != "/events")
                { response.StatusCode = 404; return; }
                string expectedMethod = path == "/echo" ? "POST" : "GET";
                if (method != expectedMethod)
                { response.StatusCode = 405; response.Headers["Allow"] = expectedMethod; return; }
                if (path == "/echo")
                {
                    if (request.ContentType != "application/json" || request.Headers["X-PCMRP-Probe"] != "1")
                    { Reject(response, 400); return; }
                }
                else if (request.ContentLength != 0 || !String.IsNullOrEmpty(request.ContentType)
                    || request.Headers["X-PCMRP-Probe"] != null)
                { Reject(response, 400); return; }
            }

            bool freshSignIn = employee && method == "POST" && (path == "/auth/sign-in" || path == "/auth/company-finish");
            var lane = freshSignIn ? employeeSignIns : path == "/events" ? streams
                : api && surface == Surface.Companion && method == "POST"
                    && (path == "/reports/pdf-content" || path == "/work-orders/pdf-content" || path == "/books/pdf-content")
                    ? originalReads : shortRequests;
            bool companion = api && surface == Surface.Companion;
            string laneName = freshSignIn ? "sign-in" : lane == shortRequests ? "short" : lane == streams ? "stream" : "file";
            var clock = companion ? Stopwatch.StartNew() : null;
            bool planning = companion && lane == shortRequests && method == "POST" &&
                (path.StartsWith("/inventory/", StringComparison.Ordinal) || path == "/sales-orders/search");
            string refused;
            if (companion && lane == shortRequests)
            {
                try { refused = await EnterShort(planning, clock, response.ClientDisconnectedToken); }
                catch (OperationCanceledException) { IisIo.Abort(response); return; }
            }
            else refused = lane.Wait(0) ? null : "full";
            if (refused != null)
            {
                if (companion)
                {
                    response.Headers["X-Companion-Pressure"] = "gateway-" + laneName + "-" + refused;
                    response.Headers["Server-Timing"] = QueueTiming(clock);
                }
                // Only this pre-forwarding refusal proves a password has
                // never been checked and no session has been issued.
                Reject(response, 503, signInBusy: freshSignIn);
                return;
            }
            bool started = false;
            Task unsettled = null;
            try
            {
                if (companion) response.Headers["Server-Timing"] = QueueTiming(clock);
                using (var deadline = CancellationTokenSource.CreateLinkedTokenSource(response.ClientDisconnectedToken))
                {
                    var budget = TimeSpan.FromSeconds(api && path == "/events" ? 30 : 8);
                    if (companion) budget -= clock.Elapsed;
                    deadline.CancelAfter(budget > TimeSpan.Zero ? budget : TimeSpan.Zero);
                    byte[] body;
                    using (var bodyDeadline = CancellationTokenSource.CreateLinkedTokenSource(deadline.Token))
                    {
                        bodyDeadline.CancelAfter(TimeSpan.FromSeconds(2));
                        // Read one extra byte independently of the declared length.
                        var buffer = new byte[request.ContentLength + 1];
                        int length = 0;
                        var input = request.GetBufferlessInputStream();
                        while (length < buffer.Length)
                        {
                            bodyDeadline.Token.ThrowIfCancellationRequested();
                            var read = input.ReadAsync(buffer, length, buffer.Length - length, bodyDeadline.Token);
                            await IisIo.Await(read, bodyDeadline.Token, response);
                            if (read.Result == 0) break;
                            length += read.Result;
                        }
                        if (length > maximumBody || length != request.ContentLength)
                        { Reject(response, 400); return; }
                        body = new byte[length];
                        Buffer.BlockCopy(buffer, 0, body, 0, length);
                    }
                    if (staff && path == "/users/access" &&
                        (body.Length != 2 || body[0] != (byte)'{' || body[1] != (byte)'}'))
                    { Reject(response, 400); return; }
                    Func<int, string, CancellationToken, Task> start = (status, contentType, cancellation) => {
                        cancellation.ThrowIfCancellationRequested();
                        started = true;
                        response.StatusCode = status;
                        response.ContentType = contentType;
                        return Task.CompletedTask;
                    };
                    Func<byte[], int, CancellationToken, Task> write =
                        async (bytes, count, cancellation) => {
                            cancellation.ThrowIfCancellationRequested();
                            await IisIo.Await(response.OutputStream.WriteAsync(bytes, 0, count, cancellation), cancellation, response);
                            await IisIo.Await(response.FlushAsync(), cancellation, response);
                        };
                    // Identity comes only from WindowsIdentity. Neither branch
                    // copies caller Authorization, role, forwarding or assertions.
                    if (api)
                    {
                        ApiRequest bound;
                        try {
                            bound = surface == Surface.Companion
                                ? (ApiRequest)new ServiceRequest(method, path, body, request.ContentType ?? "", contract, cursor, commandId)
                                : new PilotRequest(method, path, body, request.ContentType ?? "", contract, cursor, commandId);
                        }
                        catch (ArgumentException) { Reject(response, 400); return; }
                        await forwardApi(subject, bound, async (head, cancellation) => {
                            if (companion && head.Status == 503) response.Headers["X-Companion-Pressure"] = "backend";
                            await start(head.Status, head.ContentType, cancellation);
                            foreach (var header in head.Headers) response.Headers[header.Key] = header.Value;
                        }, write, deadline.Token);
                    }
                    else await forward(subject, method, path, body, start, write, deadline.Token);
                }
            }
            catch (PendingIisIo exception)
            {
                // Do not advertise a free slot while native I/O is still alive.
                unsettled = exception.Operation;
            }
            catch (OperationCanceledException) { IisIo.Abort(response); }
            catch (Exception exception) when (exception is IOException || exception is HttpException
                || exception is System.Net.Http.HttpRequestException || exception is System.Security.Cryptography.CryptographicException
                || exception is ArgumentException || exception is UnauthorizedAccessException)
            {
                if (started) IisIo.Abort(response);
                else
                {
                    if (companion) response.Headers["X-Companion-Pressure"] = "gateway-transport";
                    Reject(response, 502);
                }
            }
            finally
            {
                if (unsettled == null) lane.Release();
                else IisIo.ReleaseWhenSettled(unsettled, lane);
                if (planning)
                {
                    if (unsettled == null) planningRequests.Release();
                    else IisIo.ReleaseWhenSettled(unsettled, planningRequests);
                }
            }
        }

        // A single cold planning view is shared by all inventory and sales
        // readers. Leave space for event, access and BOM requests, including
        // two places in the same bounded queue. Both waits share one deadline.
        private async Task<string> EnterShort(bool planning, Stopwatch clock, CancellationToken token)
        {
            bool planSlot = planning && planningRequests.Wait(0);
            bool admitted = false, queued = false, waitingForPlan = false;
            try
            {
                if (!planning || planSlot)
                {
                    admitted = shortRequests.Wait(0);
                    if (admitted) return null;
                }
                queued = shortWaiters.Wait(0);
                if (!queued) return "full";
                if (planning)
                {
                    waitingForPlan = planningWaiters.Wait(0);
                    if (!waitingForPlan) return "full";
                    if (!planSlot)
                    {
                        planSlot = await planningRequests.WaitAsync(RemainingQueueTime(clock), token);
                        if (!planSlot) return "timeout";
                    }
                }
                admitted = await shortRequests.WaitAsync(RemainingQueueTime(clock), token);
                return admitted ? null : "timeout";
            }
            finally
            {
                if (waitingForPlan) planningWaiters.Release();
                if (queued) shortWaiters.Release();
                if (planSlot && !admitted) planningRequests.Release();
            }
        }

        private static int RemainingQueueTime(Stopwatch clock)
        {
            return (int)Math.Max(0, 1500 - clock.ElapsedMilliseconds);
        }

        private static string QueueTiming(Stopwatch clock)
        {
            return "gateway-queue;dur=" + clock.ElapsedMilliseconds.ToString(CultureInfo.InvariantCulture);
        }

        private void Reject(HttpResponseBase response, int status, bool signInBusy = false)
        {
            if (forwardApi == null) { response.StatusCode = status; return; }
            string code;
            switch (status)
            {
                case 400: case 413: status = 400; code = "invalid"; break;
                case 401: code = "unauthorized"; break;
                case 404: code = "not_found"; break;
                case 426: code = "incompatible_contract"; break;
                case 503: code = signInBusy ? "sign_in_busy" : "capacity"; break;
                case 502: status = 503; code = "unavailable"; break;
                default: throw new ArgumentException("Unexpected pilot rejection.");
            }
            // A fixed tiny rejection is buffered for IIS to send when this
            // request returns. No unowned asynchronous error write is started.
            byte[] body = Encoding.UTF8.GetBytes("{\"error\":\"" + code + "\"}");
            response.BufferOutput = true;
            response.StatusCode = status;
            response.ContentType = "application/json";
            response.Headers["Content-Length"] = body.Length.ToString(System.Globalization.CultureInfo.InvariantCulture);
            response.BinaryWrite(body);
        }

        private static string ReadSemanticHeader(HttpRequestBase request, string name)
        {
            var values = request.Headers.GetValues(name);
            if (values == null) return "";
            // An absent optional field is distinct from an empty or repeated one.
            // Comma-joined fields also fail canonical PilotRequest validation.
            if (values.Length != 1 || String.IsNullOrEmpty(values[0]) || values[0].Length > 64)
                throw new ArgumentException("Invalid pilot header.");
            return values[0];
        }
    }

    internal sealed class PendingIisIo : Exception
    {
        internal readonly Task Operation;
        internal PendingIisIo(Task operation) : base("Native proof I/O did not settle after abort.") { Operation = operation; }
    }

    internal static class IisIo
    {
        internal static async Task Await(Task operation, CancellationToken cancellation, HttpResponseBase response)
        {
            var cancelled = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
            // Callback touches no ASP.NET intrinsic object, per Framework guidance.
            using (cancellation.Register(() => cancelled.TrySetResult(true)))
            {
                if (await Task.WhenAny(operation, cancelled.Task) == operation)
                { await operation; cancellation.ThrowIfCancellationRequested(); return; }
                Abort(response); // Resumed on the request context, not in callback.
                if (await Task.WhenAny(operation, Task.Delay(1000)) != operation)
                    throw new PendingIisIo(operation);
                // Observe the settled operation, then retain the cancellation result.
                try { await operation; } catch (Exception) { }
                throw new OperationCanceledException(cancellation);
            }
        }

        internal static void Abort(HttpResponseBase response)
        {
            try { response.Close(); } catch (HttpException) { }
        }

        internal static void ReleaseWhenSettled(Task operation, SemaphoreSlim lane)
        {
            operation.ContinueWith(completed => {
                var observed = completed.Exception;
                lane.Release();
            }, CancellationToken.None, TaskContinuationOptions.ExecuteSynchronously, TaskScheduler.Default);
        }
    }
}
