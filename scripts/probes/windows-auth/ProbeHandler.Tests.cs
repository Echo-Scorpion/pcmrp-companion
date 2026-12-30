using System;
using System.Collections.Specialized;
using System.IO;
using System.Security.Principal;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web;
using Pcmrp.AuthProof;

sealed class Request : HttpRequestBase
{
    internal bool Secure = true;
    internal Uri Target = new Uri("https://fixture.invalid/whoami");
    internal string Method = "GET";
    internal byte[] Body = new byte[0];
    internal int? DeclaredLength;
    internal string MediaType = "application/json";
    internal readonly NameValueCollection Fields = new NameValueCollection();
    private Stream stream;
    public override bool IsSecureConnection { get { return Secure; } }
    public override Uri Url { get { return Target; } }
    public override string HttpMethod { get { return Method; } }
    public override string ContentType { get { return MediaType; } }
    public override int ContentLength { get { return DeclaredLength ?? Body.Length; } }
    public override NameValueCollection Headers { get { return Fields; } }
    public override Stream InputStream { get { return stream ?? (stream = new MemoryStream(Body)); } }
}

sealed class Cache : HttpCachePolicyBase
{
    public override void SetCacheability(HttpCacheability value) { }
    public override void SetNoStore() { }
}

sealed class Response : HttpResponseBase
{
    internal readonly MemoryStream Bytes = new MemoryStream();
    internal readonly TaskCompletionSource<bool> FirstFlush = new TaskCompletionSource<bool>();
    internal CancellationToken Cancellation;
    internal int FlushCount;
    private readonly Cache cache = new Cache();
    private readonly NameValueCollection fields = new NameValueCollection();
    public override bool TrySkipIisCustomErrors { get; set; }
    public override bool BufferOutput { get; set; }
    public override int StatusCode { get; set; }
    public override string ContentType { get; set; }
    public override HttpCachePolicyBase Cache { get { return cache; } }
    public override NameValueCollection Headers { get { return fields; } }
    public override Stream OutputStream { get { return Bytes; } }
    public override CancellationToken ClientDisconnectedToken { get { return Cancellation; } }
    public override void Flush() { FlushCount++; FirstFlush.TrySetResult(true); }
}

sealed class Context : HttpContextBase
{
    internal readonly Request Input = new Request();
    internal readonly Response Output = new Response();
    public override HttpRequestBase Request { get { return Input; } }
    public override HttpResponseBase Response { get { return Output; } }
    public override IPrincipal User { get; set; }
}

static class ProbeTests
{
    private static int passed;
    private static WindowsIdentity person;
    private static string sid;

    private static Context Create(string path)
    {
        var context = new Context { User = new WindowsPrincipal(person) };
        context.Input.Target = new Uri("https://fixture.invalid" + path);
        return context;
    }

    private static void Check(bool condition, string message)
    {
        if (!condition) throw new Exception(message);
    }

    private static void Case(string name, Action<Context> arrange, int status)
    {
        var context = Create("/whoami");
        arrange(context);
        ProbeHandler.ProcessAsync(context, sid).GetAwaiter().GetResult();
        Check(context.Output.StatusCode == status, name + " status");
        Check(context.Output.Bytes.Length == 0, name + " leaked body");
        passed++;
    }

    private static async Task Run()
    {
        Case("plaintext", c => c.Input.Secure = false, 400);
        Case("browser origin", c => c.Input.Fields["Origin"] = "https://untrusted.invalid", 400);
        Case("query credentials", c => c.Input.Target = new Uri("https://fixture.invalid/whoami?token=x"), 400);
        Case("anonymous", c => c.User = null, 401);
        Case("claimed Windows name", c => c.User = new GenericPrincipal(new GenericIdentity(person.Name, "NTLM"), new string[0]), 401);
        Case("unsupported route", c => c.Input.Target = new Uri("https://fixture.invalid/admin"), 404);
        Case("wrong method", c => c.Input.Method = "DELETE", 405);
        Case("missing native header", c => { c.Input.Target = new Uri("https://fixture.invalid/echo"); c.Input.Method = "POST"; }, 400);

        foreach (var allowed in new[] { "S-1-5-18", "", null })
        {
            var denied = Create("/whoami");
            ProbeHandler.ProcessAsync(denied, allowed).GetAwaiter().GetResult();
            Check(denied.Output.StatusCode == 403 && denied.Output.Bytes.Length == 0, "allowlist must fail closed");
            passed++;
        }
        var who = Create("/whoami");
        who.Input.Fields["X-Windows-Sid"] = "S-1-5-18";
        await ProbeHandler.ProcessAsync(who, sid);
        Check(Encoding.UTF8.GetString(who.Output.Bytes.ToArray()).Contains(sid), "verified SID wins over header");
        Check(!who.Output.BufferOutput && who.Output.Headers["X-Content-Type-Options"] == "nosniff", "response controls");
        passed++;

        foreach (var length in new[] { 0, 17, 1024, 1025 })
        {
            var echo = Create("/echo");
            echo.Input.Method = "POST";
            echo.Input.Fields["X-PCMRP-Probe"] = "1";
            echo.Input.Body = new byte[length];
            echo.Input.DeclaredLength = 0; // Do not rely on client size claims.
            await ProbeHandler.ProcessAsync(echo, sid);
            Check(echo.Output.StatusCode == (length <= 1024 ? 200 : 413), "actual echo length bound");
            Check(echo.Output.Bytes.Length == (length <= 1024 ? length : 0), "echo byte count");
            passed++;
        }
        var events = Create("/events");
        Task pending = ProbeHandler.ProcessAsync(events, sid);
        await events.Output.FirstFlush.Task;
        Check(!pending.IsCompleted && events.Output.FlushCount == 1, "first event must flush before completion");
        await pending;
        Check(events.Output.FlushCount == 3 && events.Output.ContentType == "text/event-stream", "finite stream");
        Check(Encoding.UTF8.GetString(events.Output.Bytes.ToArray()).Contains("id: 3\n"), "event sequence");
        passed++;

        var disconnected = Create("/events");
        using (var cancellation = new CancellationTokenSource())
        {
            disconnected.Output.Cancellation = cancellation.Token;
            var task = ProbeHandler.ProcessAsync(disconnected, sid);
            await disconnected.Output.FirstFlush.Task;
            cancellation.Cancel();
            try { await task; throw new Exception("disconnect ignored"); }
            catch (OperationCanceledException) { }
            Check(disconnected.Output.FlushCount == 1, "no events after disconnect");
            passed++;
        }
    }

    public static int Main()
    {
        try
        {
            using (person = WindowsIdentity.GetCurrent())
            {
                sid = person.User.Value;
                Run().GetAwaiter().GetResult();
            }
            Console.WriteLine(passed + " handler policy/stream fixture checks passed (not IIS authentication proof).");
            return 0;
        }
        catch (Exception exception) { Console.Error.WriteLine(exception); return 1; }
    }
}
