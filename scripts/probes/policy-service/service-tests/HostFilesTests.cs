using System;
using System.Diagnostics;
using System.IO;
using Pcmrp.BridgeHost;

internal static class HostFilesTests
{
    private const string Initial = "{\"jobEmpty\":false}";
    private const string Terminal = "{\"jobEmpty\":true}";

    private static void Check(bool value, string message)
    { if (!value) throw new InvalidOperationException(message); }

    internal static void Run(string root, string scenario)
    {
        Check(File.Exists(Path.Combine(root, "synthetic.marker")), "synthetic fixture required");
        string path = Path.Combine(root, "supervisor.json"), pending = path + ".next";
        HostFiles.Publish(path, Initial);
        Check(File.ReadAllText(path) == Initial && !File.Exists(pending), "initial publication");
        int calls = 0;
        if (scenario == "retained")
        {
            HostFiles.WriteNew(pending, "prior interrupted publication");
            bool rejected = false;
            try { HostFiles.Publish(path, Terminal, (source, destination) => calls++); }
            catch (IOException) { rejected = true; }
            Check(rejected && calls == 0, "retained pending file must not be adopted");
            Check(File.ReadAllText(path) == Initial && File.ReadAllText(pending) == "prior interrupted publication",
                "retained evidence unchanged");
        }
        else
        {
            string[] parts = scenario.Split('-');
            int code = int.Parse(parts[1], System.Globalization.CultureInfo.InvariantCulture);
            bool transient = parts[0] == "transient", bounded = parts[0] == "bounded";
            var fault = new IOException("injected Windows replacement failure", unchecked((int)0x80070000) | code);
            var watch = Stopwatch.StartNew();
            IOException failure = null;
            try
            {
                HostFiles.Publish(path, Terminal, (source, destination) => {
                    calls++;
                    Check(source == pending && destination == path, "same publication paths on every attempt");
                    Check(File.ReadAllText(path) == Initial && File.ReadAllText(pending) == Terminal,
                        "both original names and contents retained before replacement");
                    if (!transient || calls == 1) throw fault;
                    File.Replace(source, destination, null);
                });
            }
            catch (IOException error) { failure = error; }
            if (transient)
            {
                Check(failure == null && calls >= 2, "transient replacement error must recover");
                Check(File.ReadAllText(path) == Terminal && !File.Exists(pending), "terminal receipt published");
            }
            else
            {
                Check(Object.ReferenceEquals(failure, fault), "original failure is preserved");
                Check(bounded ? calls > 1 && watch.ElapsedMilliseconds >= 500 && watch.ElapsedMilliseconds < 5000
                    : calls == 1, "only recoverable errors receive a bounded retry");
                Check(File.ReadAllText(path) == Initial && File.ReadAllText(pending) == Terminal,
                    "failed publication retains both pieces of evidence");
            }
        }
        Console.WriteLine("publication " + scenario + " passed");
    }
}
