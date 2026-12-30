using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;
using Autodesk.Connectivity.WebServices;

namespace Companion.Vault;

internal sealed partial class VaultData
{
    const ItemFileLnkTypOpt AllFileLinks=ItemFileLnkTypOpt.Primary|ItemFileLnkTypOpt.Secondary|
        ItemFileLnkTypOpt.Tertiary|ItemFileLnkTypOpt.StandardComponent|ItemFileLnkTypOpt.PrimarySub|
        ItemFileLnkTypOpt.SecondarySub;

    static Detail Related(Subject selected,string section,List<Link> rows,bool partial)=>
        new(selected,section,partial?"partial":"complete",[],rows.ToArray());

    Detail RelatedFiles(Subject selected,long id,string section)
    {
        bool parents=section=="parents";
        var api=documents();
        var edges=(api.GetFileAssociationLitesByIds([id],FileAssocAlg.Actual,
            parents?FileAssociationTypeEnum.All:FileAssociationTypeEnum.None,false,
            parents?FileAssociationTypeEnum.None:FileAssociationTypeEnum.All,false,true,true,false)??[])
            .Where(e=>e!=null && (parents?e.CldFileId:e.ParFileId)==id).OrderBy(e=>e.Id).ToArray();
        long Target(FileAssocLite e)=>parents?e.ParFileId:e.CldFileId;
        var accessible=Files(edges.Select(Target));
        var links=new List<Link>();
        foreach(var edge in edges)
            if(accessible.TryGetValue(Target(edge),out var subject))
            {
                string type=edge.Typ switch {
                    AssociationType.Attachment=>parents?"Attached to":"Attachment",
                    AssociationType.Dependency=>parents?"Used by":"Dependency",
                    _=>"Related file"
                };
                links.Add(new(subject,type,Reference:edge.RefId));
            }
        return Related(selected,section,links,edges.Length!=links.Count);
    }

    static string LinkType(ItemFileLnkTyp kind)=>kind switch {
        ItemFileLnkTyp.Primary=>"Primary",
        ItemFileLnkTyp.Secondary=>"Secondary",
        ItemFileLnkTyp.Tertiary=>"Tertiary",
        ItemFileLnkTyp.StandardComponent=>"Standard component",
        ItemFileLnkTyp.PrimarySub=>"Primary subcomponent",
        ItemFileLnkTyp.SecondarySub=>"Secondary subcomponent",
        _=>"Linked file"
    };

    Detail LinkedFiles(Subject selected,long id)
    {
        var api=items();
        var edges=new List<(long Id,string Type)>();
        bool partial=false;
        int responses=0;
        try
        {
            foreach(var a in api.GetItemFileAssociationsByItemIds([id],AllFileLinks)??[])
                if(a!=null && a.ParItemId==id && !a.Cloaked) edges.Add((a.CldFileId,LinkType(a.Typ)));
                else partial=true;
            responses++;
        }
        catch(Exception) {partial=true;}
        try
        {
            foreach(var list in api.GetAttachmentsByItemIds([id])??[])
                if(list!=null && list.ItemId==id)
                    foreach(var file in list.AttmtArray??[])
                        if(file!=null) edges.Add((file.FileId,"Attachment"));
            responses++;
        }
        catch(Exception) {partial=true;}
        if(responses==0) throw new InvalidDataException();
        var files=Files(edges.Select(e=>e.Id));
        var links=new List<Link>();
        foreach(var edge in edges.OrderBy(e=>e.Id).ThenBy(e=>e.Type,StringComparer.Ordinal))
            if(files.TryGetValue(edge.Id,out var file)) links.Add(new(file,edge.Type));
        return Related(selected,"files",links,partial || edges.Count!=links.Count);
    }

