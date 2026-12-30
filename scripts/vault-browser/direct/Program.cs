using System.Diagnostics;
using System.Globalization;
using System.IO;
using System.Runtime.Loader;

namespace Companion.Vault;

internal static class Program
{
    // Never accept a server, identity, plug-in, pipe name or query on the command line.
    // Only the signed desktop connecting to this specific process may start sign-in.
    [STAThread]
    static int Main(string[] args)
    {
        try
        {
            var root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),
                @"Autodesk\Vault Client 2027\Explorer");
            if(!Directory.Exists(root)) return 10;
            AssemblyLoadContext.Default.Resolving+=(context,name)=>{
                if(string.IsNullOrWhiteSpace(name.Name) || name.Name!=Path.GetFileName(name.Name)) return null;
                var dll=Path.Combine(root,name.Name+".dll");
                return File.Exists(dll)?context.LoadFromAssemblyPath(dll):null;
            };
            if(args is ["--check-sdk"]) return SignIn.Available()?0:10;
            if(args.Length!=1 || !int.TryParse(args[0],NumberStyles.None,CultureInfo.InvariantCulture,out int pid)
                || pid<=0 || pid==Environment.ProcessId) return 2;

            using var owner=Process.GetProcessById(pid);
            using var here=Process.GetCurrentProcess();
            if(owner.SessionId!=here.SessionId || owner.MainModule?.FileName is not string image ||
                !LocalChannel.DesktopPath(image)) return 3;
            using var link=new FileStream(image,FileMode.Open,FileAccess.Read,FileShare.Read);
            if(Environment.ProcessPath is not string self || !PublisherCheck.SamePublisher(self,image)) return 4;
            using var stop=new CancellationTokenSource();
            using var cleanup=new System.Threading.Timer(_=>Environment.Exit(0));
            owner.Exited+=(_,_)=>{
                // A modal Autodesk login dialog cannot outlive its requesting desktop.
                cleanup.Change(TimeSpan.FromSeconds(3),Timeout.InfiniteTimeSpan);
                stop.Cancel();
            };
            owner.EnableRaisingEvents=true;
            if(owner.HasExited) return 3;
            return Serve(owner,image,stop.Token);
        }
        catch(Exception) {return 10;}
    }

    static int Serve(Process owner,string image,CancellationToken stop)
    {
        var identity=(owner.Id,owner.StartTime.ToUniversalTime().Ticks,image);
        var name=$"UTEM.Companion.Vault.Direct.1.{owner.SessionId}.{Environment.ProcessId}";
        using var login=new SignIn();
        using var reader=new DirectSession(identity);
        bool first=true;
        while(!stop.IsCancellationRequested && !reader.Ended)
        {
            using var pipe=LocalChannel.Listen(name);
            using var lifetime=CancellationTokenSource.CreateLinkedTokenSource(stop);
            lifetime.CancelAfter(first?TimeSpan.FromSeconds(20):TimeSpan.FromMinutes(5));
            pipe.WaitForConnectionAsync(lifetime.Token).GetAwaiter().GetResult();
            if(LocalChannel.LocalDesktop(pipe.SafePipeHandle,owner.SessionId) is not {} caller || caller!=identity)
                return 3;
            lifetime.CancelAfter(TimeSpan.FromSeconds(5));
            var bytes=LocalChannel.ReadFrame(pipe,lifetime.Token).GetAwaiter().GetResult();
            stop.ThrowIfCancellationRequested();
            // SDK calls and the official Autodesk dialog stay on this STA thread.
            var result=reader.Read(bytes,caller,login.Open);
            stop.ThrowIfCancellationRequested();
            if(owner.HasExited || LocalChannel.LocalDesktop(pipe.SafePipeHandle,owner.SessionId)!=identity) return 3;
            using var output=CancellationTokenSource.CreateLinkedTokenSource(stop);
            output.CancelAfter(TimeSpan.FromSeconds(5));
            LocalChannel.WriteFrame(pipe,result,output.Token).GetAwaiter().GetResult();
            pipe.ReadAsync(new Memory<byte>(new byte[1]),output.Token).AsTask().GetAwaiter().GetResult();
            if(first && result.Status!="ready") return 0;
            first=false;
        }
        return 0;
    }
}
