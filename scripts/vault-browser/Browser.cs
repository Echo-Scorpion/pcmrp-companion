using System.Globalization;
using System.Text.Json;
using System.Text.Json.Serialization;

namespace Companion.Vault;

// Never serialize an Autodesk object. File iteration, master and folder are three
// different identifiers. Keep the 64-bit keys as decimal strings in the webview.
internal sealed record Identity(string Server,string Vault,string User);
internal sealed record Branch(string Id,string Name);
internal sealed record Entry(string Id,string Master,string Name,string Folder,string FolderId,
    int Version,string? Revision,string? State,string? Author,string? CheckedIn,long Size,bool CheckedOut,string? Description);
internal sealed record Listing(Branch[] Path,Branch[] Children,long[] Files);
internal sealed record Page(Entry[] Files,string? Bookmark);
internal sealed record ItemPage(Subject[] Items,string? Bookmark);
internal sealed record Reply(string Status,string? Session=null, Identity? Identity=null,
    Branch[]? Path=null, Branch[]? Folders=null, Entry[]? Files=null, string? More=null, Detail? Detail=null,
    Subject[]? Items=null,int? DetailVersion=null,bool? HistoryLimited=null,bool? BomViews=null);
internal sealed record Request(string Action,string? Session=null,string? Id=null,string? Text=null,string? Cursor=null,
    string? Section=null,string? Iteration=null,string? View=null);
internal readonly record struct Inspection(string Kind,long Id,string Section,int Offset=0,string? View=null);

internal interface IReadLibrary
{
    bool Online { get; }
    Identity Identity { get; }
    Branch Root();
    Listing Folder(long id);
    Entry[] Files(long[] ids);
    Page Search(string[] terms,string? bookmark);
    ItemPage SearchItems(string[] terms,string? bookmark);
    Entry[] Versions(long master);
    Detail? Inspect(Inspection selection);
}

// One browser per open Vault sign-in. The bookmark never crosses the process
// boundary. A later search invalidates any outstanding "show more" request.
internal sealed partial class Browser(IReadLibrary library)
{
    internal const int MaxRequest=2048;
    internal const int MaxReply=2*1024*1024;
    internal static readonly JsonSerializerOptions Json = new()
    {
        PropertyNamingPolicy=JsonNamingPolicy.CamelCase,
        UnmappedMemberHandling=JsonUnmappedMemberHandling.Disallow,
        DefaultIgnoreCondition=JsonIgnoreCondition.WhenWritingNull,
        MaxDepth=8
    };

    string? session;
    string? cursor;
    Func<Reply>? more;
    static string Token()=>Guid.NewGuid().ToString("N");

    public static Request? Parse(byte[] bytes)
    {
        if (bytes.Length is 0 or > MaxRequest) return null;
        try
        {
            using var json=JsonDocument.Parse(bytes,new JsonDocumentOptions {MaxDepth=2});
            if (json.RootElement.ValueKind!=JsonValueKind.Object) return null;
            var keys=new HashSet<string>(StringComparer.Ordinal);
            foreach(var field in json.RootElement.EnumerateObject())
                if (!keys.Add(field.Name) || field.Value.ValueKind!=JsonValueKind.String) return null;
            return JsonSerializer.Deserialize<Request>(bytes,Json);
        }
        catch(JsonException) {return null;}
    }

    Reply End(string status)
    {
        session=cursor=null;
        continuation=null;
        more=null;
        return new(status);
    }

