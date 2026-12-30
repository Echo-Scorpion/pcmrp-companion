namespace Companion.Vault;

// Vault may still be finishing sign-in when it sends its lifecycle notifications.
// Only bind the authenticated reader on an explicit request by the signed desktop.
internal sealed class SessionReader(Func<IReadLibrary?> open) : IDisposable
{
    IReadLibrary? library;
    Browser? browser;
    (int Pid, long Started, string Image)? approved;

    public void Dispose()
    {
        approved = null;
        browser = null;
        var owned = library;
        library = null;
        try { (owned as IDisposable)?.Dispose(); } catch (Exception) { }
    }

    Reply Close(string status)
    {
        Dispose();
        return new(status);
    }

    public Reply Read(byte[] bytes, (int Pid, long Started, string Image) caller,
                      Func<bool> consent, CancellationToken cancel)
    {
        try
        {
            if (cancel.IsCancellationRequested) return Close("closed");
            var connect = Browser.Parse(bytes) == new Request("connect");
            if (!connect && approved != caller) return new("closed");
            if (library != null && !library.Online) Dispose();
            if (connect && approved != caller)
            {
                Dispose();
                library = open();
                if (library == null || !library.Online) return Close("sign_in");
                if (cancel.IsCancellationRequested) return Close("closed");
                bool accepted;
                try { accepted = consent(); }
                catch (Exception) { return Close("confirmation"); }
                if (!accepted) return Close("declined");
                if (cancel.IsCancellationRequested || !library.Online) return Close("closed");
                approved = caller;
                browser = new Browser(library);
            }
            if (browser == null || library == null || cancel.IsCancellationRequested)
                return Close("closed");

            var reply = browser.Read(bytes);
            if (cancel.IsCancellationRequested || !library.Online) return Close("closed");
            if (reply.Status is "closed" or "changed" or "restricted" or "unavailable") return Close(reply.Status);
            return reply;
        }
        catch (Exception) { return Close("not_ready"); }
    }
}
