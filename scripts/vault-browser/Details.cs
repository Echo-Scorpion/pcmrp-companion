using System.Globalization;
using System.IO;
using System.Security.Cryptography;
using System.Text.Json;

namespace Companion.Vault;

// Version numbers identify the displayed iteration. A master identifies its history only.
internal sealed record Subject(string Kind,string Id,string Master,string Name,long Version,
    string? Revision=null,string? State=null,string? Title=null,string? Description=null,
    string? Category=null,string? Unit=null,string? Author=null,string? Modified=null);
internal sealed record Field(string Id,string Name,string Type,bool System,string Status,string? Value=null);
// A component without an Item has no Vault iteration to open. Never send
// an invented subject, an internal BOM component ID or a lookup by name.
internal sealed record Link(Subject? Subject,string Relation,string? Position=null,string? Quantity=null,
    string? Unit=null,bool? Included=null,string? Reference=null,Field[]? Properties=null,string? ComponentName=null);
// When Vault returns an entire level, expand at most one page. The cursor
// must move past denied rows too, without ever serializing their positions.
internal sealed record SourcePage(int Total,int End,int[] Indices,byte[] Digest,byte[] Permissions)
{
    internal byte[] At(int count)
    {
        using var hash=IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        hash.AppendData(Digest);
        hash.AppendData(Permissions.AsSpan(0,count));
        return hash.GetHashAndReset();
    }
}
internal sealed record Detail(Subject Subject,string Section,string Coverage,Field[] Properties,Link[] Links,
    string? More=null,string? View=null)
{
    internal SourcePage? Page {get;init;}
}

internal sealed partial class Browser
{
    // Bind the next slice to one selection. A folder bookmark has a separate lifetime.
    // Re-read on every continuation so neither a permission change nor a reordering
    // can stitch together two different structures. No rows are cached in the cursor.
    sealed record Next(Request Query,int Offset,byte[] Hash);
    Next? continuation;

    // Count serialized bytes as they stream. Do not keep another copy of a
    // page or allocate a multi-megabyte buffer for every small inspection.
    sealed class ReplyLimit:MemoryStream
    {
        int length;
        internal void Reset()=>length=0;
        public override void Write(byte[] buffer,int offset,int count)=>Count(count);
        public override void Write(ReadOnlySpan<byte> buffer)=>Count(buffer.Length);
        public override void WriteByte(byte value)=>Count(1);
        void Count(int count)
        {
            if(count>MaxReply-length) throw new ReplyTooLarge();
            length+=count;
        }
    }
    sealed class ReplyTooLarge:Exception { }

    static byte[] Fingerprint(Detail detail)
    {
        using var digest=IncrementalHash.CreateHash(HashAlgorithmName.SHA256);
        digest.AppendData(JsonSerializer.SerializeToUtf8Bytes(detail with {Properties=[],Links=[]},Json));
        foreach(var row in detail.Properties)
            digest.AppendData(JsonSerializer.SerializeToUtf8Bytes(row,Json));
        foreach(var row in detail.Links)
            digest.AppendData(JsonSerializer.SerializeToUtf8Bytes(row,Json));
        return digest.GetHashAndReset();
    }

    Reply Details(Request req)
    {
        var kind=req.Action=="file_detail"?"file":"item";
        if(req.Text!=null || req.Section==null ||
            !long.TryParse(req.Id,NumberStyles.None,CultureInfo.InvariantCulture,out var id) ||
            id<=0 || req.Id!=id.ToString(CultureInfo.InvariantCulture)) return new("invalid");
        bool allowed=req.Section switch {
            "properties" or "uses" or "parents"=>true,
            "items"=>kind=="file",
            "versions" or "files"=>kind=="item",
            _=>false
        };
        if(!allowed) return new("invalid");
        var previous=continuation;
        continuation=null;
        if(req.Cursor!=null && (previous==null || req!=previous.Query)) return End("changed");
        int offset=req.Cursor==null?0:previous!.Offset;
        var data=library.Inspect(new(kind,id,req.Section,offset,req.View));
        if(data==null || data.Subject.Kind!=kind || data.Subject.Id!=req.Id ||
           data.Section!=req.Section || data.More!=null) return End("restricted");
        if(!library.Online) return End("closed");
        var page=data.Page;
        int total=page?.Total??(data.Properties.Length+data.Links.Length);
        byte[]? hash=null;
        if(req.Cursor!=null)
        {
            if(offset>=total) return End("changed");
            if(page==null) hash=Fingerprint(data);
            if(!(page?.At(offset)??hash!).SequenceEqual(previous!.Hash)) return End("changed");
        }
        int start=page==null?offset:0;
        int count=page==null?Math.Min(100,total-offset):data.Links.Length;
        using var scratch=new ReplyLimit();
        while(true)
        {
            int stop=page==null?offset+count:count<page.Indices.Length?page.Indices[count]:page.End;
            string? next=stop<total?Token():null;
            var slice=data with {
                Properties=data.Properties.Skip(start).Take(count).ToArray(),
                Links=data.Links.Skip(start).Take(count).ToArray(), More=next, Page=null
            };
            var reply=new Reply("ready",session,Detail:slice);
            try
            {
                scratch.Reset();
                JsonSerializer.Serialize(scratch,reply,Json);
                if(next!=null) continuation=new(req with {Cursor=next},stop,page?.At(stop)??hash??Fingerprint(data));
                return reply;
            }
            catch(ReplyTooLarge) { /* Try a smaller page. */ }
            if(count<=1) return End("large");
            count/=2;
        }
    }
}
