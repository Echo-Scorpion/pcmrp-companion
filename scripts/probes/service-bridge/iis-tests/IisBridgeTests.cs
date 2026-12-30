using System;
using System.Collections.Generic;
using System.Collections.Specialized;
using System.IO;
using System.Security.Cryptography;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web;
using System.Web.Script.Serialization;
using Pcmrp.BridgeProof;

sealed class FixtureRequest : HttpRequestBase
{
    internal bool Secure = true;
    internal Uri Target = new Uri("https://fixture.invalid/whoami");
    internal string Raw = "/whoami";
    internal string Method = "GET";
    internal byte[] Body = new byte[0];
    internal int? Declared;
    internal string MediaType = "";
    internal Stream Input;
    internal readonly NameValueCollection Fields = new NameValueCollection { { "Host", "fixture.invalid" } };
    public override bool IsSecureConnection { get { return Secure; } }
    public override Uri Url { get { return Target; } }
    public override string RawUrl { get { return Raw; } }
    public override string HttpMethod { get { return Method; } }
    public override int ContentLength { get { return Declared ?? Body.Length; } }
    public override string ContentType { get { return MediaType; } }
    public override NameValueCollection Headers { get { return Fields; } }
    public override Stream GetBufferlessInputStream() { return Input ?? (Input = new MemoryStream(Body)); }
}

sealed class FixtureCache : HttpCachePolicyBase
{
    public override void SetCacheability(HttpCacheability value) { }
    public override void SetNoStore() { }
}

sealed class FixtureResponse : HttpResponseBase
{
    internal readonly MemoryStream Bytes = new MemoryStream();
    internal readonly TaskCompletionSource<bool> FirstFlush = new TaskCompletionSource<bool>();
    internal CancellationToken Cancellation;
    internal Func<Task> FlushOperation;
    internal Action FlushObservation;
    internal Action Closing;
    internal int Flushes;
    internal bool Closed;
    private readonly NameValueCollection fields = new NameValueCollection();
    private readonly FixtureCache cache = new FixtureCache();
    public override bool TrySkipIisCustomErrors { get; set; }
    public override bool SuppressFormsAuthenticationRedirect { get; set; }
    public override bool BufferOutput { get; set; }
    public override int StatusCode { get; set; }
    public override string ContentType { get; set; }
    public override string Charset { get; set; }
    public override HttpCachePolicyBase Cache { get { return cache; } }
    public override NameValueCollection Headers { get { return fields; } }
    public override Stream OutputStream { get { return Bytes; } }
    public override CancellationToken ClientDisconnectedToken { get { return Cancellation; } }
    public override Task FlushAsync()
    {
        Interlocked.Increment(ref Flushes);
        if (FlushObservation != null) FlushObservation();
        FirstFlush.TrySetResult(true);
        return FlushOperation == null ? Task.CompletedTask : FlushOperation();
    }
    public override void Close() { Closed = true; if (Closing != null) Closing(); }
    public override void BinaryWrite(byte[] bytes) { Bytes.Write(bytes, 0, bytes.Length); }
}

sealed class FixtureContext : HttpContextBase
{
    internal readonly FixtureRequest Input = new FixtureRequest();
    internal readonly FixtureResponse Output = new FixtureResponse();
    public override HttpRequestBase Request { get { return Input; } }
    public override HttpResponseBase Response { get { return Output; } }
    public override IPrincipal User { get; set; }
}

sealed class StalledRead : MemoryStream
{
    internal readonly TaskCompletionSource<int> Completion = new TaskCompletionSource<int>();
    public override Task<int> ReadAsync(byte[] buffer, int offset, int count, CancellationToken cancellation)
    { return Completion.Task; }
}

static partial class IisBridgeTests
{
    private static WindowsIdentity person;
    private static int passed;
    private static void Check(bool value, string message) { if (!value) throw new Exception(message); }

