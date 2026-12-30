using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Pcmrp.BridgeProof;

static partial class IisBridgeTests
{
    private const string CommandId = "e23aa2a7-bb80-41eb-932f-78c2e1e2e10e";
    private const string ReportPath = "/reports/0517beb2-04c6-4683-bbca-e87f61f8b5f2";

    private static FixtureContext PilotContext(string path = "/policy", string method = "GET")
    {
        var context = Context(path);
        context.Input.Method = method;
        context.Input.Fields["X-PCMRP-Contract"] = "pilot-v2";
        if (method == "POST")
        {
            context.Input.Body = Encoding.UTF8.GetBytes("{\"text\":\"Å Ω 中文\"}");
            context.Input.MediaType = "application/json";
            context.Input.Fields["X-PCMRP-Command-Id"] = CommandId;
        }
        return context;
    }

    private static BackendTransport.ResponseHead PilotHead(int status = 200, string type = "application/json",
        Dictionary<string, string> headers = null)
    { return new BackendTransport.ResponseHead(status, type, 8192, null, headers ?? new Dictionary<string, string>()); }

    private static IisBridge PilotBridge()
    {
        return new IisBridge("fixture.invalid", async (sid, bound, start, write, cancellation) => {
            await start(PilotHead(), cancellation);
            byte[] bytes = Encoding.UTF8.GetBytes("{}");
            await write(bytes, bytes.Length, cancellation);
        });
    }

    private static async Task PilotReject(Action<FixtureContext> arrange, int status, bool post = false)
    {
        var context = PilotContext(method: post ? "POST" : "GET");
        arrange(context);
        var bridge = new IisBridge("fixture.invalid", (sid, bound, start, write, cancellation) => {
            throw new Exception("Rejected pilot input crossed identity boundary");
        });
        await bridge.Process(context);
        Check(context.Output.StatusCode == status && context.Output.ContentType == "application/json", "pilot policy rejection " + status);
        string error = status == 401 ? "unauthorized" : status == 426 ? "incompatible_contract" : "invalid";
        Check(Encoding.UTF8.GetString(context.Output.Bytes.ToArray()) == "{\"error\":\"" + error + "\"}", "pilot typed rejection");
        passed++;
    }