    public Reply Read(byte[] bytes)
    {
        try
        {
            var req=Parse(bytes);
            if(req is null) return new("invalid");
            if(!library.Online) return End("closed");
            if(req==new Request("connect"))
            {
                End("closed");
                session=Token();
                return ReadFolder(long.Parse(library.Root().Id,CultureInfo.InvariantCulture)) with {
                    Identity=library.Identity, DetailVersion=2, BomViews=true
                };
            }
            if(session==null || req.Session!=session) return new("changed");
            if(req.Iteration!=null && req.Action!="versions") return new("invalid");
            if(req.View!=null && (req.Action!="item_detail" || req.Section is not ("uses" or "parents")
                || req.View is not ("current" or "saved"))) return new("invalid");
            if(req.Action is "file_detail" or "item_detail") return Details(req);
            if(req.Section!=null) return new("invalid");
            switch(req.Action)
            {
                case "disconnect" when req==new Request("disconnect",session): return End("closed");
                case "check" when req==new Request("check",session): return new("ready",session);
                case "more" when req.Id==null && req.Text==null:
                    if(more==null || req.Cursor!=cursor) return new("changed");
                    return more();
                case "folder" or "versions" when req.Cursor==null && req.Text==null:
                    if (!long.TryParse(req.Id,NumberStyles.None,CultureInfo.InvariantCulture,out var id) ||
                        id<=0 || req.Id!=id.ToString(CultureInfo.InvariantCulture)) return new("invalid");
                    if(req.Action=="folder") return ReadFolder(id);
                    return History(id,req.Iteration);
                case "search" or "item_search" when req.Id==null && req.Cursor==null && req.Text is {Length: >0 and <=120}:
                    if(req.Text.Any(char.IsControl)) return new("invalid");
                    var terms=req.Text.Split('&').Select(s=>s.Trim(' ','*'))
                        .Where(s=>s.Length>0).Distinct(StringComparer.OrdinalIgnoreCase).ToArray();
                    if(terms.Length is >0 and <=8)
                        return req.Action=="item_search"?SearchItems(terms,null):Search(terms,null);
                    break;
            }
            return new("invalid");
        }
        catch(Exception)
        {
            // A transport fault or denial invalidates old rows. Never send a
            // service stack trace, unfiltered exception text or credentials.
            return End("unavailable");
        }
    }
    Reply History(long master,string? iteration)
    {
        long selected=0;
        if(iteration!=null && (!long.TryParse(iteration,NumberStyles.None,CultureInfo.InvariantCulture,out selected) ||
           selected<=0 || iteration!=selected.ToString(CultureInfo.InvariantCulture))) return new("invalid");
        var key=master.ToString(CultureInfo.InvariantCulture);
        var recent=library.Versions(master).Where(f=>f.Master==key)
            .OrderByDescending(f=>f.Version).Take(251).ToList();
        bool limited=recent.Count>250;
        if(limited) recent.RemoveAt(250);
        if(selected!=0)
        {
            // A drawing can refer to an older iteration outside the visible history.
            // Verify it independently, even if a newer revision is readable.
            var current=library.Files([selected]).SingleOrDefault(f=>f.Id==iteration && f.Master==key);
            if(current==null) return End("restricted");
            recent.RemoveAll(f=>f.Id==iteration);
            if(recent.Count==250) { recent.RemoveAt(249); limited=true; }
            recent.Add(current);
        }
        if(!library.Online) return End("closed");
        return new("ready",session,Files:recent.OrderByDescending(f=>f.Version).ToArray(),
            HistoryLimited:limited?true:null);
    }

    string? Continue(Func<Reply>? next)
    {
        more=next;
        cursor=next==null ? null : Token();
        return cursor;
    }
    Reply ReadFolder(long id)
    {
        var folder=library.Folder(id);
        if(folder.Children.Length>5000) return End("large");
        return LoadFiles(folder.Files,0) with {Path=folder.Path,Folders=folder.Children};
    }
    Reply LoadFiles(long[] ids,int offset)
    {
        var selected=ids.Skip(offset).Take(100).ToArray();
        var files=selected.Length>0?library.Files(selected):[];
        var end=offset+selected.Length;
        return new("ready",session,Files:files,More:Continue(end<ids.Length?()=>LoadFiles(ids,end):null));
    }
    Reply Search(string[] terms,string? bookmark)
    {
        var page=library.Search(terms,bookmark);
        var next=page.Bookmark;
        return new("ready",session,Files:page.Files,More:Continue(
            !string.IsNullOrEmpty(next) && next!=bookmark?()=>Search(terms,next):null));
    }
    Reply SearchItems(string[] terms,string? bookmark)
    {
        try
        {
            var page=library.SearchItems(terms,bookmark);
            var next=page.Bookmark;
            if(!library.Online) return End("closed");
            return new("ready",session,Items:page.Items,More:Continue(
                !string.IsNullOrEmpty(next) && next!=bookmark?()=>SearchItems(terms,next):null));
        }
        catch(Exception)
        {
            Continue(null);
            continuation=null;
            return library.Online?new("items_unavailable",session):End("closed");
        }
    }
}
