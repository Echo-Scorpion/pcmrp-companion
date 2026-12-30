using System.Globalization;
using Autodesk.Connectivity.WebServices;

namespace Companion.Vault;

internal sealed partial class VaultData
{
    const int MaxText=8192;
    static string TypeName(DataType type)=>type switch {
        DataType.Bool=>"yes_no",DataType.Numeric=>"number",DataType.DateTime=>"date",
        DataType.String=>"text",DataType.Image=>"image",_=>"other"
    };

    static Field ReadField(long id,string name,bool system,DataType type,object? value)
    {
        var field=new Field(Key(id),name,TypeName(type),system,"empty");
        if(value==null || value is DBNull) return field;
        // Ignore binary objects and unfamiliar runtime types, including their
        // ToString implementations. Do not convert an absent value to 0 or No.
        string? text=(type,value) switch {
            (DataType.Bool,bool b)=>b?"Yes":"No",
            (DataType.Numeric,double d) when double.IsFinite(d)=>d.ToString("R",CultureInfo.InvariantCulture),
            (DataType.Numeric,float f) when float.IsFinite(f)=>f.ToString("R",CultureInfo.InvariantCulture),
            (DataType.Numeric,decimal or long or int or short or byte or uint or ulong or ushort or sbyte)=>
                Convert.ToString(value,CultureInfo.InvariantCulture),
            (DataType.DateTime,DateTime date)=>date.ToString("O",CultureInfo.InvariantCulture),
            (DataType.DateTime,DateTimeOffset date)=>date.ToString("O",CultureInfo.InvariantCulture),
            (DataType.String,string s)=>s,
            _=>null
        };
        if(text==null) return field with {Status="unsupported"};
        if(text.Length==0) return field;
        if(text.Length<=MaxText) return field with {Status="value",Value=text};
        int end=char.IsHighSurrogate(text[MaxText-1])?MaxText-1:MaxText;
        return field with {Status="truncated",Value=text[..end]};
    }

    static Field[] Sorted(IEnumerable<Field> fields)=>fields.OrderBy(f=>f.Name,StringComparer.OrdinalIgnoreCase)
        .ThenBy(f=>f.Id,StringComparer.Ordinal).ToArray();

    Detail Attributes(Subject selected,long id)
    {
        var api=properties();
        var scope=selected.Kind=="file"?"FILE":"ITEM";
        var defs=(api.GetPropertyDefinitionsByEntityClassId(scope)??[])
            .Where(d=>d!=null && d.Id>0 && !string.IsNullOrWhiteSpace(d.DispName)).ToDictionary(d=>d.Id);
        var fields=new List<Field>();
        bool partial=false;
        foreach(var value in api.GetPropertiesByEntityIds(scope,[id])??[])
        {
            if(value==null || value.EntityId!=id || !defs.TryGetValue(value.PropDefId,out var def))
            {
                partial=true;
                continue;
            }
            fields.Add(ReadField(def.Id,def.DispName,def.IsSys,def.Typ,value.Val));
        }
        return new(selected,"properties",partial?"partial":"complete",Sorted(fields),[]);
    }

    Dictionary<long,Field[]> PlacementFields(long[] ids,ref bool partial)
    {
        if(ids.Length==0) return [];
        var definitions=(properties().GetAssociationPropertyDefinitionsByType(AssocPropTyp.ItemBOMAssoc)??[])
            .Where(d=>d is {Id:>0,AssocPropTyp:AssocPropTyp.ItemBOMAssoc} && !string.IsNullOrWhiteSpace(d.DispName))
            .ToDictionary(d=>d.Id);
        var rows=new Dictionary<long,List<Field>>();
        if(definitions.Count==0) return [];
        var api=items();
        foreach(var batch in ids.Distinct().Chunk(100))
            foreach(var value in api.GetItemBOMAssociationProperties(batch,[])??[])
            {
                if(value==null || !batch.Contains(value.AssocId) ||
                   !definitions.TryGetValue(value.PropDefId,out var def))
                {
                    partial=true;
                    continue;
                }
                if(!rows.TryGetValue(value.AssocId,out var row)) rows[value.AssocId]=row=[];
                row.Add(ReadField(def.Id,def.DispName,false,def.Typ,value.Val));
            }
        return rows.ToDictionary(pair=>pair.Key,pair=>Sorted(pair.Value));
    }
}
