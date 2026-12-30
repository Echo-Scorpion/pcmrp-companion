using System.Text.Json;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using Companion.Vault;

int checks = 0;
void Check(bool ok)
{
    if (!ok) throw new Exception("Read-only browser check failed at " + (checks + 1));
    checks++;
}
var source = new Library();
// The standalone connector is bound to one explicit, verified desktop.
var principal=(111,1234L,"image");
var direct=new DirectSession(principal);
var hello=JsonSerializer.SerializeToUtf8Bytes(new {action="connect"});
int signIns=0;
IReadLibrary? Open(){signIns++;return new Library();}
Check(direct.Read(hello,(112,1234L,"image"),Open).Status=="unverified" && signIns==0);
Check(direct.Read(hello,(111,1235L,"image"),Open).Status=="unverified" && signIns==0);
Check(direct.Read("{}"u8.ToArray(),principal,Open).Status=="invalid" && signIns==0);
var directReady=direct.Read(hello,principal,Open);
Check(directReady.Status=="ready" && signIns==1);
Check(direct.Read(hello,principal,Open).Status=="invalid" && signIns==1);
var release=JsonSerializer.SerializeToUtf8Bytes(new {action="disconnect", session=directReady.Session});
Check(direct.Read(release,principal,Open).Status=="closed" && direct.Ended);
Check(direct.Read(hello,principal,Open).Status=="closed" && signIns==1);
var cancelled=new DirectSession(principal);
Check(cancelled.Read(hello,principal,()=>null).Status=="declined" && cancelled.Ended);
using var offline=new DirectSession(principal);
Check(offline.Read(hello,principal,()=>throw new Exception("PRIVATE")).Status=="not_ready" && offline.Ended);
var browser = new Browser(source);
Reply Ask(object request) => browser.Read(JsonSerializer.SerializeToUtf8Bytes(request));
var first = Ask(new { action = "connect" });
var session = first.Session;
Check(session is { Length: 32 });
Check(first.Status == "ready" && first.Identity?.Vault == "Practice" && first.Identity.User == "Alice");
Check(JsonSerializer.Serialize(first,Browser.Json).Contains("\"detailVersion\":2"));
Check(first.BomViews==true);
Check(first.Path?.Single().Name == "$");
Check(first.Folders?.Single().Name == "Build");
Check(first.Files?.Length == 100 && first.More != null);
var more = Ask(new {action="more",session,cursor=first.More});
Check(more.Files?.Length == 3 && more.More == null);
Check(Ask(new {action="more",session,cursor=first.More}).Status == "changed");
Check(Ask(new {action="folder",session,id="20"}).Path?.Length==2);
var search = Ask(new {action="search",session,text="*valve* & *cab*"});
Check(source.Terms.SequenceEqual(["valve","cab"]));
Check(search.Files?.Length==2 && search.Files[0].Folder! != search.Files[1].Folder!);
Check(search.Files![0].Id == "9007199254740993" && search.Files[0].Version==7 && search.Files[0].Revision=="B");
var history=Ask(new {action="versions",session,id=search.Files[0].Master});
Check(history.Files?.Length==2 && history.Files[0].Version==7 && history.Files[1].Version==2);
Check(history.Files!.All(x=>x.Master=="31"));
source.LongHistory=true;
var pinned=Ask(new {action="versions",session,id="31",iteration="9007199254740993"});
Check(pinned.Status=="ready" && pinned.Files?.Length==250 &&
      pinned.Files[0].Version==308 && pinned.Files[^1].Id=="9007199254740993" &&
      JsonSerializer.Serialize(pinned,Browser.Json).Contains("\"historyLimited\":true"));
