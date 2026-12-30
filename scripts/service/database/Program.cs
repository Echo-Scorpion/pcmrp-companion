using Pcmrp.BridgeHost;

namespace Pcmrp.CompanionHost
{
    internal static class Program
    {
        private static int Main(string[] args)
        { return BridgeService.RunProfile(args, ServiceDefinition.CompanionDatabase, root => new Pcmrp.PilotDatabase.DatabaseRuntime(root, definition: ServiceDefinition.CompanionDatabase)); }
    }
}