    private static FixtureContext Context(string path = "/whoami")
    {
        var context = new FixtureContext { User = new WindowsPrincipal(person) };
        context.Input.Raw = path;
        context.Input.Target = new Uri("https://fixture.invalid" + path);
        if (path == "/echo")
        {
            context.Input.Method = "POST";
            context.Input.MediaType = "application/json";
            context.Input.Fields["X-PCMRP-Probe"] = "1";
        }
        return context;
    }

    private static IisBridge Bridge()
    {
        return new IisBridge("fixture.invalid", async (sid, method, path, body, start, write, cancellation) => {
            await start(200, path == "/events" ? "text/event-stream" : "application/json", cancellation);
            byte[] bytes = path == "/echo" ? body : Encoding.UTF8.GetBytes("synthetic");
            await write(bytes, bytes.Length, cancellation);
        });
    }

    private static async Task Reject(Action<FixtureContext> arrange, int status)
    {
        var context = Context();
        arrange(context);
        var bridge = new IisBridge("fixture.invalid", (sid, method, path, body, start, write, cancellation) => {
            throw new Exception("Rejected input crossed identity boundary");
        });
        await bridge.Process(context);
        Check(context.Output.StatusCode == status && context.Output.Bytes.Length == 0, "policy rejection");
        passed++;
    }

    private static async Task Policy()
    {
        await Reject(c => c.Input.Secure = false, 400);
        await Reject(c => c.Input.Fields["Host"] = "other.invalid", 400);
        await Reject(c => c.Input.Fields["Origin"] = "https://other.invalid", 400);
        await Reject(c => c.Input.Target = new Uri("https://fixture.invalid/whoami?sid=forged"), 400);
        await Reject(c => c.Input.Raw = "/x/../whoami", 400);
        await Reject(c => c.Input.Fields["Transfer-Encoding"] = "chunked", 400);
        await Reject(c => c.Input.Fields["Content-Encoding"] = "gzip", 400);
        await Reject(c => c.User = null, 401);
        await Reject(c => c.User = new GenericPrincipal(new GenericIdentity("forged", "NTLM"), new string[0]), 401);
        await Reject(c => { c.Input.Raw = "/admin"; c.Input.Target = new Uri("https://fixture.invalid/admin"); }, 404);
        await Reject(c => c.Input.Method = "DELETE", 405);
        await Reject(c => c.Input.Declared = 1025, 413);
        await Reject(c => c.Input.Body = new byte[1], 400);
        await Reject(c => c.Input.MediaType = "application/json", 400);
        await Reject(c => c.Input.Fields["X-PCMRP-Probe"] = "1", 400);
        var verified = Context();
        foreach (string name in new[] { "Authorization", "X-Windows-Sid", "X-PCMRP-Role", "X-PCMRP-Assertion", "Forwarded", "X-PCMRP-Contract" })
            verified.Input.Fields[name] = "forged";
        bool called = false;
        var checkedBridge = new IisBridge("fixture.invalid", (sid, method, path, body, start, write, cancellation) => {
            Check(sid == person.User.Value && method == "GET" && path == "/whoami" && body.Length == 0, "verified principal only");
            called = true;
            return start(200, "application/json", cancellation);
        });
        await checkedBridge.Process(verified);
        Check(called && verified.Output.StatusCode == 200, "identity boundary");
        passed++;
        foreach (int count in new[] { 0, 1, 1024, 1025 })
        {
            var echo = Context("/echo");
            echo.Input.Body = new byte[count];
            if (count == 1025) echo.Input.Declared = 1024;
            await Bridge().Process(echo);
            Check(echo.Output.StatusCode == (count <= 1024 ? 200 : 400), "actual body bound");
            Check(echo.Output.Bytes.Length == (count <= 1024 ? count : 0), "exact echo bytes");
            passed++;
        }
        var mismatch = Context("/echo");
        mismatch.Input.Declared = 1;
        await Bridge().Process(mismatch);
        Check(mismatch.Output.StatusCode == 400, "shorter actual body rejected");
        passed++;
    }

