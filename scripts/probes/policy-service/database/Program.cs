using Pcmrp.BridgeHost;

namespace Pcmrp.PilotDatabase
{
    internal static class Program
    {
        private static int Main(string[] args)
        { return BridgeService.RunProfile(args, ServiceDefinition.Database, root => new DatabaseRuntime(root)); }
    }
}