    private static async Task PilotPolicy()
    {
        await PilotReject(c => c.Input.Secure = false, 400);
        await PilotReject(c => c.Input.Fields["Host"] = "other.invalid", 400);
        await PilotReject(c => c.Input.Fields["Origin"] = "https://other.invalid", 400);
        await PilotReject(c => c.Input.Raw = "/x/../policy", 400);
        await PilotReject(c => c.Input.Target = new Uri("https://fixture.invalid/policy?sid=forged"), 400);
        await PilotReject(c => c.Input.Fields["Transfer-Encoding"] = "chunked", 400);
        await PilotReject(c => c.Input.Fields["Content-Encoding"] = "gzip", 400);
        await PilotReject(c => c.User = null, 401);
        await PilotReject(c => c.User = new GenericPrincipal(new GenericIdentity("forged", "NTLM"), new string[0]), 401);
        await PilotReject(c => c.Input.Fields.Remove("X-PCMRP-Contract"), 426);
        await PilotReject(c => c.Input.Fields["X-PCMRP-Contract"] = "pilot-v0", 426);
        await PilotReject(c => c.Input.Fields.Add("X-PCMRP-Contract", "pilot-v2"), 400);
        await PilotReject(c => c.Input.Fields["Last-Event-ID"] = "1", 400);
        await PilotReject(c => c.Input.Fields.Add("Last-Event-ID", ""), 400);
        await PilotReject(c => c.Input.Fields["X-PCMRP-Command-Id"] = CommandId, 400);
        await PilotReject(c => c.Input.Method = "DELETE", 400);
        await PilotReject(c => { c.Input.Raw = "/admin"; c.Input.Target = new Uri("https://fixture.invalid/admin"); }, 400);
        await PilotReject(c => c.Input.Declared = 4097, 400, true);
        await PilotReject(c => c.Input.Body = new byte[0], 400, true);
        await PilotReject(c => c.Input.Body = new byte[1], 400);
        await PilotReject(c => c.Input.MediaType = "application/json", 400);
        await PilotReject(c => c.Input.MediaType = "application/json; charset=utf-8", 400, true);
        await PilotReject(c => c.Input.Fields.Remove("X-PCMRP-Command-Id"), 400, true);
        await PilotReject(c => c.Input.Fields["X-PCMRP-Command-Id"] = CommandId.ToUpperInvariant(), 400, true);
        await PilotReject(c => c.Input.Fields.Add("X-PCMRP-Command-Id", CommandId), 400, true);
        await PilotReject(c => { c.Input.Body = new byte[4097]; c.Input.Declared = 4096; }, 400, true);
        await PilotReject(c => c.Input.Declared = c.Input.Body.Length + 1, 400, true);

        foreach (string contract in new[] { "pilot-v1", "pilot-v2" })
        foreach (string route in new[] { "/policy", "/events", ReportPath, ReportPath + "/artifact", "POST /policy", "POST /reports", "POST " + ReportPath + "/retry" })
        {
            bool post = route.StartsWith("POST ", StringComparison.Ordinal);
            string path = post ? route.Substring(5) : route;
            var context = PilotContext(path, post ? "POST" : "GET");
            context.Input.Fields["X-PCMRP-Contract"] = contract;
            if (path == "/events") context.Input.Fields["Last-Event-ID"] = "9223372036854775807";
            foreach (string name in new[] { "Authorization", "X-Windows-Sid", "X-PCMRP-Role", "X-PCMRP-Assertion", "Forwarded" })
                context.Input.Fields[name] = "forged";
            bool called = false;
            var bridge = new IisBridge("fixture.invalid", (sid, bound, start, write, cancellation) => {
                Check(sid == person.User.Value, "pilot derives Windows principal only");
                Check(bound.Method == context.Input.Method && bound.Path == path && bound.Contract == contract
                    && bound.CommandId == (post ? CommandId : "")
                    && bound.Cursor == (path == "/events" ? "9223372036854775807" : "")
                    && Convert.ToBase64String(bound.CopyBody()) == Convert.ToBase64String(context.Input.Body), "exact pilot semantics");
                called = true;
                return start(PilotHead(post ? 202 : 200), cancellation);
            });
            await bridge.Process(context);
            Check(called && context.Output.StatusCode == (post ? 202 : 200), "pilot route forwarding");
            passed++;
        }
        foreach (string cursor in new[] { "01", "-1", "9223372036854775808", "1,2", "" })
        {
            var context = PilotContext("/events");
            context.Input.Fields["Last-Event-ID"] = cursor;
            await PilotBridge().Process(context);
            Check(context.Output.StatusCode == 400, "noncanonical or empty cursor");
            passed++;
        }
        var pdf = PilotContext(ReportPath + "/artifact");
        byte[] pdfBytes = Encoding.ASCII.GetBytes("%PDF-synthetic");
        var metadata = new Dictionary<string, string> {
            { "Content-Length", pdfBytes.Length.ToString() }, { "X-PCMRP-Artifact-Sha256", new string('a', 64) }, { "X-PCMRP-Artifact-Pages", "1" }
        };
        var pdfBridge = new IisBridge("fixture.invalid", async (sid, bound, start, write, cancellation) => {
            await start(PilotHead(type: "application/pdf", headers: metadata), cancellation);
            await write(pdfBytes, pdfBytes.Length, cancellation);
        });
        await pdfBridge.Process(pdf);
        Check(pdf.Output.ContentType == "application/pdf" && !pdf.Output.BufferOutput && pdf.Output.Flushes == 1
            && pdf.Output.Bytes.Length == pdfBytes.Length, "artifact bytes and immediate flush");
        foreach (var field in metadata) Check(pdf.Output.Headers[field.Key] == field.Value, "artifact metadata preservation");
        passed++;
        var unavailable = PilotContext();
        var failed = new IisBridge("fixture.invalid", (sid, bound, start, write, cancellation) => {
            throw new IOException("Synthetic backend unavailable");
        });
        await failed.Process(unavailable);
        Check(unavailable.Output.StatusCode == 503 && unavailable.Output.ContentType == "application/json"
            && Encoding.UTF8.GetString(unavailable.Output.Bytes.ToArray()) == "{\"error\":\"unavailable\"}", "pilot typed unavailable");
        passed++;
    }

    private static async Task PilotCapacityAndIo()
    {
        var release = new TaskCompletionSource<bool>();
        var bridge = new IisBridge("fixture.invalid", async (sid, bound, start, write, cancellation) => {
            if (bound.Path == "/events") await release.Task;
            await start(PilotHead(), cancellation);
        });
        Task first = bridge.Process(PilotContext("/events"));
        Task second = bridge.Process(PilotContext("/events"));
        var excess = PilotContext("/events");
        await bridge.Process(excess);
        Check(excess.Output.StatusCode == 503 && !first.IsCompleted && !second.IsCompleted, "pilot stream capacity");
        Check(excess.Output.ContentType == "application/json"
            && Encoding.UTF8.GetString(excess.Output.Bytes.ToArray()) == "{\"error\":\"capacity\"}", "pilot typed capacity");
        var independent = PilotContext(method: "POST");
        await bridge.Process(independent);
        Check(independent.Output.StatusCode == 200, "pilot command independent of streams");
        release.SetResult(true);
        await Task.WhenAll(first, second);
        passed++;

        bridge = PilotBridge();
        var unfinished = new List<TaskCompletionSource<bool>>();
        for (int index = 0; index < 2; index++)
        {
            var context = PilotContext(ReportPath + "/artifact");
            var flush = new TaskCompletionSource<bool>();
            unfinished.Add(flush);
            context.Output.FlushOperation = () => flush.Task;
            using (var cancellation = new CancellationTokenSource())
            {
                context.Output.Cancellation = cancellation.Token;
                var pending = bridge.Process(context);
                await context.Output.FirstFlush.Task;
                cancellation.Cancel();
                await pending;
                Check(context.Output.Closed && !flush.Task.IsCompleted, "pilot unsettled native output retained");
            }
        }
        var saturated = PilotContext();
        await bridge.Process(saturated);
        Check(saturated.Output.StatusCode == 503, "pilot native output still owns short capacity");
        foreach (var completion in unfinished) completion.SetResult(true);
        var recovered = PilotContext();
        await bridge.Process(recovered);
        Check(recovered.Output.StatusCode == 200, "pilot short capacity restored on actual completion");
        passed++;
    }