    private static async Task CapacityAndIo()
    {
        var release = new TaskCompletionSource<bool>();
        int streamsStarted = 0;
        var bridge = new IisBridge("fixture.invalid", async (sid, method, path, body, start, write, cancellation) => {
            if (path == "/events") { Interlocked.Increment(ref streamsStarted); await release.Task; }
            await start(200, "application/json", cancellation);
        });
        Task first = bridge.Process(Context("/events"));
        Task second = bridge.Process(Context("/events"));
        Check(streamsStarted == 2, "two streams admitted");
        var excess = Context("/events");
        await bridge.Process(excess);
        Check(excess.Output.StatusCode == 503, "stream capacity rejects without queue");
        var independent = Context();
        await bridge.Process(independent);
        Check(independent.Output.StatusCode == 200, "separate short request lane");
        release.SetResult(true);
        await Task.WhenAll(first, second);
        passed++;

        using (var cancellation = new CancellationTokenSource())
        {
            var stalled = Context();
            var read = new StalledRead();
            stalled.Input.Input = read;
            stalled.Output.Closing = () => read.Completion.TrySetException(new IOException("synthetic abort"));
            stalled.Output.Cancellation = cancellation.Token;
            var pending = Bridge().Process(stalled);
            cancellation.Cancel();
            await pending;
            Check(stalled.Output.Closed && read.Completion.Task.IsCompleted, "aborted body settled");
            passed++;
        }
        using (var cancellation = new CancellationTokenSource())
        {
            var stalled = Context();
            var flush = new TaskCompletionSource<bool>();
            stalled.Output.Cancellation = cancellation.Token;
            stalled.Output.FlushOperation = () => flush.Task;
            stalled.Output.Closing = () => flush.TrySetException(new IOException("synthetic abort"));
            var pending = Bridge().Process(stalled);
            await stalled.Output.FirstFlush.Task;
            cancellation.Cancel();
            await pending;
            Check(stalled.Output.Closed && flush.Task.IsCompleted, "aborted flush settled");
            passed++;
        }
        // Deliberately uncooperative native-I/O simulation: timeout is not cleanup.
        // Occupied slots remain held until those operations really settle.
        bridge = Bridge();
        var unfinished = new List<TaskCompletionSource<int>>();
        for (int index = 0; index < 2; index++)
        {
            var stalled = Context();
            var read = new StalledRead();
            stalled.Input.Input = read;
            unfinished.Add(read.Completion);
            using (var cancellation = new CancellationTokenSource())
            {
                stalled.Output.Cancellation = cancellation.Token;
                var pending = bridge.Process(stalled);
                cancellation.Cancel();
                await pending;
                Check(stalled.Output.Closed && !read.Completion.Task.IsCompleted, "unsettled I/O retained");
            }
        }
        var saturated = Context();
        await bridge.Process(saturated);
        Check(saturated.Output.StatusCode == 503, "unsettled slots not reused");
        foreach (var completion in unfinished) completion.SetResult(0);
        var recovered = Context();
        await bridge.Process(recovered);
        Check(recovered.Output.StatusCode == 200, "capacity restored only after actual completion");
        passed++;
    }

