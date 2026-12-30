using System.Globalization;
using Autodesk.Connectivity.WebServices;
using VaultFile=Autodesk.Connectivity.WebServices.File;

namespace Companion.Vault;

// Service factories keep file inspection usable when the Item service is unavailable.
// Only the current Autodesk identity can resolve a version or a link. A master ID,
// an expected path or a name in an association is never used to stand in for it.
internal sealed partial class VaultData(Func<IDocumentService> documents,Func<IItemService> items,
    Func<IPropertyService> properties,Func<ILifeCycleService> lifecycle)
{
    static string Key(long id)=>id.ToString(CultureInfo.InvariantCulture);
    static string? Stamp(DateTime time)=>time.Year<1900?null:time.ToString("O",CultureInfo.InvariantCulture);
    internal static bool Visible(Folder? f)=>f is {Id:>0,Cloaked:false,DeleteDate:null};
    internal static bool Visible(VaultFile? f)=>f is {Id:>0,MasterId:>0,FolderId:>0,VerNum:>0,
        Hidden:false,Cloaked:false,DeleteDate:null} && !string.IsNullOrWhiteSpace(f.Name);
    static bool Visible(Item? x)=>x is {Id:>0,MasterId:>0,VerNum:>0 and <=9007199254740991,IsCloaked:false}
        && !string.IsNullOrWhiteSpace(x.ItemNum);

    static Subject SubjectOf(VaultFile f)=>new("file",Key(f.Id),Key(f.MasterId),f.Name,f.VerNum,
        f.FileRev?.Label,f.FileLfCyc?.LfCycStateName,Description:f.Comm,Category:f.Cat?.CatName,
        Author:f.CreateUserName,Modified:Stamp(f.CkInDate));
    static Subject SubjectOf(Item i,string? state)=>new("item",Key(i.Id),Key(i.MasterId),i.ItemNum,
        i.VerNum,i.RevNum,state,i.Title,i.Detail,i.Cat?.CatName,i.Units,i.LastModUserName,Stamp(i.LastModDate));

    internal Entry[] Describe(IEnumerable<VaultFile> source)
    {
        var files=source.Where(Visible).ToArray();
        var paths=new Dictionary<long,string>();
        foreach(var ids in files.Select(f=>f.FolderId).Where(id=>id>0).Distinct().Chunk(100))
            foreach(var folder in documents().GetFoldersByIds(ids)??[])
                if(Visible(folder) && ids.Contains(folder.Id) && !string.IsNullOrWhiteSpace(folder.FullName)) paths[folder.Id]=folder.FullName;
        return files.Where(f=>paths.ContainsKey(f.FolderId)).Select(f=>new Entry(Key(f.Id),Key(f.MasterId),
            f.Name,paths[f.FolderId],Key(f.FolderId),f.VerNum,f.FileRev?.Label,f.FileLfCyc?.LfCycStateName,
            f.CreateUserName,Stamp(f.CkInDate),f.FileSize,f.CheckedOut,
            f.Comm?.Length>600?f.Comm[..600]:f.Comm)).ToArray();
    }

    // A hidden file or inaccessible folder must not take up a history slot.
    // One extra visible iteration determines whether the display is bounded.
    internal Entry[] Versions(long master)=>(documents().GetFilesByMasterId(master)??[])
        .Where(f=>Visible(f) && f.MasterId==master).OrderByDescending(f=>f.VerNum)
        .Chunk(251).SelectMany(batch=>Describe(batch)).Take(251).ToArray();

    Dictionary<long,Subject> Files(IEnumerable<long> requested)
    {
        var result=new Dictionary<long,Subject>();
        var api=documents();
        foreach(var batch in requested.Where(id=>id>0).Distinct().Chunk(100))
        {
            var rows=(api.GetFilesByIds(batch)??[]).Where(f=>Visible(f) && batch.Contains(f.Id)).ToArray();
            if(rows.Length==0) continue;
            var permitted=(api.GetFoldersByIds(rows.Select(f=>f.FolderId).Distinct().ToArray())??[])
                .Where(Visible).Select(f=>f.Id).ToHashSet();
            foreach(var f in rows)
                if(permitted.Contains(f.FolderId)) result.Add(f.Id,SubjectOf(f));
        }
        return result;
    }

    Dictionary<long,Subject> Items(IEnumerable<long> requested)
    {
        var result=new Dictionary<long,Subject>();
        var api=items();
        foreach(var batch in requested.Where(id=>id>0).Distinct().Chunk(100))
        {
            var rows=(api.GetItemsByIds(batch)??[]).Where(i=>Visible(i) && batch.Contains(i.Id)).ToArray();
            var stateIds=rows.Select(i=>i.LfCycStateId).Where(s=>s>0).Distinct().ToArray();
            Dictionary<long,string> states=[];
            if(stateIds.Length!=0)
            {
                // Some viewers may read Items without access to lifecycle definitions.
                try
                {
                    foreach(var state in lifecycle().GetLifeCycleStatesByIds(stateIds)??[])
                        if(state!=null && stateIds.Contains(state.Id))
                            states[state.Id]=string.IsNullOrWhiteSpace(state.DispName)?state.Name:state.DispName;
                }
                catch(Exception) { states.Clear(); }
            }
            foreach(var i in rows) result.Add(i.Id,SubjectOf(i,states.GetValueOrDefault(i.LfCycStateId)));
        }
        return result;
    }

    Subject? Select(string kind,long id)=>(kind=="file"?Files([id]):Items([id])).GetValueOrDefault(id);

    internal static SrchCond[] Conditions(string[] terms)
    {
        const int Contains=1;
        return terms.Select(term=>new SrchCond {
            SrchTxt=term,PropTyp=PropertySearchType.AllProperties,PropDefId=0,
            SrchOper=Contains,SrchRule=SearchRuleType.Must
        }).ToArray();
    }

    internal ItemPage SearchItems(string[] terms,string? bookmark)
    {
        var next=bookmark??"";
        var results=items().FindItemRevisionsBySearchConditions(Conditions(terms),null,true,ref next,out var status)??[];
        var ids=results.Where(Visible).Select(i=>i.Id).Distinct().ToArray();
        var permitted=Items(ids);
        var rows=ids.Where(permitted.ContainsKey).Select(id=>permitted[id]).ToArray();
        return new(rows,results.Length==0 || (bookmark==null && status.TotalHits<=results.Length)?null:next);
    }

    internal Detail? Inspect(Inspection selection)
    {
        var (kind,id,section,_,_)=selection;
        if(kind is not ("file" or "item") || id<=0) return null;
        var selected=Select(kind,id);
        if(selected==null) return null;
        Detail result;
        try
        {
            result=(kind,section) switch {
                (_,"properties")=>Attributes(selected,id),
                ("file","items")=>LinkedItems(selected,id),
                ("file","uses" or "parents")=>RelatedFiles(selected,id,section),
                ("item","files")=>LinkedFiles(selected,id),
                ("item","versions")=>History(selected),
                ("item","uses" or "parents")=>Structure(selected,selection),
                _=>throw new ArgumentOutOfRangeException(nameof(section))
            };
        }
        catch(Exception)
        {
            // Do not relay service exception text, infer permission from a generic
            // failure, or claim a successful, empty result for an unsupported service.
            result=new(selected,section,"unavailable",[],[]);
        }
        // A selection can become inaccessible while a slow relationship request runs.
        return Select(kind,id)==selected?result:null;
    }
}
