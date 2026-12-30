using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Security.Principal;
using System.ServiceProcess;
using System.Threading;

namespace Pcmrp.BridgeHost
{
    internal sealed class BridgeService : ServiceBase
    {
        private readonly ServiceDefinition definition;
        private readonly Func<string, IServiceRuntime> createRuntime;
        private readonly object gate = new object();
        private IServiceRuntime runtime;
        private Timer monitor;
        private int stopping;

        private BridgeService(ServiceDefinition definition, Func<string, IServiceRuntime> createRuntime)
        {
            this.definition = definition;
            this.createRuntime = createRuntime;
            ServiceName = definition.Name;
            CanStop = true;
            CanShutdown = true;
            AutoLog = false;
        }

        protected override void OnStart(string[] args)
        {
            lock (gate)
            {
                if (args.Length != 0 || runtime != null) throw new InvalidOperationException("Invalid isolated service start.");
                var expected = (SecurityIdentifier)new NTAccount("NT SERVICE\\" + definition.Name).Translate(typeof(SecurityIdentifier));
                using (var identity = WindowsIdentity.GetCurrent())
                    if (identity.User == null || !identity.User.Equals(expected)) throw new InvalidOperationException("Unexpected runtime identity.");
                string root = definition.Root;
                runtime = createRuntime(root);
                try
                {
                    // Warmed Companion views can exceed the default SCM wait hint.
                    RequestAdditionalTime(definition.StartupMilliseconds + 10000);
                    runtime.Start();
                    stopping = 0;
                    monitor = new Timer(_ => {
                        bool stop;
                        lock (gate) stop = runtime != null && runtime.ShouldStop;
                        if (stop && Interlocked.Exchange(ref stopping, 1) == 0) Stop();
                    }, null, 1000, 1000);
                }
                catch
                {
                    try { runtime.Dispose(); }
                    finally { runtime = null; }
                    throw;
                }
            }
        }

        protected override void OnStop()
        {
            lock (gate)
            {
                if (monitor != null) { monitor.Dispose(); monitor = null; }
                if (runtime == null) return;
                try
                {
                    // Shutdown need not be an SCM stop-pending state. Failure
                    // to extend the wait hint must never skip process cleanup.
                    try { RequestAdditionalTime(definition.GracefulMilliseconds + 10000); }
                    catch (InvalidOperationException) { }
                    runtime.Stop();
                }
                finally
                {
                    try { runtime.Dispose(); }
                    finally { runtime = null; }
                }
            }
        }

        protected override void OnShutdown() { OnStop(); }

        private static void Register(ServiceDefinition definition)
        {
            using (var identity = WindowsIdentity.GetCurrent())
                if (!new WindowsPrincipal(identity).IsInRole(WindowsBuiltInRole.Administrator))
                    throw new InvalidOperationException("Administrator registration required.");
            string executable = Path.Combine(definition.Root, definition.ServiceDirectory, definition.ServiceExecutable);
            if (!String.Equals(Process.GetCurrentProcess().MainModule.FileName, executable, StringComparison.OrdinalIgnoreCase))
                throw new InvalidOperationException("Registration requires the prepared installed path.");
            IntPtr manager = OpenSCManager(null, null, 2);
            if (manager == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
            try
            {
                // NULL password enrolls the virtual identity; no SAM account
                // or personal Windows credential is created or copied.
                IntPtr service = CreateService(manager, definition.Name, definition.DisplayName, 1,
                    0x10, 4, 1, "\"" + executable + "\"", null, IntPtr.Zero, null, "NT SERVICE\\" + definition.Name, null);
                if (service == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                CloseServiceHandle(service);
            }
            finally { CloseServiceHandle(manager); }
        }

        internal static int RunProfile(string[] args, ServiceDefinition definition, Func<string, IServiceRuntime> createRuntime = null)
        {
            try
            {
                if (args.Length == 1 && args[0] == "--register") Register(definition);
                else if (args.Length == 0) Run(new BridgeService(definition, createRuntime ?? (root =>
                    new ServiceRuntime(definition, root, Path.Combine(root, "worker", definition.WorkerExecutable), "--root \"" + root + "\""))));
                else return 2;
                return 0;
            }
            catch (Exception) { return 1; }
        }

        private static int Main(string[] args) { return RunProfile(args, ServiceDefinition.Bridge); }

        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "OpenSCManagerW")]
        private static extern IntPtr OpenSCManager(string machine, string database, uint access);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateServiceW")]
        private static extern IntPtr CreateService(IntPtr manager, string name, string display, uint access, uint type, uint start,
            uint error, string binary, string group, IntPtr tag, string dependencies, string account, string password);
        [DllImport("advapi32.dll")] private static extern bool CloseServiceHandle(IntPtr handle);
    }
}
