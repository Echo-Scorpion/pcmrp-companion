using System;

namespace Pcmrp.BridgeHost
{
    internal interface IServiceRuntime : IDisposable
    {
        void Start();
        void Stop();
        bool ShouldStop { get; }
    }
}