    private static async Task PilotNative(string keyPath, string configPath)
    {
        var elapsed = Stopwatch.StartNew();
        Action<string> progress = phase => Console.Error.WriteLine(phase + ":" + elapsed.ElapsedMilliseconds);
        progress("begin");
        var json = new JavaScriptSerializer();
        var config = json.Deserialize<Dictionary<string, string>>(File.ReadAllText(configPath));
        using (var transport = new BackendTransport(config["endpoint"], config["certificate_sha256"]))
        using (var key = new RSACryptoServiceProvider(new CspParameters { Flags = CspProviderFlags.CreateEphemeralKey | CspProviderFlags.NoPrompt }))
        {
            key.PersistKeyInCsp = false;
            key.FromXmlString(File.ReadAllText(keyPath));
            var bridge = new IisBridge("fixture.invalid", (sid, bound, start, write, cancellation) =>
                transport.ForwardPilot(bound, bound.Sign(key, config["audience"], sid), start, write, cancellation));
            var policy = PilotContext();
            policy.Input.Fields["X-Windows-Sid"] = "S-1-5-18";
            policy.Input.Fields["X-PCMRP-Role"] = "forged";
            await bridge.Process(policy);
            Check(policy.Output.StatusCode == 200 && !policy.Output.Closed, "native pilot policy");
            var view = json.Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(policy.Output.Bytes.ToArray()));
            Check((string)((Dictionary<string, object>)view["context"])["actor_sid"] == person.User.Value, "native pilot principal");
            progress("policy_read");

            using (var cancellation = new CancellationTokenSource(TimeSpan.FromSeconds(10)))
            {
                var events = PilotContext("/events");
                events.Output.Cancellation = cancellation.Token;
                var committed = new TaskCompletionSource<bool>(TaskCreationOptions.RunContinuationsAsynchronously);
                events.Output.FlushObservation = () => {
                    // Observe on the writer's thread, never read MemoryStream
                    // concurrently or assume a frame uses exactly one chunk.
                    if (Encoding.UTF8.GetString(events.Output.Bytes.ToArray()).Contains("id: 1\n"))
                        committed.TrySetResult(true);
                };
                var pending = bridge.Process(events);
                try
                {
                    Check(await Task.WhenAny(events.Output.FirstFlush.Task, pending) == events.Output.FirstFlush.Task, "pilot first event");
                    Check(!pending.IsCompleted, "pilot events incremental");
                    progress("first_event");
                    var command = PilotContext(method: "POST");
                    command.Input.Body = Encoding.UTF8.GetBytes("{\"expected_revision\":\"1\",\"days\":16}");
                    await bridge.Process(command);
                    Check(command.Output.StatusCode == 200 && !command.Output.Closed && !pending.IsCompleted, "pilot independent commit");
                    progress("policy_committed");
                    Check(await Task.WhenAny(committed.Task, Task.Delay(2000)) == committed.Task, "pilot committed event delivery");
                    progress("event_received");
                    var stale = PilotContext(method: "POST");
                    stale.Input.Fields["X-PCMRP-Command-Id"] = Guid.NewGuid().ToString("D");
                    stale.Input.Body = command.Input.Body;
                    await bridge.Process(stale);
                    Check(stale.Output.StatusCode == 409 && !stale.Output.Closed, "pilot conflict status preserved");
                    progress("conflict_received");
                }
                finally { cancellation.Cancel(); await pending; }
                Check(events.Output.Closed && Encoding.UTF8.GetString(events.Output.Bytes.ToArray()).Contains("id: 1\n"), "pilot exact commit event and disconnect");
                progress("stream_closed");
            }
            var pdf = PilotContext("/reports/" + config["report_id"] + "/artifact");
            await bridge.Process(pdf);
            Check(pdf.Output.StatusCode == 200 && !pdf.Output.Closed && pdf.Output.ContentType == "application/pdf", "native pilot PDF");
            string hash;
            using (var sha = SHA256.Create()) hash = BitConverter.ToString(sha.ComputeHash(pdf.Output.Bytes.ToArray())).Replace("-", "").ToLowerInvariant();
            Check(hash == config["artifact_sha256"] && pdf.Output.Headers["X-PCMRP-Artifact-Sha256"] == hash
                && pdf.Output.Headers["Content-Length"] == pdf.Output.Bytes.Length.ToString(), "native pilot PDF bytes and metadata");
            progress("artifact_received");
            Console.WriteLine("{\"principalMatched\":true,\"interleavedCommit\":true,\"incrementalEvents\":true,\"conflictPreserved\":true,\"artifactMatched\":true,\"disconnectCompleted\":true}");
        }
    }
}
