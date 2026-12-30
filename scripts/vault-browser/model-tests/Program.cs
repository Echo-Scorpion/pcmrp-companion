using System.IO;
using System.Reflection;
using System.Runtime.CompilerServices;
using System.Runtime.Loader;
using System.Text.Json;
using Autodesk.Connectivity.WebServices;
using Companion.Vault;
using VaultFile=Autodesk.Connectivity.WebServices.File;

var client=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),@"Autodesk\Vault Client 2027\Explorer");
AssemblyLoadContext.Default.Resolving+=(context,name)=>{
    if(String.IsNullOrWhiteSpace(name.Name) || name.Name!=Path.GetFileName(name.Name))return null;
    string dll=Path.Combine(client,name.Name+".dll");
    return System.IO.File.Exists(dll)?context.LoadFromAssemblyPath(dll):null;
};
Run();

[MethodImpl(MethodImplOptions.NoInlining)]
static void Run()
{
    int passed=0;
    void Check(bool value,[CallerArgumentExpression(nameof(value))] string? test=null)
    {
        if(!value) throw new Exception(test);
        passed++;
    }

    // These are SDK model instances only. The proxy rejects every method outside
    // the explicit read list. It has no connection, server URL or Vault identity.
    var visible=new VaultFile {Id=5,MasterId=7,VerNum=3,FolderId=90,Name="Root.iam"};
    var related=new VaultFile {Id=6,MasterId=8,VerNum=1,FolderId=90,Name="Panel.ipt"};
    var restricted=new VaultFile {Id=7,MasterId=9,VerNum=1,FolderId=90,Name="PRIVATE",Cloaked=true};
    var folder=new Folder{Id=90,Name="Designs",FullName="$/Designs"};
    var fileEdge=new FileAssocLite{Id=1,ParFileId=5,CldFileId=6,Typ=AssociationType.Dependency,RefId="A"};
    var hiddenEdge=new FileAssocLite{Id=2,ParFileId=5,CldFileId=7,Typ=AssociationType.Attachment,RefId="PRIVATE"};
    var other=new FileAssocLite{Id=3,ParFileId=4,CldFileId=5,Typ=AssociationType.Dependency};
    var subject=new Item{Id=41,MasterId=42,ItemNum="0001",VerNum=5,Title="Assembly",RevNum="A"};
    var child=new Item{Id=51,MasterId=52,ItemNum="6001",VerNum=2,Units="EA"};
    var cloaked=new Item{Id=61,MasterId=62,ItemNum="PRIVATE",VerNum=2,IsCloaked=true};
    bool blockProperties=false;
    bool loseAccess=false;
    bool wrongRequest=false;
    int requestedProperties=0;
    ItemAssoc[]? large=null;
    ItemBOM? withComponents=null;
    bool workingPair=false;
    bool emptyWorkingRoot=false;
    bool failDirect=false;
    int directCalls=0;
    ItemAssoc[]? directRows=null;
    bool supersedeOnRead=false;
    bool denyLatest=false;
    int latestCalls=0;
    BOMViewEditOptions lastOptions=default;
    long[] inspectedRows=[];
    bool longFields=false;
    bool childDenied=false;
    var defns=new[] {
        new PropDef{Id=11,DispName="Approved",Typ=DataType.Bool,IsSys=false},
        new PropDef{Id=12,DispName="Weight",Typ=DataType.Numeric,IsSys=true},
        new PropDef{Id=13,DispName="Assigned",Typ=DataType.DateTime},
        new PropDef{Id=14,DispName="Notes",Typ=DataType.String},
        new PropDef{Id=15,DispName="Thumbnail",Typ=DataType.Image},
        new PropDef{Id=16,DispName="Text",Typ=DataType.String}
    };
    object? Respond(string method,object?[] args)
    {
        if(!method.StartsWith("Get",StringComparison.Ordinal) && method!="FindItemRevisionsBySearchConditions")
            wrongRequest=true;
        long[] Filter(int index=0)=>(long[])args[index]!;
        switch(method)
        {
            case "GetFilesByIds": return new[]{visible,related,restricted}.Where(x=>Filter().Contains(x.Id)).ToArray();
            case "GetFilesByMasterId":
                return Enumerable.Range(1,252).Select(n=>new VaultFile{
                    MasterId=7,Id=2000+n,VerNum=n,FolderId=90,Name="Part.ipt",Hidden=n==250
                }).ToArray();
            case "GetFoldersByIds": return new[]{folder};
            case "GetFileAssociationLitesByIds":
                if((FileAssocAlg)args[1]! !=FileAssocAlg.Actual || (bool)args[3]! || (bool)args[5]! || (bool)args[8]!)
                    wrongRequest=true;
                return new[]{fileEdge,hiddenEdge,other};
            case "GetPropertyDefinitionsByEntityClassId":return defns;
            case "GetPropertiesByEntityIds":
                if(blockProperties) throw new InvalidOperationException("PRIVATE");
                if(loseAccess) folder.Cloaked=true;
                long id=Filter(1).Single();
                if((string?)args[0]!=(id==5?"FILE":"ITEM")) wrongRequest=true;
                return new PropInst[]{
                    new(){EntityId=id,PropDefId=11,Val=false,ValTyp=DataType.Bool},
                    new(){EntityId=id,PropDefId=12,Val=0d,ValTyp=DataType.Numeric},
                    new(){EntityId=id,PropDefId=13,Val=new DateTime(2025,2,3),ValTyp=DataType.DateTime},
                    new(){EntityId=id,PropDefId=14,Val=null,ValTyp=DataType.String},
                    new(){EntityId=id,PropDefId=15,Val=new byte[]{1,2,3},ValTyp=DataType.Image},
                    new(){EntityId=id,PropDefId=16,Val=new string('x',128*1024),ValTyp=DataType.String},
                    new(){EntityId=700,PropDefId=14,Val="PRIVATE",ValTyp=DataType.String}
                };
            case "FindItemRevisionsBySearchConditions":
                if(args[0] is not SrchCond[] conditions || conditions.Length!=2 ||
                    conditions.Any(c=>c.SrchRule!=SearchRuleType.Must) || args[2] is not true)
                    wrongRequest=true;
                args[3]="";
                args[4]=new SrchStatus{TotalHits=2};
                return new[]{subject,cloaked};
            case "GetItemsByIds":
                if(Filter().Any(id=>id is not (41 or 51 or 61))) wrongRequest=true;
                return new[]{subject,child,cloaked}.Where(x=>Filter().Contains(x.Id) &&
                !(childDenied && x.Id==child.Id)).ToArray();
            case "GetItemsByFileIdAndLinkTypeOptions":return new[]{subject,cloaked};
            case "GetItemsByAttachmentFileId":return Array.Empty<Item>();
            case "GetItemFileAssociationsByItemIds":return new ItemFileAssoc[]{
                new(){ParItemId=41,CldFileId=5,Typ=ItemFileLnkTyp.Primary},
                new(){ParItemId=41,CldFileId=6,Typ=ItemFileLnkTyp.Secondary,Cloaked=true,FileName="PRIVATE"}
            };
            case "GetAttachmentsByItemIds":return new[]{new ItemAttmt{ItemId=41,AttmtArray=[new(){FileId=6}]}};
            case "GetItemHistoryByItemMasterId":return new[]{subject,cloaked,child};
            case "GetLatestItemByItemMasterId":
                latestCalls++;
                if(denyLatest) throw new InvalidOperationException("PRIVATE");
                var latest=(long)args[0]! switch {42=>subject,52=>child,_=>throw new InvalidOperationException()};
                return workingPair && !(supersedeOnRead && latestCalls>1)?latest:new Item{Id=latest.Id+1,MasterId=latest.MasterId,
                    ItemNum=latest.ItemNum,VerNum=latest.VerNum+1};
            case "GetItemBOMAssociationsByItemIds":
                directCalls++;
                if(!workingPair || !emptyWorkingRoot || !Filter().SequenceEqual([41L]) || args[1] is not false)
                    wrongRequest=true;
                if(failDirect) throw new InvalidOperationException("PRIVATE");
                return directRows;
            case "GetItemBOMByItemIdAndDate":
                if(workingPair)
                {
                    if((long)args[0]! == 41 && (BOMTyp)args[2]! == BOMTyp.Historic)
                        return new ItemBOM{ItemRevArray=[subject]};
                    if((BOMTyp)args[2]! !=BOMTyp.Latest) wrongRequest=true;
                    if(emptyWorkingRoot && (long)args[0]! == 41)
                        return new ItemBOM{ItemRevArray=[subject]};
                    return new ItemBOM{ItemRevArray=[subject,child],ItemAssocArray=[
                        new(){Id=201,ParItemID=41,ParItemMasterID=42,CldItemID=51,CldItemMasterID=52,
                            Quant=1,Units="EA",PositionNum="3",BOMOrder=1,IsIncluded=true}
                    ]};
                }
                if((BOMTyp)args[2]! !=BOMTyp.Historic) wrongRequest=true;
                lastOptions=(BOMViewEditOptions)args[3]!;
                if(withComponents!=null) return withComponents;
                if(large!=null) return new ItemBOM{ItemRevArray=[subject,child],ItemAssocArray=large};
                return new ItemBOM{ItemRevArray=[subject,child,cloaked],RefDesAvailable=true,OccurArray=[
                    new(){Id=51,RootItemId=41,AssocMasterId=101,ParOccId=-1,Val="C4",Pos=4},
                    new(){Id=52,RootItemId=41,AssocMasterId=101,ParOccId=-1,Val="C1",Pos=1},
                    new(){Id=53,RootItemId=81,AssocMasterId=101,ParOccId=-1,Val="PRIVATE",Pos=5},
                    new(){Id=54,RootItemId=41,AssocMasterId=103,ParOccId=-1,Val="PRIVATE",Pos=7}
                ],ItemAssocArray=[
                    new(){Id=201,ParItemID=41,CldItemID=51,Quant=2.75,Units="EA",PositionNum="01",BOMOrder=1,IsIncluded=true,AssocMasterId=101},
                    new(){Id=202,ParItemID=41,CldItemID=51,Quant=0,PositionNum="02",BOMOrder=2},
                    new(){Id=203,ParItemID=41,CldItemID=61,Quant=1,PositionNum="PRIVATE",BOMOrder=3}
                ]};
            case "GetAssociationPropertyDefinitionsByType":
                return new[]{new AssocPropDef{Id=31,DispName="Location",Typ=DataType.String,AssocPropTyp=AssocPropTyp.ItemBOMAssoc}};
            case "GetItemBOMAssociationProperties":
                requestedProperties+=Filter().Length;
                if(withComponents!=null)
                {
                    inspectedRows=Filter();
                    return Filter().Select(n=>new ItemAssocProp {
                        AssocId=n,PropDefId=31,Val="Cab",ValTyp=DataType.String
                    }).ToArray();
                }
                if(longFields) return Filter().Select(n=>new ItemAssocProp {
                    AssocId=n,PropDefId=31,Val=new string('<',8000),ValTyp=DataType.String
                }).ToArray();
                if(large!=null) return Array.Empty<ItemAssocProp>();
                return new[]{new ItemAssocProp{AssocId=201,PropDefId=31,Val="Bracket",ValTyp=DataType.String}};
            default:wrongRequest=true;throw new InvalidOperationException(method);
        }
    }
    var reader=new VaultData(()=>Fake.Reads<IDocumentService>(Respond),()=>Fake.Reads<IItemService>(Respond),
        ()=>Fake.Reads<IPropertyService>(Respond),()=>Fake.Reads<ILifeCycleService>(Respond));
    Detail Read(string kind,long id,string scope)
    {
        var view=kind=="item" && scope is "uses" or "parents"?"current":null;
        var detail=reader.Inspect(new(kind,id,scope,View:view))??throw new InvalidOperationException(scope);
        var json=JsonSerializer.Serialize(new Reply("ready",Detail:detail),Browser.Json);
        Check(!json.Contains("PRIVATE") && !json.Contains("AQID"));
        return detail;
    }
    var values=Read("file",5,"properties").Properties.ToDictionary(x=>x.Id);
    var visibleHistory=reader.Versions(7);
    Check(visibleHistory.Length==251 && visibleHistory[^1].Version==1 &&
        visibleHistory[0].Version==252 && !visibleHistory.Any(f=>f.Version==250));
    var matches=reader.SearchItems(["panel","001"],null);
    Check(matches.Items.Single().Id=="41" && matches.Bookmark==null);
    Check(values.Count==6 && values["11"].Value=="No" && values["12"].Value=="0" && values["12"].System);
    Check(values["13"].Value!.StartsWith("2025-02-03") && values["14"].Status=="empty");
    Check(values["15"].Status=="unsupported" && values["15"].Value==null);
    Check(values["16"].Status=="truncated" && values["16"].Value!.Length<128*1024);
    Check(Read("item",41,"properties").Properties.Length==6);
    Check(Read("file",5,"uses") is {Coverage:"partial",Links:[{Subject.Id:"6",Reference:"A"}]});
    Check(Read("file",6,"parents").Links.Single().Subject?.Id=="5");
    Check(Read("file",5,"items").Links.Single() is {Subject.Id:"41",Relation:"Primary"});
    Check(Read("item",41,"files").Links.Select(x=>x.Subject?.Id).Order().SequenceEqual(["5","6"]));
    Check(Read("item",41,"versions").Links.Single().Subject?.Id=="41");
    var bom=Read("item",41,"uses");
    Check(bom.Links.Length==2 && bom.Coverage=="partial");
    Check(bom.Links[0] is {Position:"01",Quantity:"2.75",Included:true} &&
          bom.Links[0].Properties!.Single().Value=="Bracket");
    Check(bom.Links[1] is {Position:"02",Quantity:"0",Included:false});
    Check(bom.Links[0].Reference=="C1, C4" && bom.Links[1].Reference==null);
    Check(Read("item",51,"parents").Links.Length==2);
    Check(!lastOptions.HasFlag(BOMViewEditOptions.ReturnUnassignedComponents));
    workingPair=true;
    var parent=Read("item",51,"parents").Links.Single();
    Check(parent is {Subject.Id:"41",Position:"3",Quantity:"1",Unit:"EA",Included:true});
    var working=Read("item",long.Parse(parent.Subject!.Id),"uses");
    Check(working is {Coverage:"complete",Links:[{Subject.Id:"51",Position:"3",Quantity:"1",Unit:"EA",Included:true}]});
    var paired=new Browser(new Pages(reader));
    Reply InspectPair(object request)=>paired.Read(JsonSerializer.SerializeToUtf8Bytes(request,Browser.Json));
    var ticket=InspectPair(new {action="connect"}).Session;
    Reply View(string view)=>InspectPair(new {action="item_detail",session=ticket,id="41",section="uses",view});
    Check(View("current").Detail?.Links.Single().Subject?.Id=="51");
    Check(View("saved").Detail is {Coverage:"complete",Links.Length:0});
    Check(InspectPair(new {action="item_detail",session=ticket,id="41",section="uses"}).Detail?.Links.Length==0);
    Check(View("unknown").Status=="invalid");
    // A current Where used placement may coexist with a parent-only
    // date response. Only the direct Item relationship can confirm its row.
    Check(directCalls==0);
    emptyWorkingRoot=true;
    var assigned=new ItemAssoc{Id=211,ParItemID=41,ParItemMasterID=42,CldItemID=51,CldItemMasterID=52,
        Quant=1,Units="EA",PositionNum="3",IsIncluded=true,BOMOrder=2};
    directRows=[assigned];
    Check(Read("item",51,"parents").Links.Single().Position=="3" && directCalls==0);
    Check(View("saved").Detail is {Coverage:"complete",Links.Length:0} && directCalls==0);
    Check(View("current").Detail is {View:"current",Coverage:"partial",Links:[
        {Subject.Id:"51",Position:"3",Quantity:"1",Unit:"EA",Included:true,Relation:"Direct BOM link"}]});
    Check(directCalls==1);
    directRows=[assigned,
        new(){Id=212,ParItemID=41,ParItemMasterID=42,CldItemID=51,CldItemMasterID=52,PositionNum="2",BOMOrder=1,Quant=0},
        new(){Id=213,ParItemID=41,CldItemID=61,PositionNum="PRIVATE"},
        new(){Id=214,ParItemID=51,CldItemID=41,PositionNum="PRIVATE"},
        new(){Id=215,ParItemID=41,ParItemMasterID=42,CldItemID=51,CldItemMasterID=999,PositionNum="PRIVATE"},
        new(){Id=216,ParItemID=41,ParItemMasterID=73,CldItemID=51,PositionNum="PRIVATE"},
        new(){Id=217,ParItemID=41,CldItemID=0,CldItemMasterID=52,PositionNum="PRIVATE"},
        new(){Id=218,ParItemID=41,CldItemID=41,PositionNum="PRIVATE"}];
    Check(Read("item",41,"uses") is {Coverage:"partial",Links:[
        {Position:"2",Quantity:"0",Included:false},{Position:"3",Subject.Id:"51"}]});
    childDenied=true;
    Check(Read("item",41,"uses") is {Coverage:"partial",Links.Length:0});
    childDenied=false;
    directRows=[assigned,assigned];
    Check(Read("item",41,"uses") is {Coverage:"partial",Links.Length:0});
    directRows=[];
    Check(Read("item",41,"uses") is {Coverage:"complete",Links.Length:0});
    directRows=null;
    Check(Read("item",41,"uses") is {Coverage:"unavailable",Links.Length:0});
    failDirect=true;
    Check(Read("item",41,"uses") is {Coverage:"unavailable",Links.Length:0});
    failDirect=false;
    // Rows sharing one child must still cross the continuation boundary
    // in order. Recheck the exact same assigned Item on every read.
    directRows=Enumerable.Range(1,101).Select(n=>new ItemAssoc{
        Id=2200+n,ParItemID=41,ParItemMasterID=42,CldItemID=51,CldItemMasterID=52,
        Quant=2,Units="EA",PositionNum=n.ToString(),BOMOrder=n,IsIncluded=true
    }).ToArray();
    foreach(string change in new[]{"none","changed row","lost access","lost direct read"})
    {
        ticket=InspectPair(new {action="connect"}).Session;
        var page=View("current").Detail!;
        Check(page is {Coverage:"partial",Links.Length:100,More:not null} &&
            page.Links[99].Position=="100");
        if(change=="changed row") directRows[100].Quant=3;
        childDenied=change=="lost access";
        failDirect=change=="lost direct read";
        var rest=InspectPair(new {action="item_detail",session=ticket,id="41",section="uses",
            view="current",cursor=page.More});
        if(change=="none") Check(rest.Detail is {Coverage:"partial",More:null,Links:[
            {Subject.Id:"51",Position:"101",Quantity:"2",Unit:"EA",Included:true}]});
        else Check(rest is {Status:"changed",Detail:null});
        directRows[100].Quant=2;
        childDenied=false;
        failDirect=false;
    }
    ticket=InspectPair(new {action="connect"}).Session;
    directRows=[assigned];
    latestCalls=0;
    supersedeOnRead=true;
    Check(View("current").Detail is {Coverage:"unavailable",Links.Length:0});
    supersedeOnRead=false;
    denyLatest=true;
    Check(View("current").Detail is {Coverage:"unavailable",Links.Length:0});
    Check(View("saved").Detail is {Coverage:"complete",Links.Length:0});
    denyLatest=false;
    workingPair=false;
    emptyWorkingRoot=false;
    Check(JsonSerializer.Serialize(View("current"),Browser.Json).Contains("\"view\":\"earlier\""));
    var decal=new BOMComp{Id=401,Name="Cab decal",BaseUOM="EA"};
    var line=new ItemAssoc{Id=301,ParItemID=41,BOMCompId=401,Quant=2,Units="EA",PositionNum="010",
        IsIncluded=false,BOMOrder=1,AssocMasterId=101};
    withComponents=new ItemBOM{ItemRevArray=[subject],ItemAssocArray=[line],BOMCompArray=[decal],
        OccurArray=[new(){Id=12,RootItemId=41,AssocMasterId=101,ParOccId=-1,Val="R2"}]};
    var onlyComponents=Read("item",41,"uses");
    Check(lastOptions.HasFlag(BOMViewEditOptions.ReturnUnassignedComponents));
    Check(lastOptions.HasFlag(BOMViewEditOptions.ReturnExcluded));
    Check(onlyComponents is {Coverage:"complete",Links:[{Position:"010",Quantity:"2",Unit:"EA",
        Reference:"R2",Included:false,Properties:[{Value:"Cab"}]}]});
    var wire=JsonSerializer.SerializeToElement(onlyComponents.Links.Single(),Browser.Json);
    Check(!wire.TryGetProperty("subject",out _) && wire.GetProperty("componentName").GetString()=="Cab decal");
    Check(inspectedRows.SequenceEqual([301L]));
    // Placement order spans assigned Items and display-only components.
    // Never turn a cloaked Item, an invalid child or an ambiguous name into a component.
    withComponents.ItemRevArray=[subject,child,cloaked];
    withComponents.BOMCompArray=[decal,new(){Id=402,Name="PRIVATE",Cloaked=true},
        new(){Id=403,Name="PRIVATE"},new(){Id=403,Name="PRIVATE"},new(){Id=404,Name="   "}];
    withComponents.ItemAssocArray=[
        new(){Id=303,ParItemID=41,BOMCompId=401,Quant=0,PositionNum="030",BOMOrder=3},
        new(){Id=302,ParItemID=41,CldItemID=51,CldItemMasterID=52,BOMCompId=401,IsIncluded=true,
            Quant=1,PositionNum="020",BOMOrder=2},line,
        new(){Id=304,ParItemID=41,BOMCompId=402,PositionNum="PRIVATE"},
        new(){Id=305,ParItemID=41,BOMCompId=403,PositionNum="PRIVATE"},
        new(){Id=306,ParItemID=41,BOMCompId=404,PositionNum="PRIVATE"},
        new(){Id=307,ParItemID=41,BOMCompId=405,PositionNum="PRIVATE"},
        new(){Id=308,ParItemID=41,BOMCompId=401,IsIncluded=true,PositionNum="PRIVATE"},
        new(){Id=309,ParItemID=41,CldItemID=61,BOMCompId=401,PositionNum="PRIVATE"},
        new(){Id=310,ParItemID=41,CldItemMasterID=52,BOMCompId=401,PositionNum="PRIVATE"},
        new(){Id=311,ParItemID=42,BOMCompId=401,PositionNum="PRIVATE"}
    ];
    var mixed=Read("item",41,"uses");
    Check(mixed is {Coverage:"partial",Links:[{Position:"010"},{Position:"020",Subject.Id:"51"},
        {Position:"030",Quantity:"0",Included:false}]});
    Check(inspectedRows.SequenceEqual([301L,302L,303L]));
    childDenied=true;
    Check(Read("item",41,"uses") is {Coverage:"partial",Links:[{Position:"010"},{Position:"030"}]});
    Check(inspectedRows.SequenceEqual([301L,303L]));
    childDenied=false;
    // Even a visible component must not share property lookup IDs or
    // inherit references from a denied placement.
    withComponents.ItemAssocArray=[
        line,
        new(){Id=312,ParItemID=41,BOMCompId=401,PositionNum="PRIVATE"},
        new(){Id=312,ParItemID=41,BOMCompId=402,PositionNum="PRIVATE"},
        new(){Id=313,ParItemID=41,ParItemMasterID=777,BOMCompId=401,PositionNum="PRIVATE"},
        new(){Id=314,ParItemID=41,BOMCompId=402,AssocMasterId=101,PositionNum="PRIVATE"}
    ];
    withComponents.OccurArray=[new(){Id=12,RootItemId=41,AssocMasterId=101,ParOccId=-1,Val="PRIVATE"}];
    Check(Read("item",41,"uses") is {Coverage:"partial",Links:[{Position:"010",Reference:null}]});
    Check(inspectedRows.SequenceEqual([301L]));
    // A response containing associations for another root must not establish
    // an empty bill for this selection or leak a position from another Item.
    withComponents=new ItemBOM{ItemRevArray=[subject,child],ItemAssocArray=[
        new(){Id=401,ParItemID=45,CldItemID=51,PositionNum="PRIVATE",IsIncluded=true}
    ]};
    Check(Read("item",41,"uses") is {Coverage:"partial",Links:[]});
    withComponents=new ItemBOM{ItemRevArray=[subject,child]};
    Check(Read("item",41,"uses").Coverage=="partial");
    withComponents=new ItemBOM{ItemRevArray=[subject],OccurArray=[
        new(){Id=3,RootItemId=41,ParOccId=-1,Val="PRIVATE"}
    ]};
    Check(Read("item",41,"uses") is {Coverage:"partial",Links.Length:0});
    withComponents=new ItemBOM{ItemRevArray=[subject],BOMCompArray=[decal]};
    Check(Read("item",41,"uses").Coverage=="partial");
    withComponents=new ItemBOM{ItemRevArray=[subject]};
    Check(Read("item",41,"uses") is {Coverage:"complete",Links.Length:0});
    withComponents=null;
    requestedProperties=0;
    large=Enumerable.Range(1,10001).Select(i=>new ItemAssoc{
        Id=1000+i,ParItemID=41,CldItemID=51,Quant=1,BOMOrder=i,PositionNum=i.ToString()
    }).ToArray();
    var first=Read("item",41,"uses");
    Check(first.Links.Length==100 && first.Links[99].Position=="100" && requestedProperties==100);
    var browser=new Browser(new Pages(reader));
    Reply Ask(Request request)=>browser.Read(JsonSerializer.SerializeToUtf8Bytes(request,Browser.Json));
    var session=Ask(new("connect")).Session;
    var query=new Request("item_detail",session,"41",Section:"uses",View:"current");
    requestedProperties=0;
    int start=0,reads=0;
    string? cursor=null;
    var time=System.Diagnostics.Stopwatch.StartNew();
    do
    {
        var reply=Ask(query with {Cursor=cursor});
        var slice=reply.Detail??throw new Exception(reply.Status);
        Check(slice.Links.Length is >0 and <=100 && slice.Links.All(e=>e.Position==(++start).ToString()));
        Check(!JsonSerializer.Serialize(reply,Browser.Json).Contains("digest"));
        cursor=slice.More;
        reads++;
    } while(cursor!=null && reads<102);
    Check(start==10001 && reads==101 && requestedProperties==10001 && cursor==null);
    var fromCurrent=Ask(query).Detail!.More;
    Check(Ask(query with {Cursor=fromCurrent,View="saved"}) is {Status:"changed",Detail:null});
    query=query with {Session=Ask(new("connect")).Session};
    Console.WriteLine($"10,001 placements across 101 pages, {requestedProperties} property requests by row, {time.ElapsedMilliseconds} ms");
    // A change in a later row invalidates the saved structure even when
    // the first visible page and selected revision are identical.
    var resumed=Ask(query).Detail!.More;
    large[^1].Quant=2;
    Check(Ask(query with {Cursor=resumed}).Status=="changed");
    query=query with {Session=Ask(new("connect")).Session};
    longFields=true;
    var sized=Ask(query);
    Check(sized.Detail!.Links.Length is >0 and <100 && sized.Detail.More!=null &&
        JsonSerializer.SerializeToUtf8Bytes(sized,Browser.Json).Length<=Browser.MaxReply);
    var remainder=Ask(query with {Cursor=sized.Detail.More});
    Check(remainder.Detail!.Links[0].Position==(sized.Detail.Links.Length+1).ToString());
    longFields=false;
    var firstCursor=Ask(query).Detail!.More;
    // A visibility change from GetItemsByIds can precede the structure update.
    childDenied=true;
    Check(Ask(query with {Cursor=firstCursor}) is {Status:"changed",Detail:null});
    Check(Ask(query).Status=="changed");
    childDenied=false;
    large=null;
    // A component can become private or be renamed between pages.
    withComponents=new ItemBOM{ItemRevArray=[subject],BOMCompArray=[decal],
        ItemAssocArray=Enumerable.Range(1,101).Select(i=>new ItemAssoc{
            Id=i,ParItemID=41,BOMCompId=401,Quant=2,BOMOrder=i,PositionNum=i.ToString()
        }).ToArray()};
    foreach(var change in new[]{"none","rename","assign","hide"})
    {
        query=query with {Session=Ask(new("connect")).Session};
        var a=Ask(query).Detail!;
        Check(a.Links.Length==100 && a.More!=null);
        if(change=="rename") decal.Name="Other decal";
        if(change=="assign")
        {
            withComponents.ItemRevArray=[subject,child];
            withComponents.ItemAssocArray[0].CldItemID=child.Id;
            withComponents.ItemAssocArray[0].CldItemMasterID=child.MasterId;
        }
        if(change=="hide") decal.Cloaked=true;
        var b=Ask(query with {Cursor=a.More});
        if(change=="none") Check(b.Detail is {Links:[{Position:"101"}],More:null});
        else Check(b is {Status:"changed",Detail:null});
    }
    withComponents=null;
    Check(reader.Inspect(new("item",61,"properties"))==null && reader.Inspect(new("file",7,"items"))==null);
    blockProperties=true;
    Check(Read("file",5,"properties") is {Coverage:"unavailable",Properties.Length:0});
    blockProperties=false;
    loseAccess=true;
    Check(reader.Inspect(new("file",5,"properties"))==null);
    Check(!wrongRequest);
    Console.WriteLine($"{passed} SDK model checks passed without a sign-in.");
}

sealed class Pages(VaultData reader):IReadLibrary
{
    public bool Online=>true;
    public Identity Identity=>new("sample","demo","operator");
    public Branch Root()=>new("1","$");
    public Listing Folder(long id)=>new([Root()],[],[]);
    public Entry[] Files(long[] ids)=>throw new NotSupportedException();
    public Page Search(string[] terms,string? bookmark)=>throw new NotSupportedException();
    public ItemPage SearchItems(string[] terms,string? bookmark)=>throw new NotSupportedException();
    public Entry[] Versions(long master)=>throw new NotSupportedException();
    public Detail? Inspect(Inspection selection)=>reader.Inspect(selection);
}

public class Fake:DispatchProxy
{
    Func<string,object?[],object?>? reply;
    public static T Reads<T>(Func<string,object?[],object?> respond) where T:class
    {
        var service=Create<T,Fake>();
        ((Fake)(object)service).reply=respond;
        return service;
    }
    protected override object? Invoke(MethodInfo? method,object?[]? args)=>reply!(method!.Name,args??[]);
}
