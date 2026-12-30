using Pcmrp.BridgeHost;

namespace Pcmrp.PilotHost
{
    internal static class Program
    {
        private static int Main(string[] args) { return BridgeService.RunProfile(args, ServiceDefinition.Pilot); }
    }
}
