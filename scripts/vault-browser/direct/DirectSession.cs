namespace Companion.Vault;

// A dedicated reader belongs to the signed desktop that started it. A second
// Connect may never re-use an account or launch another dialog in that process.
internal sealed class DirectSession((int Pid,long Started,string Image) owner):IDisposable
{
    IReadLibrary? library;
    Browser? browser;
    public bool Ended { get; private set; }

    public void Dispose()
    {
        if(Ended) return;
        Ended=true;
        browser=null;
        var connection=library;
        library=null;
        try { (connection as IDisposable)?.Dispose(); } catch(Exception) { }
    }

    Reply End(string status)
    {
        Dispose();
        return new(status);
    }

    internal Reply Read(byte[] request,(int Pid,long Started,string Image) caller,Func<IReadLibrary?> login)
    {
        if(Ended) return new("closed");
        if(caller!=owner) return new("unverified");
        bool connect=Browser.Parse(request)==new Request("connect");
        if(connect!=(browser==null)) return new("invalid");
        try
        {
            if(connect)
            {
                library=login();
                if(library==null) return End("declined");
                browser=new Browser(library);
            }
            if(library==null || !library.Online || browser==null) return End("closed");
            var reply=browser.Read(request);
            if(!library.Online) return End("closed");
            if(reply.Status is "changed" or "closed" or "restricted" or "unavailable" or "large")
                return End(reply.Status);
            return reply;
        }
        catch(Exception) {return End("not_ready");}
    }
}