Check(Ask(new {action="versions",session,id="31",iteration="020"}).Status=="invalid");
Check(Ask(new {action="folder",session,id="20",iteration="12"}).Status=="invalid");
Check(Ask(new {action="item_detail",session,id="1",section="uses",iteration="12"}).Status=="invalid");
var denied=Ask(new {action="versions",session,id="31",iteration="99999"});
Check(denied.Status=="restricted" && denied.Files==null && Ask(new {action="check",session}).Status=="changed");
session=Ask(new {action="connect"}).Session;
Check(Ask(new {action="versions",session,id="32",iteration="9007199254740993"}).Status=="restricted");
session=Ask(new {action="connect"}).Session;
source.LongHistory=false;
Check(Ask(new {action="check",session}).Status=="ready");
Check(Ask(new {action="check",session}).Identity == null);
Check(Ask(new {action="folder",session,id="020"}).Status=="invalid");
Check(Ask(new {action="versions",session,id="-1"}).Status=="invalid");
Check(Ask(new {action="search",session,text=" *  & * "}).Status=="invalid");
Check(Ask(new {action="checkout",session}).Status=="invalid");
Check(Ask(new {action="folder",session,id="20",user="Bob"}).Status=="invalid");
Check(Ask(new {action="folder",session="stale",id="20"}).Status=="changed");
Check(Ask(new {action="folder",session,id="20",section="properties"}).Status=="invalid");
Check(Ask(new {action="file_detail",session,id="01",section="properties"}).Status=="invalid");
Check(Ask(new {action="item_detail",session,id="1",section="items"}).Status=="invalid");
Check(Ask(new {action="file_detail",session,id="1",section="versions"}).Status=="invalid");
Check(Ask(new {action="file_detail",session,id="1",section="uses",view="current"}).Status=="invalid");
Check(Ask(new {action="item_detail",session,id="1",section="files",view="saved"}).Status=="invalid");
Check(Ask(new {action="item_detail",session,id="1",section="uses",view="other"}).Status=="invalid");
Check(Ask(new {action="folder",session,id="1",view="current"}).Status=="invalid");
Check(Ask(new {action="item_detail",session,id="1",section="properties",text="query"}).Status=="invalid");
var matches=Ask(new {action="item_search",session,text=" *panel* & OPS "});
Check(matches.Items?.Single().Name=="Panel" && matches.More!=null && matches.Files==null);
Check(source.Terms.SequenceEqual(["panel","OPS"]));
var last=Ask(new {action="more",session,cursor=matches.More});
Check(last.Items?.Single().Id=="77" && last.More==null);
Check(Ask(new {action="item_search",session,text="&"}).Status=="invalid");
Check(Ask(new {action="item_search",session,text="offline"}).Status=="items_unavailable");
Check(Ask(new {action="check",session}).Status=="ready");
var iteration="9007199254740993";
var query=new {action="file_detail",session,id=iteration,section="properties"};
var properties=Ask(query);
Check(properties.Status=="ready" && properties.Detail?.Subject.Id==iteration &&
      properties.Detail.Properties.Length==100 && properties.Detail.Links.Length==0);
var token=properties.Detail!.More;
Check(token is { Length:32 } && properties.More==null);
var nextPage=new {action="file_detail",session,id=iteration,section="properties",cursor=token};
var page2=Ask(nextPage);
Check(page2.Detail?.Properties.Single().Id=="101" && page2.Detail.More==null && source.DetailReads==2);
Check(Ask(nextPage).Status=="changed");
session=Ask(new {action="connect"}).Session;
var linked=Ask(new {action="item_detail",session,id="1",section="uses"});
Check(linked.Detail?.Links.Length==2 && linked.Detail.Links[1].Quantity=="0" &&
      linked.Detail.Links[1].Included==false && linked.Detail.Links[0].Position=="001");