    private static async Task Native(string keyPath, string configPath)
    {
        var config = new JavaScriptSerializer().Deserialize<Dictionary<string, string>>(File.ReadAllText(configPath));
        using (var transport = new BackendTransport(config["endpoint"], config["certificate_sha256"]))
        using (var key = new RSACryptoServiceProvider(new CspParameters { Flags = CspProviderFlags.CreateEphemeralKey | CspProviderFlags.NoPrompt }))
        {
            key.PersistKeyInCsp = false;
            key.FromXmlString(File.ReadAllText(keyPath));
            var bridge = new IisBridge("fixture.invalid", (sid, method, path, body, start, write, cancellation) => {
                string assertion = Signer.Sign(key, config["audience"], sid, method, path, body,
                    path == "/echo" ? "application/json" : "", path == "/echo" ? "1" : "");
                return transport.Forward(method, path, body, assertion, start, write, cancellation);
            });
            var who = Context();
            who.Input.Fields["X-Windows-Sid"] = "S-1-5-18";
            await bridge.Process(who);
            Check(who.Output.StatusCode == 200 && !who.Output.Closed, "native actor response");
            var actual = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(Encoding.UTF8.GetString(who.Output.Bytes.ToArray()));
            Check((string)actual["sid"] == person.User.Value, "Python received principal SID");
            var events = Context("/events");
            var pending = bridge.Process(events);
            await events.Output.FirstFlush.Task;
            Check(!pending.IsCompleted, "stream starts before completion");
            var echo = Context("/echo");
            echo.Input.Body = Encoding.UTF8.GetBytes("{\"text\":\"\u00c5 \u03a9 \u4e2d\u6587\"}");
            await bridge.Process(echo);
            Check(echo.Output.StatusCode == 200 && !echo.Output.Closed, "interleaved echo status");
            Check(!pending.IsCompleted, "independent echo completes during stream");
            Check(Convert.ToBase64String(echo.Output.Bytes.ToArray()) == Convert.ToBase64String(echo.Input.Body), "interleaved echo bytes");
            await pending;
            Check(!events.Output.Closed && events.Output.Flushes >= 3 && Encoding.UTF8.GetString(events.Output.Bytes.ToArray()).Contains("id: 3\n"), "finite stream complete");
            using (var cancellation = new CancellationTokenSource())
            {
                var disconnected = Context("/events");
                disconnected.Output.Cancellation = cancellation.Token;
                pending = bridge.Process(disconnected);
                await disconnected.Output.FirstFlush.Task;
                cancellation.Cancel();
                await pending;
                Check(disconnected.Output.Closed, "native disconnect abort");
            }
            Console.WriteLine("{\"principalMatched\":true,\"interleavedEcho\":true,\"incrementalEvents\":true,\"disconnectCompleted\":true}");
        }
    }

    public static int Main(string[] args)
    {
        try
        {
            using (person = WindowsIdentity.GetCurrent())
            {
                if (args.Length == 1 && args[0] == "--identity") Console.WriteLine(person.User.Value);
                else if (args.Length == 1 && args[0] == "--pilot")
                {
                    PilotPolicy().GetAwaiter().GetResult();
                    PilotCapacityAndIo().GetAwaiter().GetResult();
                    Console.WriteLine(passed + " pilot adapter checks passed; fixture context is not live IIS authentication.");
                }
                else if (args.Length == 1 && args[0] == "--service")
                {
                    ServicePolicy().GetAwaiter().GetResult();
                    Console.WriteLine(passed + " service adapter checks passed; fixture context is not live IIS authentication.");
                }
                else if (args.Length == 3 && args[0] == "--pilot-native")
                    PilotNative(args[1], args[2]).GetAwaiter().GetResult();
                else if (args.Length == 2 && args[0] == "--enrollment")
                {
                    Enrollment(args[1]);
                    Console.WriteLine(passed + " enrollment checks passed; no certificate store or network access.");
                }
                else if (args.Length == 2) Native(args[0], args[1]).GetAwaiter().GetResult();
                else if (args.Length == 0)
                {
                    Policy().GetAwaiter().GetResult();
                    CapacityAndIo().GetAwaiter().GetResult();
                    Console.WriteLine(passed + " adapter checks passed; fixture context is not live IIS authentication.");
                }
                else return 1;
            }
            return 0;
        }
        catch (Exception exception)
        {
            Console.Error.WriteLine("Adapter fixture failed: " + exception.GetType().Name + "; " + exception.Message);
            return 1;
        }
    }
}
