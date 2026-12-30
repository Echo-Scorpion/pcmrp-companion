using System.IO;
using System.Reflection;
using System.Runtime.Loader;
using System.Runtime.CompilerServices;
using Autodesk.Connectivity.Explorer.Extensibility;
using Autodesk.Connectivity.Extensibility.Framework;
using System.Xml;
using System.Xml.Linq;

if(args.Length is <1 or >2 || !Path.IsPathFullyQualified(args[0]))throw new ArgumentException("Pass the absolute directory built for the Vault extension and optionally a signed desktop.");
var client=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles),@"Autodesk\Vault Client 2027\Explorer");
AssemblyLoadContext.Default.Resolving+=(context,name)=>{
    if(String.IsNullOrWhiteSpace(name.Name) || name.Name!=Path.GetFileName(name.Name))return null;
    string dll=Path.Combine(client,name.Name+".dll");
    return File.Exists(dll)?context.LoadFromAssemblyPath(dll):null;
};
var dll=Path.Combine(args[0],"Companion.Vault.dll");
using var xml=XmlReader.Create(Path.Combine(args[0],"Companion.Vault.vcet.config"),new XmlReaderSettings{
    DtdProcessing=DtdProcessing.Prohibit,XmlResolver=null,MaxCharactersInDocument=8192
});
var manifest=XDocument.Load(xml).Descendants("extension").Single();
var instance=LoadWithVault(args[0]);
var assembly=AssemblyLoadContext.Default.LoadFromAssemblyPath(dll);
var contract=Type.GetType((string)manifest.Attribute("interface")!,true)!;
var extension=Type.GetType((string)manifest.Attribute("type")!,true)!;
if(!contract.IsAssignableFrom(extension) || extension.Assembly!=assembly)throw new InvalidDataException("Unrecognized Vault add-in binding");
if(!assembly.GetCustomAttributesData().Any(a=>a.AttributeType.Name=="ApiVersionAttribute"&&a.ConstructorArguments.Single().Value as string=="20.0"))throw new InvalidDataException("Incorrect Vault 2027 API");
if(instance.GetType().FullName!=extension.FullName)throw new InvalidDataException("Unexpected extension instance");
foreach(var item in new[]{"CommandSites","DetailTabs","DockPanels","CustomEntityHandlers","HiddenCommands"})
{
    var result=(System.Collections.IEnumerable)extension.GetMethod(item)!.Invoke(instance,[])!;
    if(result.Cast<object>().Any())throw new InvalidOperationException("The browser must not modify Vault controls");
}
foreach(var name in new[]{"OnStartup","OnLogOff","OnShutdown"})extension.GetMethod(name)!.Invoke(instance,[null]);
if(Directory.GetFiles(args[0],"Autodesk.*.dll").Length>0)throw new InvalidOperationException("Do not redistribute the installed Autodesk assemblies");
if(args.Length==2) {
    var endpoint=assembly.GetType("Companion.Vault.LocalChannel",true)!;
    foreach(string check in new[]{"DesktopPath","SignedPair"}) {
        var method=endpoint.GetMethod(check,BindingFlags.Static|BindingFlags.NonPublic)!;
        var elapsed=System.Diagnostics.Stopwatch.StartNew();
        if(method.Invoke(null,[args[1]]) is not true)throw new InvalidDataException("Desktop pair rejected at "+check);
        if(check=="SignedPair") {
            Console.WriteLine($"Publisher comparison completed in {elapsed.ElapsedMilliseconds} ms.");
            foreach(var wrong in new[]{Environment.ProcessPath!,Path.Combine(Environment.SystemDirectory,"kernel32.dll"),
                                       Path.Combine(args[0],"Companion.Vault.vcet.config")})
                if(method.Invoke(null,[wrong]) is not false)
                    throw new InvalidDataException("Unsigned or different-publisher input was accepted.");
            // Exercise integrity independently of signer identity. This disposable
            // byte-for-byte copy is never loaded as an assembly or executed.
            var sample = Path.GetTempFileName();
            try {
                var bytes = File.ReadAllBytes(assembly.Location);
                File.WriteAllBytes(sample,bytes);
                if(method.Invoke(null,[sample]) is not true)
                    throw new InvalidDataException("A signed control failed the publisher check.");
                bytes[64] ^= 1;
                File.WriteAllBytes(sample,bytes);
                if(method.Invoke(null,[sample]) is not false)
                    throw new InvalidDataException("Modified test input retained approval.");
            }
            finally { File.Delete(sample); }
        }
    }
    Console.WriteLine("The extension accepted the desktop installation path and matching Authenticode publisher.");
}
Console.WriteLine("Vault 2027 SDK resolved the manifest, type, interface, API version, controls and lifecycle. No login or metadata requested.");

// Reflection alone loads an assembly even when Vault rejects its registration.
// Resolve the installed SDK above before JIT compilation of this method.
[MethodImpl(MethodImplOptions.NoInlining)]
static object LoadWithVault(string root)
{
    if (Directory.EnumerateFiles(root, "*.vcet.config").Count()!=1)
        throw new InvalidDataException("Expected one staged add-in registration.");
    var loader=new ExtensionLoader();
    loader.SetExtensionFolders([new ExtensionFolder(root,ExtensionFolder.SearchTypeEnum.CurrentOnly,false)]);
    if(loader.GetExtensionFolders().Count!=1 || loader.GetExtensionFolders().Single().Path!=root)
        throw new InvalidDataException("Check only the supplied extension folder.");
    var item=loader.LoadExtensions<IExplorerExtension>().Single();
    if(item.ExtensionAssembly.LoadFailureEx is Exception error)
        throw new InvalidDataException("Vault rejected the add-in registration.",error);
    if(item.ExtensionAssembly.ExtensionId!=Guid.Parse("04523DA7-2E6A-4713-A881-6137A9A638FA"))
        throw new InvalidDataException("Unexpected add-in identity.");
    return item.NewInstance([]) ?? throw new InvalidDataException("Vault could not create the registered extension.");
}
