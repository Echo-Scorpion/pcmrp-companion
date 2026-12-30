using Autodesk.Connectivity.Explorer.Extensibility;
using Autodesk.Connectivity.Extensibility.Framework;

[assembly: ApiVersion("20.0")]
[assembly: ExtensionId("04523DA7-2E6A-4713-A881-6137A9A638FA")]

namespace Companion.Vault;

// No commands, file event handlers, BOM links or account management are added
// to Vault. Its sign-in lifetime is the outer boundary of every read session.
public sealed class VaultExtension : IExplorerExtension
{
    private CancellationTokenSource? lifetime;

    public void OnStartup(IApplication app)=>Start(app);
    public void OnLogOn(IApplication app)=>Start(app);
    public void OnLogOff(IApplication app)=>Stop();
    public void OnShutdown(IApplication app)=>Stop();

    private void Start(IApplication app)
    {
        if (app == null) return;
        Stop();
        var session = new CancellationTokenSource();
        var cancel = session.Token;
        lifetime = session;
        _ = Task.Run(() => Listen(app, session, cancel));
    }

    private static IReadLibrary? Open(IApplication app)
    {
        var login = app.Connection;
        if (login == null || !login.IsConnected || login.UserID <= 0 ||
            string.IsNullOrWhiteSpace(login.UserName)) return null;
        return new AutodeskLibrary(login, login.WebServiceManager.GetSyncedClone());
    }

    private async Task Listen(IApplication app, CancellationTokenSource owner, CancellationToken cancel)
    {
        try
        {
            while (!cancel.IsCancellationRequested)
            {
                try { await LocalChannel.Run(() => Open(app),cancel).ConfigureAwait(false); }
                catch (Exception) when (!cancel.IsCancellationRequested)
                {
                    // The previous login's reader may still be releasing its exclusive handle.
                    // Retain the same local-only ACL and never take a second instance.
                    await Task.Delay(TimeSpan.FromSeconds(1),cancel).ConfigureAwait(false);
                }
            }
        }
        catch (Exception) when (cancel.IsCancellationRequested) { }
        finally
        {
            Interlocked.CompareExchange(ref lifetime, null, owner);
            owner.Dispose();
        }
    }

    private void Stop()
    {
        try { Interlocked.Exchange(ref lifetime, null)?.Cancel(); }
        catch (ObjectDisposedException) { }
    }
    public IEnumerable<CommandSite> CommandSites()=>[];
    public IEnumerable<DetailPaneTab> DetailTabs()=>[];
    public IEnumerable<DockPanel> DockPanels()=>[];
    public IEnumerable<CustomEntityHandler> CustomEntityHandlers()=>[];
    public IEnumerable<string> HiddenCommands()=>[];
}
