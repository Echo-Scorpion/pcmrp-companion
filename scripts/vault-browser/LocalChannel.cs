using System.Buffers.Binary;
using System.Diagnostics;
using System.IO;
using System.IO.Pipes;
using System.Runtime.InteropServices;
using System.Security.AccessControl;
using System.Security.Principal;
using System.Text.Json;
using Microsoft.Win32.SafeHandles;

namespace Companion.Vault;

internal static class LocalChannel
{
    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeClientProcessId(SafePipeHandle pipe,out uint pid);
    [DllImport("kernel32.dll")]
    private static extern bool GetNamedPipeClientSessionId(SafePipeHandle pipe,out uint session);
    [StructLayout(LayoutKind.Sequential)]
    private struct Attributes { internal int Length; internal IntPtr Descriptor; internal int Inherit; }

    [DllImport("kernel32.dll", CharSet=CharSet.Unicode,SetLastError=true)]
    private static extern SafePipeHandle CreateNamedPipe(string name,uint openMode,uint pipeMode,
        uint maxInstances,uint outputSize,uint inputSize,uint timeout,ref Attributes attributes);

    internal static NamedPipeServerStream Listen(string name)
    {
        // Windows does not always report a computer name for a local pipe.
        // Reject network clients at creation, before accepting any message.
        const uint Duplex=3, FirstInstance=0x80000, Overlapped=0x40000000, RejectRemoteClients=8;
        using var identity=WindowsIdentity.GetCurrent();
        var current=identity.User ?? throw new UnauthorizedAccessException();
        var security=new PipeSecurity();
        security.SetAccessRuleProtection(true,false);
        security.SetOwner(current);
        security.AddAccessRule(new PipeAccessRule(current,PipeAccessRights.FullControl,AccessControlType.Allow));
        var descriptor=GCHandle.Alloc(security.GetSecurityDescriptorBinaryForm(),GCHandleType.Pinned);
        try
        {
            var attributes=new Attributes{Length=Marshal.SizeOf<Attributes>(),Descriptor=descriptor.AddrOfPinnedObject()};
            var handle=CreateNamedPipe(@"\\.\pipe\"+name,Duplex|FirstInstance|Overlapped,
                RejectRemoteClients,1,65536,4096,0,ref attributes);
            try
            {
                if(handle.IsInvalid) throw new System.ComponentModel.Win32Exception(Marshal.GetLastWin32Error());
                return new NamedPipeServerStream(PipeDirection.InOut,true,false,handle);
            }
            catch { handle.Dispose(); throw; }
        }
        finally { descriptor.Free(); }
    }

    internal static int? LocalClient(SafePipeHandle pipe,int session)
    {
        if(!GetNamedPipeClientSessionId(pipe,out var other) || other!=session
            || !GetNamedPipeClientProcessId(pipe,out var id) || id>Int32.MaxValue) return null;
        return (int)id;
    }

    internal static bool DesktopPath(string? file)
    {
        string local=Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData);
        if(string.IsNullOrWhiteSpace(local) || String.IsNullOrWhiteSpace(file)) return false;
        return String.Equals(Path.Combine(local,@"PCMRP Companion\PCMRP-Companion.exe"),
                             file,StringComparison.OrdinalIgnoreCase) ||
               String.Equals(Path.Combine(local,@"PCMRPCompanion\Rehearsals\Companion-Preview\PCMRP-Companion.exe"),
                             file,StringComparison.OrdinalIgnoreCase);
    }

#if !VAULT_DIRECT
    internal static bool SignedPair(string desktop) =>
        PublisherCheck.SamePublisher(typeof(LocalChannel).Assembly.Location, desktop);
#endif

    internal static (int Pid,long Started,string Image)? LocalDesktop(SafePipeHandle pipe,int session)
    {
        if(LocalClient(pipe,session) is not int id) return null;
        try
        {
            using var client=Process.GetProcessById(id);
            if(client.SessionId!=session || client.MainModule?.FileName is not string image || !DesktopPath(image)) return null;
            return (client.Id,client.StartTime.ToUniversalTime().Ticks,image);
        }
        catch(Exception) {return null;}
    }

