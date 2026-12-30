using System.Globalization;
using System.IO;
using Autodesk.Connectivity.WebServices;
using Autodesk.Connectivity.WebServicesTools;
using Connection = Autodesk.DataManagement.Client.Framework.Vault.Currency.Connections.Connection;

namespace Companion.Vault;

// This adapter borrows an authenticated client connection for the duration of
// one sign-in. No session ticket, local file path or file body is requested.
internal sealed class AutodeskLibrary(Connection login,WebServiceManager client):IReadLibrary, IDisposable
{
    readonly long userId=login.UserID;
    public Identity Identity {get;}=new(login.Server,login.Vault,login.UserName);
    public bool Online=>login.IsConnected && userId>0 && login.UserID==userId &&
        !string.IsNullOrWhiteSpace(login.UserName) && login.UserName==Identity.User &&
        login.Server==Identity.Server && login.Vault==Identity.Vault;
    public void Dispose()=>client.Dispose();

    static string Key(long value)=>value.ToString(CultureInfo.InvariantCulture);
    static Branch BranchOf(Folder f)=>new(Key(f.Id),f.Name);
    static bool Visible(Folder? f)=>VaultData.Visible(f);
    public Branch Root()
    {
        var root=client.DocumentService.GetFolderRoot();
        if(!Visible(root)) throw new InvalidDataException();
        return BranchOf(root);
    }
    VaultData Reader()=>
        new VaultData(()=>client.DocumentService,()=>client.ItemService,()=>client.PropertyService,
            ()=>client.LifeCycleService);
    public Detail? Inspect(Inspection selection)=>Reader().Inspect(selection);
    public ItemPage SearchItems(string[] terms,string? bookmark)=>Reader().SearchItems(terms,bookmark);
    public Listing Folder(long id)
    {
        var api=client.DocumentService;
        var path=new List<Branch>();
        var seen=new HashSet<long>();
        var root=Root();
        long parent=0;
        while(true)
        {
            var next=path.Count==0?id:parent;
            if(!seen.Add(next) || path.Count>=128) throw new InvalidDataException();
            var folder=api.GetFolderById(next);
            if(!Visible(folder) || folder.Id!=next) throw new InvalidDataException();
            path.Add(BranchOf(folder));
            if(Key(folder.Id)==root.Id) break;
            parent=folder.ParId;
        }
        path.Reverse();
        var children=(api.GetFoldersByParentId(id,false)??[]).Where(Visible)
            .Where(f=>f.ParId==id).Select(BranchOf).OrderBy(f=>f.Name,StringComparer.OrdinalIgnoreCase).ToArray();
        return new(path.ToArray(),children,api.GetLatestFileIdsByFoldersIds([id],false)??[]);
    }

    public Entry[] Files(long[] ids)=>Reader().Describe((client.DocumentService.GetFilesByIds(ids)??[])
        .Where(f=>f!=null && ids.Contains(f.Id)));
    public Page Search(string[] terms,string? bookmark)
    {
        var conditions=VaultData.Conditions(terms);
        var mark=bookmark??"";
        var files=client.DocumentService.FindFilesBySearchConditions(conditions,null,null,true,true,
            ref mark,out var status)??[];
        return new(Reader().Describe(files),files.Length==0 || (bookmark==null && status.TotalHits<=files.Length)?null:mark);
    }
    public Entry[] Versions(long master)=>Reader().Versions(master);
}