Check(Ask(new {action="item_detail",session,id="1",section="files"}).Detail?.Coverage=="unavailable");
var ids=Ask(new {action="file_detail",session,id=iteration,section="properties"});
source.Changed=true;
var stale=Ask(new {action="file_detail",session,id=iteration,section="properties",cursor=ids.Detail!.More});
Check(stale.Status=="changed" && stale.Detail==null);
session=Ask(new {action="connect"}).Session;
var hidden=Ask(new {action="file_detail",session,id="2",section="items"});
Check(hidden.Status=="restricted" && hidden.Detail==null && Ask(new {action="check",session}).Status=="changed");
session=Ask(new {action="connect"}).Session;
Check(Ask(new {action="folder",session,id="999"}).Status=="unavailable");
Check(Ask(new {action="check",session}).Status=="changed");
session=Ask(new {action="connect"}).Session;
Check(Ask(new {action="disconnect",session}).Status=="closed");
Check(Ask(new {action="check",session}).Status=="changed");
Check(Ask(new {action="connect"}).Session!=session);
source.Online=false;
Check(Ask(new {action="connect"}).Status=="closed");

// The host can call startup before it has a connection. The same listener
// must serve a later authenticated connect without another loading event.
var connect=JsonSerializer.SerializeToUtf8Bytes(new {action="connect"});
var desktop=(11,10L,"preview");
var otherDesktop=(12,20L,"another");
var prompts=0;
bool Consent(){prompts++;return true;}
Library? login=null;
using(var broker=new SessionReader(()=>login))
{
    Check(broker.Read(connect,desktop,Consent,default).Status=="sign_in" && prompts==0);
    login=new Library();
    var connected=broker.Read(connect,desktop,Consent,default);
    Check(connected.Status=="ready" && prompts==1);
    var check=JsonSerializer.SerializeToUtf8Bytes(new {action="check",session=connected.Session});
    Check(broker.Read(check,otherDesktop,Consent,default).Status=="closed");
    Check(broker.Read(check,desktop,Consent,default).Status=="ready" && prompts==1);
    login.Online=false;
    Check(broker.Read(check,desktop,Consent,default).Status=="closed");
    Check(login.Disposed);
    login=new Library();
    var again=broker.Read(connect,desktop,Consent,default);
    Check(again.Status=="ready" && again.Session!=connected.Session && prompts==2);
    Check(broker.Read(check,desktop,Consent,default).Status=="changed");
    login=new Library();
    Check(broker.Read(connect,desktop,()=>false,default).Status=="declined");
    Check(login.Disposed);
    login=new Library();
    Check(broker.Read(connect,desktop,()=>throw new InvalidOperationException("private"),default).Status=="confirmation");
    Check(login.Disposed);
    login=new Library();
    using var logout=new CancellationTokenSource();
    var reply=broker.Read(connect,desktop,()=>{logout.Cancel();return true;},logout.Token);
    Check(reply.Status=="closed" && reply.Files==null && reply.Identity==null && login.Disposed);
}
int attempts=0;
using(var broker=new SessionReader(()=>++attempts==1 ? throw new IOException("private") : new Library())){
    var failure=broker.Read(connect,desktop,Consent,default);
    Check(failure.Status=="not_ready" && !JsonSerializer.Serialize(failure).Contains("private"));
    Check(broker.Read(connect,desktop,Consent,default).Status=="ready");
}
// Starting the signature helper is independent of the pipe's frame deadline.
Check(!LocalChannel.SignedPair(Environment.ProcessPath!));
using (var here=Process.GetCurrentProcess())
using (var deadline=new CancellationTokenSource(TimeSpan.FromSeconds(5)))
{
    var path="UTEM.Vault.Check."+Guid.NewGuid().ToString("N");
    using var server=LocalChannel.Listen(path);
    using var identity=System.Security.Principal.WindowsIdentity.GetCurrent();
    Check(server.GetAccessControl().GetAccessRules(true,true,typeof(System.Security.Principal.SecurityIdentifier))
        .Cast<PipeAccessRule>().Single().IdentityReference.Equals(identity.User));
    try {using var other=LocalChannel.Listen(path); Check(false);}
    catch(System.ComponentModel.Win32Exception) {Check(true);}
    using var client=new NamedPipeClientStream(".",path,PipeDirection.InOut,PipeOptions.Asynchronous);
    var opening=server.WaitForConnectionAsync(deadline.Token);
    await client.ConnectAsync(deadline.Token);
    await opening;
    Check(LocalChannel.LocalClient(server.SafePipeHandle,here.SessionId)==here.Id);
    Check(LocalChannel.LocalClient(server.SafePipeHandle,here.SessionId+1)==null);
    Check(!LocalChannel.DesktopPath(Environment.ProcessPath));
    var local=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
    Check(LocalChannel.DesktopPath(Path.Combine(local,@"PCMRP Companion\PCMRP-Companion.exe")));
    Check(LocalChannel.DesktopPath(Path.Combine(local,@"PCMRPCompanion\Rehearsals\Companion-Preview\PCMRP-Companion.exe")));
    Check(!LocalChannel.DesktopPath(Path.Combine(local,@"Other\PCMRP-Companion.exe")));
    var input=LocalChannel.ReadFrame(server,deadline.Token);
    await client.WriteAsync(new byte[]{2,0,0,0,123,125},deadline.Token);
    Check((await input).SequenceEqual("{}"u8.ToArray()));
    await LocalChannel.WriteFrame(server,new Reply("closed"),deadline.Token);
    var output=await LocalChannel.ReadFrame(client,deadline.Token);
    Check(JsonDocument.Parse(output).RootElement.GetProperty("status").GetString()=="closed");
    await client.WriteAsync(new byte[]{255,255,255,127},deadline.Token);
    try { await LocalChannel.ReadFrame(server,deadline.Token); Check(false); }
    catch(InvalidDataException) { Check(true); }
}
Console.WriteLine($"{checks} checks passed using an offline library. No Autodesk connection required.");