#if !VAULT_DIRECT
    internal static async Task Run(Func<IReadLibrary?> open,CancellationToken cancel)
    {
        using var here=Process.GetCurrentProcess();
        int session=here.SessionId;
        var name="UTEM.Companion.Vault.1."+session;
        using var reader=new SessionReader(open);
        while(!cancel.IsCancellationRequested)
        {
            using var pipe=Listen(name);
            // A sign-out can race with a slow server response or the approval
            // dialog. Release the pipe immediately for a different sign-in.
            using var registration=cancel.Register(pipe.Dispose);
            await pipe.WaitForConnectionAsync(cancel).ConfigureAwait(false);
            try
            {
                var caller=LocalDesktop(pipe.SafePipeHandle,session);
                if(caller==null) continue;
                using var deadline=CancellationTokenSource.CreateLinkedTokenSource(cancel);
                deadline.CancelAfter(TimeSpan.FromSeconds(5));
                var bytes=await ReadFrame(pipe,deadline.Token).ConfigureAwait(false);
                var connect=Browser.Parse(bytes)==new Request("connect");
                using var image=connect
                    ? new FileStream(caller.Value.Image,FileMode.Open,FileAccess.Read,FileShare.Read)
                    : null;
                bool Consent()
                {
                    var answer=MessageBox.Show(
                        "Let this PC’s installed Companion show the Vault files, items, properties, relationships and BOMs you can view?\n\n"+
                        "Access ends when you sign out of Vault or close Companion. Files cannot be downloaded or edited from this view.",
                        "View Vault files in UTEM Companion",MessageBoxButtons.YesNo,MessageBoxIcon.Question,
                        MessageBoxDefaultButton.Button2,MessageBoxOptions.DefaultDesktopOnly);
                    return answer==DialogResult.Yes && !cancel.IsCancellationRequested &&
                        caller==LocalDesktop(pipe.SafePipeHandle,session);
                }
                // Validate the same pinned signer before binding an SDK connection.
                var reply=connect && !SignedPair(caller.Value.Image)
                    ? new Reply("unverified")
                    : reader.Read(bytes,caller.Value,Consent,cancel);
                cancel.ThrowIfCancellationRequested();
                using var output=CancellationTokenSource.CreateLinkedTokenSource(cancel);
                output.CancelAfter(TimeSpan.FromSeconds(5));
                await WriteFrame(pipe,reply,output.Token).ConfigureAwait(false);
                // Keep the server endpoint open until the bounded reader has drained its response.
                await pipe.ReadAsync(new byte[1],output.Token).ConfigureAwait(false);
            }
            catch(Exception) when (!cancel.IsCancellationRequested) { /* Reject this connection only. */ }
        }
    }

#endif
    internal static async Task<byte[]> ReadFrame(Stream input,CancellationToken cancel)
    {
        byte[] header=new byte[4];
        await input.ReadExactlyAsync(header,cancel).ConfigureAwait(false);
        var count=BinaryPrimitives.ReadInt32LittleEndian(header);
        if(count is <1 or >Browser.MaxRequest) throw new InvalidDataException();
        var bytes=new byte[count];
        await input.ReadExactlyAsync(bytes,cancel).ConfigureAwait(false);
        return bytes;
    }

    internal static async Task WriteFrame(Stream pipe,Reply reply,CancellationToken cancel)
    {
        var data=JsonSerializer.SerializeToUtf8Bytes(reply,Browser.Json);
        if(data.Length>Browser.MaxReply) data=JsonSerializer.SerializeToUtf8Bytes(new Reply("large"),Browser.Json);
        var header=new byte[4];
        BinaryPrimitives.WriteInt32LittleEndian(header,data.Length);
        await pipe.WriteAsync(header,cancel).ConfigureAwait(false);
        await pipe.WriteAsync(data,cancel).ConfigureAwait(false);
    }
}
