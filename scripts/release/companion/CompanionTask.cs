using System;
using System.Diagnostics;
using System.IO;
using System.Linq;

// Task Scheduler starts this Windows GUI executable in the enrolled user's session.
// PowerShell gets no console at process creation, including during its own startup.
internal static class CompanionTask
{
    private static int Main(string[] args)
    {
        try
        {
            int file = Array.IndexOf(args, "-File");
            if (file < 0 || file + 2 >= args.Length) return 2;
            string options = String.Join(" ", args.Take(file));
            string script = args[file + 1];
            if (!Path.IsPathRooted(script) || !File.Exists(script)) return 2;
            string name = Path.GetFileName(script);
            string tail = args[file + 2];
            bool standard = options == "-NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned";
            bool update = standard && name == "CompanionUpdate.ps1" && tail == "-Mode" && args.Length == file + 4 && args[file + 3] == "Check";
            bool publish = standard && name == "Sync-CompanionStableSetup.ps1" && tail == "-SetupConfigurationPath" &&
                args.Length == file + 4 && Path.IsPathRooted(args[file + 3]) && File.Exists(args[file + 3]);
            bool suppliers = options == "-NoProfile -NonInteractive -WindowStyle Hidden" && name == "refresh.ps1" &&
                tail == "-Refresh" && args.Length == file + 3;
            if (!update && !publish && !suppliers) return 2;
            // Paths name existing files, so they cannot end in a separator or contain a quotation mark.
            string arguments = String.Join(" ", args.Select(value => "\"" + value + "\""));
            var start = new ProcessStartInfo(Path.Combine(Environment.SystemDirectory, @"WindowsPowerShell\v1.0\powershell.exe"), arguments);
            start.UseShellExecute = false;
            start.CreateNoWindow = true;
            using (var child = Process.Start(start))
            {
                child.WaitForExit();
                return child.ExitCode;
            }
        }
        catch (Exception) { return 1; }
    }
}
