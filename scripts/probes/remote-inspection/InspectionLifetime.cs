using System;
using System.ComponentModel;
using System.IO;
using System.Net;
using System.Net.NetworkInformation;
using System.Runtime.InteropServices;
using System.Threading;

namespace Pcmrp
{
    public static class InspectionLifetime
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct BasicLimits
        {
            internal long PerProcessTime, PerJobTime;
            internal uint Flags;
            internal UIntPtr MinimumWorkingSet, MaximumWorkingSet;
            internal uint ActiveProcessLimit;
            internal UIntPtr Affinity;
            internal uint PriorityClass, SchedulingClass;
        }

        [StructLayout(LayoutKind.Sequential)]
        private struct ExtendedLimits
        {
            internal BasicLimits Basic;
            internal ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
            internal UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
        }

        public static void Arm(Stream lifetimePipe, int deadlineMilliseconds, string connection)
        {
            if (lifetimePipe == null || !lifetimePipe.CanRead || deadlineMilliseconds <= 0)
                throw new ArgumentException("A live inspection pipe and deadline are required.");

            IPEndPoint local = null;
            IPEndPoint remote = null;
            if (!String.IsNullOrEmpty(connection))
            {
                var fields = connection.Split(new[] { ' ' }, StringSplitOptions.RemoveEmptyEntries);
                if (fields.Length != 4) throw new ArgumentException("Expected a dedicated SSH connection.");
                remote = new IPEndPoint(IPAddress.Parse(fields[0]), Int32.Parse(fields[1]));
                local = new IPEndPoint(IPAddress.Parse(fields[2]), Int32.Parse(fields[3]));
            }

            // The unnamed handle is private to the inspector. Every process it
            // starts stays in this job, and closing the last handle ends the tree.
            IntPtr job = CreateJobObject(IntPtr.Zero, null);
            if (job == IntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
            bool assigned = false;
            try
            {
                var limits = new ExtendedLimits();
                limits.Basic.Flags = 0x2000; // JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE
                Check(SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(typeof(ExtendedLimits))));
                var disconnect = new Thread(delegate()
                {
                    try { lifetimePipe.ReadByte(); }
                    finally { Stop(job, 76); }
                }) { IsBackground = true };
                var deadline = new Thread(delegate()
                {
                    Thread.Sleep(deadlineMilliseconds);
                    Stop(job, 75);
                }) { IsBackground = true };
                Check(AssignProcessToJobObject(job, GetCurrentProcess()));
                assigned = true;
                deadline.Start();
                if (local != null)
                {
                    if (!Connected(local, remote)) throw new IOException("The exact SSH connection is not established.");
                    // Windows OpenSSH can retain the input handle after TCP
                    // closes. Watch that connection independently of the deadline.
                    var connectionMonitor = new Thread(delegate()
                    {
                        try
                        {
                            while (Connected(local, remote)) Thread.Sleep(1000);
                        }
                        finally { Stop(job, 76); }
                    }) { IsBackground = true };
                    connectionMonitor.Start();
                }
                disconnect.Start();
            }
            catch
            {
                if (!assigned) CloseHandle(job);
                throw;
            }
        }

        private static bool Connected(IPEndPoint local, IPEndPoint remote)
        {
            foreach (var entry in IPGlobalProperties.GetIPGlobalProperties().GetActiveTcpConnections())
                if (entry.State == TcpState.Established && entry.LocalEndPoint.Equals(local) &&
                    entry.RemoteEndPoint.Equals(remote)) return true;
            return false;
        }

        private static void Check(bool succeeded)
        {
            if (!succeeded) throw new Win32Exception(Marshal.GetLastWin32Error());
        }

        private static void Stop(IntPtr job, uint code)
        {
            if (!TerminateJobObject(job, code))
                Environment.FailFast("Could not terminate the owned inspection job.");
        }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateJobObject(IntPtr attributes, string name);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits information, uint size);
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool AssignProcessToJobObject(IntPtr job, IntPtr process);
        [DllImport("kernel32.dll")]
        private static extern IntPtr GetCurrentProcess();
        [DllImport("kernel32.dll", SetLastError = true)]
        private static extern bool TerminateJobObject(IntPtr job, uint code);
        [DllImport("kernel32.dll")]
        private static extern bool CloseHandle(IntPtr handle);
    }
}
