using System;
using System.ComponentModel;
using System.Diagnostics;
using System.IO;
using System.Runtime.InteropServices;
using System.Text;
using System.Threading;
using Microsoft.Win32.SafeHandles;

namespace Pcmrp.BridgeHost
{
    // Owns handles from creation. No observed PID or process-name termination.
    internal sealed class OwnedWorker : IDisposable
    {
        private IntPtr job;
        private IntPtr process;
        private IntPtr suspendedThread;
        internal uint ProcessId { get; private set; }
        internal bool ForcedStop { get; private set; }
        internal bool Exited { get { return Native.WaitForSingleObject(process, 0) == 0; } }
        internal bool Completed
        {
            get
            {
                var accounting = new Native.Accounting();
                Native.Check(Native.QueryInformationJobObject(job, 1, ref accounting,
                    (uint)Marshal.SizeOf(accounting), IntPtr.Zero));
                return accounting.ActiveProcesses == 0 && Exited;
            }
        }
        internal uint ExitCode
        {
            get { uint code; Native.Check(Native.GetExitCodeProcess(process, out code)); return code; }
        }

        internal OwnedWorker(string executable, string arguments, string directory, string temporary, bool startSuspended = false, uint maximumProcesses = 8, IntPtr primaryToken = default(IntPtr), string desktop = null, ulong maximumMemoryBytes = 0)
        {
            if (maximumProcesses != 8 && maximumProcesses != 24 && maximumProcesses != 64) throw new ArgumentOutOfRangeException("maximumProcesses");
            if (maximumMemoryBytes != 0 && maximumMemoryBytes != 2147483648UL) throw new ArgumentOutOfRangeException("maximumMemoryBytes");
            if (!Path.IsPathRooted(executable) || !File.Exists(executable)
                || executable.IndexOf('"') >= 0 || directory.IndexOf('"') >= 0)
                throw new ArgumentException("Invalid owned worker path.");
            job = Native.CreateJobObject(IntPtr.Zero, null);
            Native.Check(job != IntPtr.Zero);
            IntPtr attributes = IntPtr.Zero, handles = IntPtr.Zero, environment = IntPtr.Zero, desktopName = IntPtr.Zero;
            var created = new Native.ProcessInfo();
            bool initialized = false;
            try
            {
                var limits = new Native.ExtendedLimits();
                limits.Basic.LimitFlags = 0x2000 | 0x8; // KILL_ON_JOB_CLOSE | ACTIVE_PROCESS
                limits.Basic.ActiveProcessLimit = maximumProcesses;
                if (maximumMemoryBytes != 0)
                {
                    limits.Basic.LimitFlags |= 0x200; // JOB_MEMORY: aggregate committed memory.
                    limits.JobMemory = new UIntPtr(maximumMemoryBytes);
                }
                Native.Check(Native.SetInformationJobObject(job, 9, ref limits, (uint)Marshal.SizeOf(limits)));
                UIntPtr bytes = UIntPtr.Zero;
                Native.InitializeProcThreadAttributeList(IntPtr.Zero, 1, 0, ref bytes);
                if (bytes == UIntPtr.Zero) throw new Win32Exception(Marshal.GetLastWin32Error());
                attributes = Marshal.AllocHGlobal(checked((int)bytes.ToUInt64()));
                Native.Check(Native.InitializeProcThreadAttributeList(attributes, 1, 0, ref bytes));
                initialized = true;
                handles = Marshal.AllocHGlobal(IntPtr.Size);
                Marshal.WriteIntPtr(handles, job);
                Native.Check(Native.UpdateProcThreadAttribute(attributes, 0, new IntPtr(0x0002000D),
                    handles, new UIntPtr((uint)IntPtr.Size), IntPtr.Zero, IntPtr.Zero));
                var start = new Native.StartInfoEx();
                start.Info.Size = (uint)Marshal.SizeOf(start);
                start.Attributes = attributes;
                if (desktop != null) { desktopName = Marshal.StringToHGlobalUni(desktop); start.Info.Desktop = desktopName; }
                string windows = Environment.GetFolderPath(Environment.SpecialFolder.Windows);
                // Explicit per-child environment. No inherited Python/proxy/user
                // settings; the service account owns only its dedicated temp area.
                string values = "PATH=" + windows + "\\System32\0ProgramData="
                    + Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData)
                    + "\0SystemRoot=" + windows + "\0TEMP=" + temporary + "\0TMP=" + temporary + "\0windir=" + windows + "\0\0";
                environment = Marshal.StringToHGlobalUni(values);
                var command = new StringBuilder("\"" + executable + "\" " + arguments);
                // Restricted readers need no console. CREATE_NO_WINDOW failed
                // DLL initialization under the actual reduced batch token.
                // Existing service launches retain their original flags.
                uint flags = (primaryToken == IntPtr.Zero ? 0x08000000u : 0x8u) // NO_WINDOW / DETACHED_PROCESS
                    | 0x00080000 | 0x00000400 | 0x4; // EXTENDED | UNICODE_ENV | SUSPENDED
                Native.Check(primaryToken == IntPtr.Zero
                    ? Native.CreateProcess(executable, command, IntPtr.Zero, IntPtr.Zero, false,
                        flags, environment, directory, ref start, out created)
                    : Native.CreateProcessAsUser(primaryToken, executable, command, IntPtr.Zero, IntPtr.Zero, false,
                        flags, environment, directory, ref start, out created));
                process = created.Process;
                ProcessId = created.ProcessId;
                bool member;
                Native.Check(Native.IsProcessInJob(process, job, out member));
                if (!member) throw new InvalidOperationException("Creation-time containment missing.");
                suspendedThread = created.Thread;
                created.Thread = IntPtr.Zero; // This owner now retains the exact primary thread.
                if (!startSuspended) Resume();
            }
            catch
            {
                if (process != IntPtr.Zero)
                {
                    Native.TerminateProcess(process, 72); // Exact creation handle, never a looked-up PID.
                    Native.WaitForSingleObject(process, 5000);
                }
                Dispose();
                throw;
            }
            finally
            {
                if (created.Thread != IntPtr.Zero) Native.CloseHandle(created.Thread);
                if (initialized) Native.DeleteProcThreadAttributeList(attributes);
                if (attributes != IntPtr.Zero) Marshal.FreeHGlobal(attributes);
                if (handles != IntPtr.Zero) Marshal.FreeHGlobal(handles);
                if (environment != IntPtr.Zero) Marshal.FreeHGlobal(environment);
                if (desktopName != IntPtr.Zero) Marshal.FreeHGlobal(desktopName);
            }
        }

