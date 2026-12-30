using System.Reflection;
using System.Runtime.CompilerServices;
using Autodesk.DataManagement.Client.Framework.Vault.Currency.Connections;
using Autodesk.DataManagement.Client.Framework.Vault.Forms.Settings;
using VaultForms=Autodesk.DataManagement.Client.Framework.Vault.Forms.Library;
using VaultSdk=Autodesk.DataManagement.Client.Framework.Vault.Library;

namespace Companion.Vault;

internal sealed class SignIn:IDisposable
{
    Connection? owned;
    static LoginSettings Settings()=>new(){
        AutoLoginMode=LoginSettings.AutoLoginModeValues.None,
        AllowAnonymousLogin=false,
        Caption="View Vault files and items in UTEM Companion",
        PersistenceKey="UTEM.Companion.Vault.Reader"
    };

    // Settings alone do not load the transport used by the Autodesk sign-in dialog.
    // Resolve its own reference in this published process, without opening a session.
    [MethodImpl(MethodImplOptions.NoInlining)]
    internal static bool Available()
    {
        if(Settings() is not {AllowAnonymousLogin:false,AutoLoginMode:LoginSettings.AutoLoginModeValues.None} ||
           typeof(VaultForms).Assembly.GetName().Name!="Autodesk.DataManagement.Client.Framework.Vault.Forms")
            return false;
        var transport=Assembly.Load("System.ServiceModel.Primitives");
        var pool=transport.GetReferencedAssemblies().Single(n=>n.Name=="Microsoft.Extensions.ObjectPool");
        return Assembly.Load(pool).GetType("Microsoft.Extensions.ObjectPool.ObjectPoolProvider")!=null;
    }

    internal IReadLibrary? Open()
    {
        VaultForms.Initialize();
        owned=VaultForms.Login(Settings());
        if(owned==null) return null;
        if(!owned.IsConnected || owned.IsAnonymousConnection || owned.IsServerOnlyConnection ||
           owned.UserID<=0 || string.IsNullOrWhiteSpace(owned.UserName)) throw new InvalidOperationException();
        return new AutodeskLibrary(owned,owned.WebServiceManager.GetSyncedClone());
    }

    public void Dispose()
    {
        var connection=owned;
        owned=null;
        if(connection!=null)
            try { VaultSdk.ConnectionManager.LogOut(connection); } catch(Exception) { }
    }
}