    Detail LinkedItems(Subject selected,long id)
    {
        var api=items();
        var rows=new List<Link>();
        bool partial=false;
        int responses=0;
        void Add(Func<Item[]> fetch,bool attachments)
        {
            try
            {
                var result=fetch()??[];
                var candidates=result.Where(Visible).Select(i=>i.Id).Distinct().Order().ToArray();
                var permitted=Items(candidates);
                if(result.Length!=permitted.Count) partial=true;
                if(attachments)
                {
                    foreach(long key in candidates)
                        if(permitted.TryGetValue(key,out var item)) rows.Add(new(item,"Attached to"));
                }
                else
                {
                    // The inverse lookup only returns Item records. Re-query by
                    // Item for the link type and the exact file iteration.
                    foreach(var batch in candidates.Where(permitted.ContainsKey).Chunk(100))
                    {
                        var found=new HashSet<long>();
                        foreach(var a in api.GetItemFileAssociationsByItemIds(batch,AllFileLinks)??[])
                        {
                            if(a==null || a.CldFileId!=id || !batch.Contains(a.ParItemId)) continue;
                            if(a.Cloaked || (a.CldFileVerNum>0 && a.CldFileVerNum!=selected.Version))
                            { partial=true; continue; }
                            rows.Add(new(permitted[a.ParItemId],LinkType(a.Typ)));
                            found.Add(a.ParItemId);
                        }
                        if(found.Count!=batch.Length) partial=true;
                    }
                }
                responses++;
            }
            catch(Exception) {partial=true;}
        }
        Add(()=>api.GetItemsByFileIdAndLinkTypeOptions(id,AllFileLinks),false);
        Add(()=>api.GetItemsByAttachmentFileId(id),true);
        if(responses==0) throw new InvalidDataException();
        return Related(selected,"items",rows,partial);
    }

    Detail History(Subject selected)
    {
        long master=long.Parse(selected.Master,CultureInfo.InvariantCulture);
        var raw=items().GetItemHistoryByItemMasterId(master,ItemHistoryTyp.All)??[];
        var versions=Items(raw.Where(i=>Visible(i) && i.MasterId==master).Select(i=>i.Id));
        var list=versions.Values.Where(i=>i.Master==selected.Master).OrderByDescending(i=>i.Version)
            .Select(i=>new Link(i,"Revision")).ToList();
        return Related(selected,"versions",list,raw.Length!=list.Count);
    }

    // Hash the one-level structure, including row order, visibility and
    // occurrence values. Do not expand every Item and association property
    // simply to calculate a continuation key for a large assembly.
    static byte[] StructureDigest<T>(T source)
    {
        using var hash=SHA256.Create();
        using var sink=new CryptoStream(Stream.Null,hash,CryptoStreamMode.Write);
        JsonSerializer.Serialize(sink,source);
        sink.FlushFinalBlock();
        return hash.Hash!;
    }

    // The historic structure is the creation snapshot of a revision. It can
    // predate included placements on a working Item. Only use the current
    // structure when Vault confirms this exact iteration is still the latest.
    static bool Current(IItemService api,Subject selected,long id)
    {
        long master=long.Parse(selected.Master,CultureInfo.InvariantCulture);
        var latest=api.GetLatestItemByItemMasterId(master);
        if(!Visible(latest) || latest.MasterId!=master || latest.VerNum<selected.Version ||
            (latest.Id==id)!=(latest.VerNum==selected.Version)) throw new InvalidDataException();
        return latest.Id==id;
    }