        internal bool Wait(int milliseconds) { return Native.WaitForSingleObject(process, (uint)milliseconds) == 0; }

        // Hold the verified member's kernel object so its identifier cannot be
        // reused while a protocol-specific graceful signal is outstanding.
        internal MemberProcess RetainLiveProcess(uint processId)
        {
            IntPtr observed = Native.OpenProcess(0x00101000, false, processId); // synchronize + query-limited
            if (observed == IntPtr.Zero) return null;
            try
            {
                bool member;
                Native.Check(Native.IsProcessInJob(observed, job, out member));
                if (!member || Native.WaitForSingleObject(observed, 0) != 258) return null;
                var retained = new MemberProcess(observed, processId);
                observed = IntPtr.Zero;
                return retained;
            }
            finally { if (observed != IntPtr.Zero) Native.CloseHandle(observed); }
        }

        internal void Resume()
        {
            if (suspendedThread == IntPtr.Zero) throw new InvalidOperationException("Worker was already resumed or disposed.");
            if (Native.ResumeThread(suspendedThread) == UInt32.MaxValue) throw new Win32Exception(Marshal.GetLastWin32Error());
            Native.CloseHandle(suspendedThread);
            suspendedThread = IntPtr.Zero;
        }

        internal bool StopAndVerify(int gracefulMilliseconds)
        {
            var initial = new Native.Accounting();
            var grace = Stopwatch.StartNew();
            do
            {
                Native.Check(Native.QueryInformationJobObject(job, 1, ref initial, (uint)Marshal.SizeOf(initial), IntPtr.Zero));
                if (initial.ActiveProcesses == 0 && Wait(0)) return true;
                if (grace.ElapsedMilliseconds >= gracefulMilliseconds) break;
                Thread.Sleep(25);
            } while (true);
            if (initial.ActiveProcesses != 0) { ForcedStop = true; Native.Check(Native.TerminateJobObject(job, 73)); }
            var timer = Stopwatch.StartNew();
            while (timer.ElapsedMilliseconds < 5000)
            {
                var accounting = new Native.Accounting();
                Native.Check(Native.QueryInformationJobObject(job, 1, ref accounting, (uint)Marshal.SizeOf(accounting), IntPtr.Zero));
                if (accounting.ActiveProcesses == 0 && Wait(0)) return true;
                Thread.Sleep(25);
            }
            return false;
        }