sealed class Library : IReadLibrary, IDisposable
{
    public bool Disposed {get;private set;}
    public void Dispose()=>Disposed=true;
    public bool Online {get;set;} = true;
    public string[] Terms {get;private set;} = [];
    public Identity Identity => new("Local","Practice","Alice");
    public Branch Root() => new("1","$");
    public Listing Folder(long id) => id switch {
        1 => new([Root()],[new("20","Build")], Enumerable.Range(1,103).Select(v=>(long)v).ToArray()),
        20 => new([Root(),new("20","Build")],[],[]),
        _ => throw new InvalidOperationException("no data for this user")
    };
    static Entry Make(long id,int version=7,string path="$/Build") =>
        new(id.ToString(), "31","VALVE-CAB.ipt",path,"20",version,"B","In work","Alice","2026-10-01T17:28:00Z",1024,false,"");
    public Entry[] Files(long[] ids) => ids.Where(id=>id!=99999).Select(id=>Make(id)).ToArray();
    public Page Search(string[] terms, string? bookmark)
    {
        Terms=terms;
        return new([Make(9007199254740993), Make(7,1,"$/Stores")],null);
    }
    public bool LongHistory;
    public Entry[] Versions(long master) => LongHistory
        ? Enumerable.Range(8,301).Select(n=>Make(n,n)).ToArray() : [Make(10,2),Make(12,7)];
    public ItemPage SearchItems(string[] terms,string? bookmark)
    {
        Terms=terms;
        if(terms[0]=="offline") throw new InvalidOperationException("PRIVATE");
        return bookmark==null?new([new("item","76","30","Panel",1)],"next"):
            new([new("item","77","33","Component",1)],null);
    }
    public bool Changed;
    public int DetailReads;
    public Detail? Inspect(Inspection selection)
    {
        var (kind,id,section,_,_)=selection;
        DetailReads++;
        if(id==2) return null;
        var selected=new Subject(kind,id.ToString(),"31","Sample",7);
        if(section=="properties")
            return new(selected,section,"complete",Enumerable.Range(1,101).Select(i=>
                new Field(i.ToString(),"Number","number",false,"value",Changed?"1":"0")).ToArray(),[]);
        if(section=="uses")
        {
            var child=new Subject(kind,"77","33","Component",1);
            return new(selected,section,"complete",[],[new(child,"BOM component","001","2"),
                new(child,"BOM component","002","0",Included:false)]);
        }
        return new(selected,section,"unavailable",[],[]);
    }
}
