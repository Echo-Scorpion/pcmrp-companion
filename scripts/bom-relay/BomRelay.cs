// The data-host service accepts a single framed native BOM command per mutual-TLS connection.
using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Net;
using System.Net.Security;
using System.Net.Sockets;
using System.Security.Authentication;
using System.Security.Cryptography;
using System.Security.Cryptography.X509Certificates;
using System.Security.Principal;
using System.ServiceProcess;
using System.Text;
using System.Threading;
using System.Threading.Tasks;
using System.Web.Script.Serialization;
using Companion.BomWriter;

namespace Companion.BomRelay
{
    sealed class DataHost : IDisposable
    {
        const int Limit = 4 * 1024 * 1024;
        readonly string root, clientPin;
        readonly TcpListener listener;
        readonly X509Certificate2 server;
        readonly SemaphoreSlim capacity = new SemaphoreSlim(4);
        readonly Task loop;
        volatile bool stopping;

        static string Digest(byte[] data)
        {
            using (var sha = SHA256.Create()) return BitConverter.ToString(sha.ComputeHash(data)).Replace("-", "");
        }
        static Dictionary<string, object> Config(string path)
        {
            using (var f = FileGuards.ReadSingleFile(path))
            using (var r = new StreamReader(f, new UTF8Encoding(false, true)))
            {
                if (f.Length > 8192) throw new InvalidDataException();
                return new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(r.ReadToEnd());
            }
        }
        static bool ValidLeaf(X509Certificate2 cert, string pin, string usage)
        {
            if (cert == null || Digest(cert.RawData) != pin || DateTime.Now < cert.NotBefore || DateTime.Now >= cert.NotAfter)
                return false;
            return cert.Extensions.OfType<X509EnhancedKeyUsageExtension>()
                .Any(ext => ext.EnhancedKeyUsages.Cast<Oid>().Any(id => id.Value == usage));
        }
        public DataHost(bool fixture)
        {
            string binary = AppDomain.CurrentDomain.BaseDirectory.TrimEnd('\\');
            root = FileGuards.SafePath(Path.GetDirectoryName(binary));
            if (!Path.GetFileName(binary).Equals("bom-writer", StringComparison.OrdinalIgnoreCase))
                throw new InvalidDataException();
            if (fixture)
            {
                string run = Path.GetDirectoryName(root);
                Guid id;
                string runs = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),
                    @"PCMRPCompanion\Rehearsals\engineering-bom-970p\direct-writer-qualification\runs");
                if (Path.GetFileName(root) != "backend" || !Guid.TryParseExact(Path.GetFileName(run), "N", out id)
                    || !String.Equals(runs, Path.GetDirectoryName(run), StringComparison.OrdinalIgnoreCase))
                    throw new InvalidDataException("Detached company required");
            }
            else
            {
                string expected = Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.CommonApplicationData),
                    @"PCMRPCompanionService\backend");
                var sid = (SecurityIdentifier)new NTAccount(@"NT SERVICE\PCMRPCompanionBomRelease").Translate(typeof(SecurityIdentifier));
                using (var identity = WindowsIdentity.GetCurrent())
                    if (!identity.User.Equals(sid) || !root.Equals(expected, StringComparison.OrdinalIgnoreCase))
                        throw new InvalidDataException("Unenrolled data host");
            }
            var settings = Config(Path.Combine(root, "bom-relay.json"));
            if (settings.Count != 5 || (string)settings["schema"] != "companion-bom-relay-1") throw new InvalidDataException();
            var ip = IPAddress.Parse((string)settings["bind_address"]);
            if (fixture && !IPAddress.IsLoopback(ip)) throw new InvalidDataException();
            clientPin = (string)settings["client_certificate_sha256"];
            if (!System.Text.RegularExpressions.Regex.IsMatch(clientPin, @"\A[A-F0-9]{64}\z")) throw new InvalidDataException();
            string serverPin = (string)settings["server_certificate_sha256"];
            if (fixture)
            {
                // A disposable loopback service does not need to enroll a Windows certificate.
                using (var f = FileGuards.ReadSingleFile(Path.Combine(root, "detached-relay.pfx")))
                {
                    if (f.Length > 32768) throw new InvalidDataException();
                    server = new X509Certificate2(Exactly(f, (int)f.Length), String.Empty, X509KeyStorageFlags.UserKeySet);
                    if (!ValidLeaf(server, serverPin, "1.3.6.1.5.5.7.3.1")) throw new InvalidDataException();
                }
            }
            else
            {
                var store = new X509Store(StoreName.My, StoreLocation.LocalMachine);
                store.Open(OpenFlags.OpenExistingOnly | OpenFlags.ReadOnly);
                try
                {
                    server = store.Certificates.Cast<X509Certificate2>().Single(c => c.HasPrivateKey &&
                        ValidLeaf(c, serverPin, "1.3.6.1.5.5.7.3.1"));
                }
                finally { store.Close(); }
            }
            listener = new TcpListener(ip, (int)settings["port"]);
            listener.Server.ExclusiveAddressUse = true;
            listener.Start(8);
            loop = Task.Run((Action)Listen);
        }
        void Listen()
        {
            while (!stopping)
            {
                TcpClient client;
                try { client = listener.AcceptTcpClient(); }
                catch (SocketException) { if (stopping) return; throw; }
                catch (InvalidOperationException) { if (stopping) return; throw; }
                if (!capacity.Wait(0)) { client.Close(); continue; }
                Task.Run(() => {
                    try { using (client) Serve(client); }
                    // Abort only this connection. A client must reconcile an interrupted native result.
                    catch (Exception e) { Trace.TraceWarning("BOM relay request ended: {0}", e.GetType().Name); }
                    finally { capacity.Release(); }
                });
            }
        }
        static byte[] Exactly(Stream stream, int count)
        {
            if (count <= 0 || count > Limit) throw new InvalidDataException();
            var bytes = new byte[count];
            for (int i = 0; i < count;)
            {
                int read = stream.Read(bytes, i, count - i);
                if (read == 0) throw new EndOfStreamException();
                i += read;
            }
            return bytes;
        }
        void Serve(TcpClient client)
        {
            using (var deadline = new Timer(_ => client.Close(), null, 115000, Timeout.Infinite))
            using (var stream = client.GetStream())
            using (var tls = new SslStream(stream, false, (s, cert, chain, errors) => {
                if (cert == null) return false;
                var leaf = new X509Certificate2(cert);
                try { return ValidLeaf(leaf, clientPin, "1.3.6.1.5.5.7.3.2"); }
                finally { leaf.Reset(); }
            }))
            {
                stream.ReadTimeout = 8000; stream.WriteTimeout = 8000;
                tls.AuthenticateAsServer(server, true, SslProtocols.Tls12, false);
                if (!tls.IsMutuallyAuthenticated) throw new AuthenticationException();
                int size = IPAddress.NetworkToHostOrder(BitConverter.ToInt32(Exactly(tls, 4), 0));
                byte[] request = Exactly(tls, size);
                byte[] result = Invoke(request);
                byte[] length = BitConverter.GetBytes(IPAddress.HostToNetworkOrder(result.Length));
                tls.Write(length, 0, length.Length);
                tls.Write(result, 0, result.Length);
                tls.Flush();
            }
        }
        byte[] Invoke(byte[] request)
        {
            var enrollment = Config(Path.Combine(root, "bom-release-production.json"));
            string exe = Path.Combine(root, @"bom-writer\Pcmrp.BomWriter.exe");
            using (var image = FileGuards.ReadSingleFile(exe))
            using (var sha = SHA256.Create())
            {
                string hash = BitConverter.ToString(sha.ComputeHash(image)).Replace("-", "");
                if (hash != (string)enrollment["writer_sha256"]) throw new InvalidDataException();
                var start = new ProcessStartInfo(exe, "--production-existing") {
                    WorkingDirectory = Path.GetDirectoryName(exe), UseShellExecute = false, CreateNoWindow = true,
                    RedirectStandardInput = true, RedirectStandardOutput = true
                };
                using (var p = Process.Start(start))
                using (var deadline = new Timer(_ => { try { p.Kill(); } catch (InvalidOperationException) { } }, null, 90000, Timeout.Infinite))
                {
                    p.StandardInput.BaseStream.Write(request, 0, request.Length);
                    p.StandardInput.Close();
                    using (var bytes = new MemoryStream())
                    {
                        byte[] chunk = new byte[16384];
                        int n;
                        while ((n = p.StandardOutput.BaseStream.Read(chunk, 0, chunk.Length)) > 0)
                        {
                            if (bytes.Length + n > Limit) throw new InvalidDataException();
                            bytes.Write(chunk, 0, n);
                        }
                        if (!p.WaitForExit(5000) || p.ExitCode != 0 || bytes.Length == 0) throw new IOException();
                        return bytes.ToArray();
                    }
                }
            }
        }
        public void Dispose()
        {
            stopping = true;
            listener.Stop();
            try { loop.Wait(); }
            finally
            {
                // Allow an admitted transaction to finish even if the listener failed.
                for (int i = 0; i < 4; i++) capacity.Wait();
                server.Reset();
                capacity.Dispose();
            }
        }
    }
    sealed class RelayService : ServiceBase
    {
        DataHost host;
        protected override void OnStart(string[] args) { if (args.Length != 0) throw new ArgumentException(); host = new DataHost(false); }
        protected override void OnStop() { RequestAdditionalTime(120000); host.Dispose(); }
        static int Main(string[] args)
        {
            if (args.Length == 1 && args[0] == "--detached")
            {
                using (new DataHost(true)) { Console.WriteLine("ready"); Console.ReadLine(); }
                return 0;
            }
            if (args.Length != 0) return 2;
            Run(new RelayService { ServiceName = "PCMRPCompanionBomRelease" });
            return 0;
        }
    }
}