        public void Dispose()
        {
            // Unnamed/non-inheritable handle: closing our last handle also kills
            // ordinary CreateProcess descendants if the supervisor exits early.
            if (job != IntPtr.Zero) { Native.CloseHandle(job); job = IntPtr.Zero; }
            if (suspendedThread != IntPtr.Zero) { Native.CloseHandle(suspendedThread); suspendedThread = IntPtr.Zero; }
            if (process != IntPtr.Zero) { Native.CloseHandle(process); process = IntPtr.Zero; }
        }
    }

    internal sealed class MemberProcess : IDisposable
    {
        private readonly SafeWaitHandle handle;
        internal uint ProcessId { get; private set; }
        internal bool Exited { get { return Native.WaitForSingleObject(handle, 0) == 0; } }
        internal MemberProcess(IntPtr handle, uint processId)
        { this.handle = new SafeWaitHandle(handle, true); ProcessId = processId; }
        public void Dispose() { handle.Dispose(); }
    }

    internal static class Native
    {
        internal static void Check(bool value) { if (!value) throw new Win32Exception(Marshal.GetLastWin32Error()); }
        [StructLayout(LayoutKind.Sequential)] internal struct BasicLimits
        {
            internal long ProcessTime, JobTime;
            internal uint LimitFlags;
            internal UIntPtr MinimumWorkingSet, MaximumWorkingSet;
            internal uint ActiveProcessLimit;
            internal UIntPtr Affinity;
            internal uint Priority, Scheduling;
        }
        [StructLayout(LayoutKind.Sequential)] internal struct ExtendedLimits
        {
            internal BasicLimits Basic;
            internal ulong ReadOperations, WriteOperations, OtherOperations, ReadBytes, WriteBytes, OtherBytes;
            internal UIntPtr ProcessMemory, JobMemory, PeakProcessMemory, PeakJobMemory;
        }
        [StructLayout(LayoutKind.Sequential)] internal struct Accounting
        {
            internal long UserTime, KernelTime, PeriodUserTime, PeriodKernelTime;
            internal uint PageFaults, TotalProcesses, ActiveProcesses, TerminatedProcesses;
        }
        [StructLayout(LayoutKind.Sequential)] internal struct StartInfo
        {
            internal uint Size;
            internal IntPtr Reserved, Desktop, Title;
            internal uint X, Y, XSize, YSize, XCount, YCount, Fill, Flags;
            internal ushort Show, ReservedLength;
            internal IntPtr ReservedBytes, Input, Output, Error;
        }
        [StructLayout(LayoutKind.Sequential)] internal struct StartInfoEx { internal StartInfo Info; internal IntPtr Attributes; }
        [StructLayout(LayoutKind.Sequential)] internal struct ProcessInfo
        { internal IntPtr Process, Thread; internal uint ProcessId, ThreadId; }

        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateJobObjectW")]
        internal static extern IntPtr CreateJobObject(IntPtr security, string name);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern bool SetInformationJobObject(IntPtr job, int kind, ref ExtendedLimits data, uint size);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern bool QueryInformationJobObject(IntPtr job, int kind, ref Accounting data, uint size, IntPtr length);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern bool InitializeProcThreadAttributeList(IntPtr list, int count, uint flags, ref UIntPtr size);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern bool UpdateProcThreadAttribute(IntPtr list, uint flags, IntPtr attribute, IntPtr value, UIntPtr size, IntPtr previous, IntPtr returned);
        [DllImport("kernel32.dll")] internal static extern void DeleteProcThreadAttributeList(IntPtr list);
        [DllImport("kernel32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateProcessW")]
        internal static extern bool CreateProcess(string application, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity, bool inherit,
            uint flags, IntPtr environment, string directory, ref StartInfoEx startup, out ProcessInfo process);
        [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true, EntryPoint = "CreateProcessAsUserW")]
        internal static extern bool CreateProcessAsUser(IntPtr token, string application, StringBuilder command, IntPtr processSecurity, IntPtr threadSecurity, bool inherit,
            uint flags, IntPtr environment, string directory, ref StartInfoEx startup, out ProcessInfo process);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern bool IsProcessInJob(IntPtr process, IntPtr job, out bool member);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern uint ResumeThread(IntPtr thread);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern IntPtr OpenProcess(uint access, bool inherit, uint processId);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern bool TerminateProcess(IntPtr process, uint code);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern bool TerminateJobObject(IntPtr job, uint code);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern bool GetExitCodeProcess(IntPtr process, out uint code);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern uint WaitForSingleObject(IntPtr handle, uint milliseconds);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern uint WaitForSingleObject(SafeWaitHandle handle, uint milliseconds);
        [DllImport("kernel32.dll", SetLastError = true)] internal static extern bool CloseHandle(IntPtr handle);
    }
}