    Detail Structure(Subject selected,Inspection selection)
    {
        var (_,id,section,offset,view)=selection;
        var api=items();
        // A reader without a requested view keeps the original saved-only contract.
        bool current=view=="current" && Current(api,selected,id);
        bool parents=section=="parents";
        var options=BOMViewEditOptions.ReturnOneLevelAtATime|BOMViewEditOptions.ReturnExcluded|
            (parents?BOMViewEditOptions.OmitChildren:BOMViewEditOptions.OmitParents);
        if(!parents) options|=BOMViewEditOptions.ReturnOccurrences|BOMViewEditOptions.ReturnReferenceDesignators|
            BOMViewEditOptions.ReturnUnassignedComponents;
        var structure=api.GetItemBOMByItemIdAndDate(id,DateTime.Now,current?BOMTyp.Latest:BOMTyp.Historic,options);
        if(structure==null) throw new InvalidDataException();
        var versions=(structure.ItemRevArray??[]).Where(Visible)
            .DistinctBy(i=>(i.Id,i.MasterId,i.VerNum)).ToDictionary(i=>i.Id);
        if(!versions.TryGetValue(id,out var root) || Key(root.MasterId)!=selected.Master ||
            root.VerNum!=selected.Version) throw new InvalidDataException();
        long Target(ItemAssoc e)=>parents?e.ParItemID:e.CldItemID;
        // Vault represents unassigned rows by two zero child keys. An assigned
        // Item can also carry a BOMCompId. Never fall back to the CAD name if
        // that Item is missing, cloaked or no longer available to this session.
        var components=(structure.BOMCompArray??[]).Where(c=>c is {Id:>0}).GroupBy(c=>c.Id)
            .Where(g=>g.Count()==1).Select(g=>g.First())
            .Where(c=>!c.Cloaked && !string.IsNullOrWhiteSpace(c.Name)).ToDictionary(c=>c.Id,c=>c.Name);
        bool Unassigned(ItemAssoc e)=>!parents && !e.IsIncluded && e.CldItemID==0 &&
            e.CldItemMasterID==0 && components.ContainsKey(e.BOMCompId);
        var associations=structure.ItemAssocArray??[];
        // A dated read can return the working parent alone even when Where
        // used has a placement. Ask Vault for its direct links independently.
        // Never combine two trees, query a saved revision this way, or fill
        // in a missing/denied target from a file or a master-number search.
        bool direct=false;
        if(current && !parents && associations.Length==0 &&
            structure.ItemRevArray is [{IsCloaked:false}] &&
            (structure.BOMCompArray?.Length??0)==0 && (structure.OccurArray?.Length??0)==0)
        {
            associations=api.GetItemBOMAssociationsByItemIds([id],false)??throw new InvalidDataException();
            direct=associations.Length!=0;
        }
        var matching=associations.Where(e=>e!=null && (parents?e.CldItemID:e.ParItemID)==id).ToArray();
        // A child may appear at multiple positions. Its placement ID, in
        // contrast, must identify just one row for a property lookup.
        var placementsSeen=new HashSet<long>();
        var duplicates=new HashSet<long>();
        var referencesSeen=new HashSet<long>();
        var ambiguousReferences=new HashSet<long>();
        foreach(var e in matching)
        {
            if(!placementsSeen.Add(e.Id)) duplicates.Add(e.Id);
            if(e.AssocMasterId>0 && !referencesSeen.Add(e.AssocMasterId))
                ambiguousReferences.Add(e.AssocMasterId);
        }
        // Opposite-direction and nested links cannot prove an empty level.
        bool partial=direct || matching.Length==0 && (associations.Length>0 ||
            (structure.ItemRevArray??[]).Any(i=>i==null || i.Id!=id) ||
            (!parents && ((structure.BOMCompArray?.Length??0)>0 ||
                (structure.OccurArray??[]).Any(o=>o!=null && o.RootItemId==id && o.ParOccId==-1))));
        var rows=matching.Where(e=>{
            long selectedMaster=parents?e.CldItemMasterID:e.ParItemMasterID;
            long targetMaster=parents?e.ParItemMasterID:e.CldItemMasterID;
            // The direct endpoint returns edges without Item objects. Only
            // exact child iteration IDs can advance to the page access check.
            bool candidate=direct
                ? Target(e)>0 && Target(e)!=id && targetMaster>=0 && targetMaster!=root.MasterId
                : (versions.TryGetValue(Target(e),out var target) &&
                    (targetMaster==0 || target.MasterId==targetMaster)) || Unassigned(e);
            if(e.Id>0 && !duplicates.Contains(e.Id) && double.IsFinite(e.Quant) &&
               (selectedMaster==0 || Key(selectedMaster)==selected.Master) &&
               candidate) return true;
            partial=true;
            return false;
        }).OrderBy(e=>e.BOMOrder).ThenBy(e=>e.Id).ToArray();
        // Occurrences have their own IDs. Match by the selected root and
        // association master, never by a part number shared by several rows.
        var references=(structure.OccurArray??[]).Where(o=>!parents && o!=null && o.RootItemId==id &&
                o.AssocMasterId>0 && o.ParOccId==-1 && !string.IsNullOrWhiteSpace(o.Val))
            .GroupBy(o=>o.AssocMasterId).ToDictionary(g=>g.Key,
                g=>string.Join(", ",g.OrderBy(o=>o.Pos).ThenBy(o=>o.Id).Select(o=>o.Val)));
        foreach(long key in ambiguousReferences)
            if(references.Remove(key)) partial=true;
        var digest=StructureDigest(new {
            selected,section,current,partial,direct,rows=rows.Select(e=>new {
                e.Id,e.AssocMasterId,e.ParItemID,e.CldItemID,e.BOMOrder,e.PositionNum,e.Quant,e.Units,
                e.IsIncluded,e.CldItemMasterID,e.BOMCompId,component=Unassigned(e)?components[e.BOMCompId]:null,
                reference=references.GetValueOrDefault(e.AssocMasterId)
            })
        });
        var batch=rows.Skip(offset).Take(100).ToArray();
        var targets=batch.Select(Target).Where(key=>key>0).ToHashSet();
        var accessible=Items(targets);
        // A stale structure can still reference a disallowed revision. Confirm
        // the visibility of every earlier target, including repeated children,
        // without requesting older association properties or lifecycle data.
        bool MatchesStructure(long key,long master,long version)
        {
            if(direct) return master!=root.MasterId; // Exact iteration fetched by key, master checked per edge below.
            return versions.TryGetValue(key,out var original) && original.MasterId==master && original.VerNum==version;
        }
        var permitted=accessible.Where(pair=>MatchesStructure(pair.Key,
            long.Parse(pair.Value.Master,CultureInfo.InvariantCulture),pair.Value.Version))
            .ToDictionary(pair=>pair.Key,pair=>pair.Value.Master);
        if(offset>0)
        {
            foreach(var group in rows.Take(offset).Select(Target).Where(key=>key>0).Except(targets).Chunk(100))
                foreach(var prior in items().GetItemsByIds(group)??[])
                    if(Visible(prior) && group.Contains(prior.Id) &&
                        MatchesStructure(prior.Id,prior.MasterId,prior.VerNum)) permitted[prior.Id]=Key(prior.MasterId);
        }
        // Look up each referenced iteration using the signed-in identity.
        // For direct edges verify the child master per row (a corrupt row can
        // reuse a valid child's ID). The original query has no Item metadata.
        bool CanShow(ItemAssoc e)=>Unassigned(e) || permitted.TryGetValue(Target(e),out var master) &&
            (!direct || e.CldItemMasterID==0 || master==Key(e.CldItemMasterID));
        var permissions=rows.Take(offset+batch.Length).Select(e=>(byte)(CanShow(e)?1:0)).ToArray();
        var placements=batch.Where(CanShow).Select(e=>e.Id).ToArray();
        partial|=placements.Length!=batch.Length;
        Dictionary<long,Field[]> fields=[];
        try { fields=PlacementFields(placements,ref partial); }
        catch(Exception) {partial=true;}
        var links=new List<Link>();
        var indices=new List<int>();
        for(int i=0;i<batch.Length;i++)
        {
            var row=batch[i];
            if(!CanShow(row)) continue;
            bool component=Unassigned(row);
            indices.Add(offset+i);
            links.Add(new(component?null:accessible[Target(row)],
                component?"Unassigned component":parents?"Parent item":direct?"Direct BOM link":"BOM component",row.PositionNum,
                row.Quant.ToString("R",CultureInfo.InvariantCulture),row.Units,row.IsIncluded,
                Reference:references.GetValueOrDefault(row.AssocMasterId),
                Properties:fields.GetValueOrDefault(row.Id),
                ComponentName:component?components[row.BOMCompId]:null));
        }
        if(current && !Current(api,selected,id)) throw new InvalidDataException();
        return Related(selected,section,links,partial) with {
            View=view=="current" && !current?"earlier":view,
            Page=new SourcePage(rows.Length,offset+batch.Length,indices.ToArray(),digest,permissions)
        };
    }
}
