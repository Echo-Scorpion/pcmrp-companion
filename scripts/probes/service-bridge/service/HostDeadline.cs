using System;
using System.Globalization;
using System.IO;
using System.Runtime.InteropServices;

namespace Pcmrp.BridgeHost
{
    // Machine uptime is shared across processes and is unaffected by wall-clock
    // corrections. Fixtures substitute only this clock, retaining real Jobs.
    internal static class HostDeadline
    {
        internal const long TrialMilliseconds = 30 * 60 * 1000;
        internal const long AppDrainReserveMilliseconds = 90 * 1000;

        internal static long Now() { return checked((long)GetTickCount64()); }

        internal static long ReadApp(string runtime, string instance, string boot, long now, long startupMilliseconds)
        {
            string[] fields = HostFiles.Read(Path.Combine(runtime, "deadline.txt"), 256).Split('\n');
            Guid databaseBoot;
            long databaseDeadline;
            if (fields.Length != 5 || fields[0] != "pilot-app-deadline-1" || fields[1] != instance || fields[2] != boot
                || !Guid.TryParseExact(fields[3], "N", out databaseBoot) || databaseBoot == Guid.Empty
                || databaseBoot.ToString("N") != fields[3]
                || !Int64.TryParse(fields[4], NumberStyles.None, CultureInfo.InvariantCulture, out databaseDeadline)
                || databaseDeadline.ToString(CultureInfo.InvariantCulture) != fields[4]
                || now < 0 || databaseDeadline <= now || databaseDeadline - now > TrialMilliseconds)
                throw new IOException("Pilot deadline differs from its prepared boot.");
            long stopAt = databaseDeadline - AppDrainReserveMilliseconds;
            if (stopAt - now <= startupMilliseconds)
                throw new IOException("Insufficient pilot session time for startup and app drain.");
            return stopAt;
        }

        [DllImport("kernel32.dll")]
        private static extern ulong GetTickCount64();
    }
}
