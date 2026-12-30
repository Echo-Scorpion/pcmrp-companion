// Synthetic test runner only; never included in a reader installation.
using System;
using System.IO;
using System.Diagnostics;
using System.Threading;
using Pcmrp.SourceReader;
using Pcmrp.BridgeHost;

public static class CaptureFixture
{
    public static int Main(string[] args)
    {
        try
        {
            if (args[0] == "capture")
            {
                var result = SourceCapture.Capture(args[1], args[2]);
                SourceCapture.WriteReceipt(Path.Combine(args[2], "complete.json"), result);
            }
            else if (args[0] == "budget") SourceCapture.CheckOutputBudget(args[1]);
            else if (args[0] == "hash")
            {
                using (var source = new MemoryStream(new byte[3]))
                    SourceCapture.HashRead(source, Int64.Parse(args[1]), null);
            }
            else if (args[0] == "context")
            {
                using (var identity = System.Security.Principal.WindowsIdentity.GetCurrent())
                    Console.WriteLine(new System.Web.Script.Serialization.JavaScriptSerializer().Serialize(new {
                        logonType = Program.CurrentLogonType(identity), sid = identity.User.Value, host = Environment.MachineName
                    }));
            }
            else if (args[0] == "restricted-context" || args[0] == "restricted-forced" || args[0] == "restricted-crash")
            {
                using (var identity = System.Security.Principal.WindowsIdentity.GetCurrent())
                {
                    IntPtr token = RestrictedReader.Create(identity);
                    try
                    {
                        bool hold = args[0] != "restricted-context";
                        using (var desktop = new ReaderDesktop(identity.User.Value))
                        using (var worker = new OwnedWorker(Path.Combine(AppDomain.CurrentDomain.BaseDirectory, "Fixture.exe"),
                            (hold ? "limited-hold" : "limited-context") + " \"" + args[1] + "\"", args[1], args[1], primaryToken: token, desktop: desktop.Name))
                        {
                            if (hold)
                            {
                                var timer = Stopwatch.StartNew();
                                while (!File.Exists(Path.Combine(args[1], "context.json")) && !worker.Exited && timer.ElapsedMilliseconds < 10000)
                                    Thread.Sleep(20);
                                if (!File.Exists(Path.Combine(args[1], "context.json"))) throw new Exception("Restricted readiness failed");
                                if (args[0] == "restricted-crash")
                                {
                                    File.WriteAllText(Path.Combine(args[1], "parent.ready"), "ready");
                                    Thread.Sleep(30000); // Harness kills this exact parent; Job must end the worker.
                                    throw new Exception("Harness did not terminate parent");
                                }
                                if (!worker.StopAndVerify(0) || !worker.ForcedStop || !worker.Completed)
                                    throw new Exception("Restricted forced stop failed");
                                Console.WriteLine("Restricted worker forced stop; Job empty.");
                                return 0;
                            }
                            if (!worker.Wait(10000) || !worker.Completed)
                            {
                                if (!worker.StopAndVerify(0)) throw new Exception("Unverified cleanup");
                                throw new Exception("Worker deadline");
                            }
                            if (worker.ExitCode != 0) throw new Exception("Worker rejected token: " + worker.ExitCode);
                            Console.WriteLine("Restricted worker exited; Job empty.");
                        }
                    }
                    finally { Native.CloseHandle(token); }
                }
            }
            else if (args[0] == "limited-context" || args[0] == "limited-hold")
            {
                using (var identity = System.Security.Principal.WindowsIdentity.GetCurrent())
                {
                    bool administrator = new System.Security.Principal.WindowsPrincipal(identity).IsInRole(
                        System.Security.Principal.WindowsBuiltInRole.Administrator);
                    bool protectedDenied = false;
                    try { File.ReadAllText(Path.Combine(args[1], "admin-only.txt")); }
                    catch (UnauthorizedAccessException) { protectedDenied = true; }
                    if (administrator || !protectedDenied) throw new Exception("Token reduction failed");
                    SourceCapture.WriteReceipt(Path.Combine(args[1], "context.pending"), new {
                        sid = identity.User.Value, elevated = administrator, protectedReadDenied = protectedDenied,
                        logonType = Program.CurrentLogonType(identity), sessionId = Process.GetCurrentProcess().SessionId,
                        processId = Process.GetCurrentProcess().Id
                    });
                    File.Move(Path.Combine(args[1], "context.pending"), Path.Combine(args[1], "context.json"));
                    if (args[0] == "limited-hold") Thread.Sleep(30000);
                }
            }
            else throw new InvalidOperationException("Unknown fixture mode.");
            return 0;
        }
        catch (Exception error)
        {
            Console.Error.WriteLine(error.GetType().Name + ": " + error.Message);
            return 1;
        }
    }
}
