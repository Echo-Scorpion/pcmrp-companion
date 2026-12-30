using System;
using System.Collections.Generic;
using System.IO;
using System.Security.Cryptography;
using System.Web.Script.Serialization;
using System.Threading;
using System.Threading.Tasks;
using Pcmrp.BridgeSigning;

namespace Pcmrp.BridgeProof
{
    // Local cross-language vectors only: never package this CLI as the IIS handler.
    internal static class SignerFixture
    {
        private static int Main(string[] args)
        {
            try
            {
                bool pilot = args.Length == 3 && args[2] == "pilot";
                bool service = args.Length == 3 && args[2] == "service";
                if (args.Length != 2 && !pilot && !service) throw new ArgumentException("Expected synthetic key and request files.");
                if (new FileInfo(args[0]).Length > 8192 || new FileInfo(args[1]).Length > (service ? 384 * 1024 : 8192))
                    throw new ArgumentException("Fixture input too large.");
                var request = new JavaScriptSerializer().Deserialize<Dictionary<string, string>>(File.ReadAllText(args[1]));
                using (var key = new RSACryptoServiceProvider(new CspParameters { Flags = CspProviderFlags.CreateEphemeralKey | CspProviderFlags.NoPrompt }))
                {
                    key.PersistKeyInCsp = false;
                    key.FromXmlString(File.ReadAllText(args[0]));
                    var body = Convert.FromBase64String(request["body"]);
                    if (pilot || service)
                    {
                        ApiRequest bound = service
                            ? (ApiRequest)new Pcmrp.CompanionBridge.ServiceRequest(request["method"], request["path"], body,
                                request["content_type"], request["contract"], request["cursor"], request["command_id"])
                            : new Pcmrp.PolicyBridge.PilotRequest(request["method"], request["path"], body,
                                request["content_type"], request["contract"], request["cursor"], request["command_id"]);
                        var pilotAssertion = bound.Sign(key, request["audience"], request["sid"]);
                        if (request.ContainsKey("endpoint"))
                        {
                            using (var transport = new BackendTransport(request["endpoint"], request["certificate_sha256"]))
                            using (var output = Console.OpenStandardOutput())
                            {
                                Func<BackendTransport.ResponseHead, CancellationToken, Task> start = async (head, cancellation) => {
                                        var metadata = new JavaScriptSerializer().Serialize(new {
                                            status = head.Status, contentType = head.ContentType, headers = head.Headers
                                        });
                                        var bytes = System.Text.Encoding.UTF8.GetBytes(metadata + "\n");
                                        await output.WriteAsync(bytes, 0, bytes.Length, cancellation);
                                        await output.FlushAsync(cancellation);
                                    };
                                Func<byte[], int, CancellationToken, Task> write = async (bytes, count, cancellation) => {
                                    await output.WriteAsync(bytes, 0, count, cancellation);
                                    await output.FlushAsync(cancellation);
                                };
                                (service ? transport.ForwardService(bound, pilotAssertion, start, write, CancellationToken.None)
                                    : transport.ForwardPilot(bound, pilotAssertion, start, write, CancellationToken.None)).GetAwaiter().GetResult();
                            }
                        }
                        else Console.WriteLine(pilotAssertion);
                        return 0;
                    }
                    var assertion = Signer.Sign(key, request["audience"], request["sid"], request["method"],
                        request["path"], body, request["content_type"], request["probe"]);
                    if (request.ContainsKey("endpoint"))
                    {
                        using (var transport = new BackendTransport(request["endpoint"], request["certificate_sha256"]))
                        using (var output = Console.OpenStandardOutput())
                            transport.Forward(request["method"], request["path"], body, assertion,
                                (status, type, cancellation) => Task.CompletedTask,
                                async (bytes, count, cancellation) => {
                                    await output.WriteAsync(bytes, 0, count, cancellation);
                                    await output.FlushAsync(cancellation);
                                }, CancellationToken.None).GetAwaiter().GetResult();
                    }
                    else Console.WriteLine(assertion);
                }
                return 0;
            }
            catch (Exception)
            {
                // Fixture file paths, private keys and assertion bytes are not diagnostics.
                Console.Error.WriteLine("Synthetic signing fixture rejected its input.");
                return 1;
            }
        }
    }
}
