using System;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using Pcmrp.BridgeHost;

namespace Pcmrp.SourceReader
{
    // A private noninteractive window station gives the reduced process explicit
    // user access without changing the existing SSH/task desktop's permissions.
    internal sealed class ReaderDesktop : IDisposable
    {
        [StructLayout(LayoutKind.Sequential)]
        private struct SecurityAttributes { public int Size; public IntPtr Descriptor; public int Inherit; }
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateWindowStation(string name, uint flags, uint access, ref SecurityAttributes security);
        [DllImport("user32.dll", SetLastError = true)] private static extern IntPtr GetProcessWindowStation();
        [DllImport("user32.dll", SetLastError = true)] private static extern bool SetProcessWindowStation(IntPtr station);
        [DllImport("user32.dll", CharSet = CharSet.Unicode, SetLastError = true)]
        private static extern IntPtr CreateDesktop(string name, string device, IntPtr mode, uint flags, uint access, ref SecurityAttributes security);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool CloseDesktop(IntPtr desktop);
        [DllImport("user32.dll", SetLastError = true)] private static extern bool CloseWindowStation(IntPtr station);
        private IntPtr station, desktop;
        internal string Name { get; private set; }

        internal ReaderDesktop(string sid)
        {
            var descriptor = new RawSecurityDescriptor("D:P(A;;GA;;;SY)(A;;GA;;;" + sid + ")S:(ML;;NW;;;ME)");
            var bytes = new byte[descriptor.BinaryLength];
            descriptor.GetBinaryForm(bytes, 0);
            IntPtr original = GetProcessWindowStation();
            Native.Check(original != IntPtr.Zero);
            IntPtr memory = Marshal.AllocHGlobal(bytes.Length);
            try
            {
                Marshal.Copy(bytes, 0, memory, bytes.Length);
                var attributes = new SecurityAttributes { Size = Marshal.SizeOf(typeof(SecurityAttributes)), Descriptor = memory };
                string stationName = "PCMRP-Source-" + Guid.NewGuid().ToString("N");
                station = CreateWindowStation(stationName, 0, 0xF037F, ref attributes);
                Native.Check(station != IntPtr.Zero);
                Native.Check(SetProcessWindowStation(station));
                try
                {
                    desktop = CreateDesktop("Default", null, IntPtr.Zero, 0, 0xF01FF, ref attributes);
                    Native.Check(desktop != IntPtr.Zero);
                }
                finally { Native.Check(SetProcessWindowStation(original)); }
                Name = stationName + "\\Default";
            }
            catch { Dispose(); throw; }
            finally { Marshal.FreeHGlobal(memory); }
        }

        public void Dispose()
        {
            if (desktop != IntPtr.Zero) { CloseDesktop(desktop); desktop = IntPtr.Zero; }
            if (station != IntPtr.Zero) { CloseWindowStation(station); station = IntPtr.Zero; }
        }
    }
}
