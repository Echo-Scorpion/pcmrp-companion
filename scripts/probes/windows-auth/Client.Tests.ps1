# Test credential/TLS routing policy with an instrumented request; no credentials or network calls.
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Test-FromLaptop.ps1'),[ref]$tokens,[ref]$errors)
foreach ($function in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) {
    . ([scriptblock]::Create($function.Extent.Text))
}
$proofProfile=Get-ProofProfile 'Identity'
Add-Type @'
using System;
using System.Collections.Generic;
using System.Runtime.CompilerServices;
public sealed class ProofRequestFixture {
    readonly Dictionary<int,object> options = new Dictionary<int,object>();
    public readonly Dictionary<string,string> Headers = new Dictionary<string,string>();
    public int Proxy = -1, Logon = -1;
    public bool Closed, FailSend;
    public string Url, Method, SentBody;
    public object SentPayload;
    public int Status { get { return 200; } }
    public string ResponseText { get { return "fixture"; } }
    [IndexerName("Option")]
    public object this[int index] { get { return options[index]; } set { options[index] = value; } }
    public void SetTimeouts(int a,int b,int c,int d) {}
    public void SetProxy(int mode) { Proxy=mode; }
    public void Open(string method,string url,bool asynchronous) { Method=method; Url=url; }
    public void SetAutoLogonPolicy(int policy) { Logon=policy; }
    public void SetRequestHeader(string name,string value) { Headers[name]=value; }
    public void Send(object body) {
        if (FailSend) throw new InvalidOperationException("send failed");
        if (Proxy!=1 || (bool)options[6] || (int)options[4]!=0 || !(bool)options[18])
            throw new InvalidOperationException("unsafe credential routing or TLS policy");
        SentPayload=body;
        SentBody=body is byte[] ? System.Text.Encoding.UTF8.GetString((byte[])body) : (string)body;
    }
}
'@

Describe 'Laptop Windows credential request boundary' {
    BeforeEach {
        $state=[pscustomobject]@{endpoint='https://192.0.2.1:18443'}
        $script:request=[ProofRequestFixture]::new()
        Mock New-ProofRequest { $script:request }
        Mock Close-ProofRequest { $Request.Closed=$true }
    }
    It 'uses direct validated TLS to the enrolled endpoint for personal sign-in' {
        $result=Invoke-ProofRequest '/whoami' $true
        $result.status | Should Be 200
        $script:request.Url | Should Be 'https://192.0.2.1:18443/whoami'
        $script:request.Logon | Should Be 0
        $script:request.Closed | Should Be $true
    }
    It 'disables automatic credentials for the anonymous control' {
        $null=Invoke-ProofRequest '/whoami' $false
        $script:request.Logon | Should Be 2
        $script:request.Headers.ContainsKey('Authorization') | Should Be $false
    }
    It 'releases the request after a failed send' {
        $script:request.FailSend=$true
        { Invoke-ProofRequest '/whoami' $true } | Should Throw 'send failed'
        $script:request.Closed | Should Be $true
    }
    It 'sends only the caller fixture body and required native marker' {
        $null=Invoke-ProofRequest '/echo' $true 'POST' '{"synthetic":true}'
        $script:request.SentBody | Should Be '{"synthetic":true}'
        $script:request.Headers['X-PCMRP-Probe'] | Should Be '1'
        $script:request.Headers['Content-Type'] | Should Be 'application/json'
    }
    It 'sends UTF-8 bytes so COM cannot rewrite the JSON media type' {
        $body = '{"synthetic":"caf' + [char]0xE9 + '"}'
        $null = Invoke-ProofRequest '/echo' $true 'POST' $body
        ($script:request.SentPayload -is [byte[]]) | Should Be $true
        $script:request.SentBody | Should Be $body
        [BitConverter]::ToString($script:request.SentPayload) | Should Be '7B-22-73-79-6E-74-68-65-74-69-63-22-3A-22-63-61-66-C3-A9-22-7D'
    }
}

Describe 'Laptop enrollment across app-data views' {
    It 'keeps the same enrollment path in packaged and ordinary processes' {
        $assignment = $ast.Find({ param($node)
            $node -is [Management.Automation.Language.AssignmentStatementAst] -and $node.Left.Extent.Text -eq '$root'
        }, $true)
        $previousLocalAppData = $env:LOCALAPPDATA
        try {
            $env:LOCALAPPDATA = Join-Path $TestDrive 'ordinary-app-data'
            . ([scriptblock]::Create($assignment.Extent.Text))
            $ordinaryRoot = $root
            $env:LOCALAPPDATA = Join-Path $TestDrive 'packaged-app-data'
            . ([scriptblock]::Create($assignment.Extent.Text))
            $root | Should Be $ordinaryRoot
            $root | Should Be (Join-Path ([Environment]::GetFolderPath('UserProfile')) '.pcmrp-companion\IdentityProof')
        } finally { $env:LOCALAPPDATA = $previousLocalAppData }
    }
}

Describe 'Restore the same owned laptop trust' {
    BeforeEach {
        $proofProfile=Get-ProofProfile 'Identity'
        $bytes=[byte[]]@(1,2,3)
        $sha=[Security.Cryptography.SHA256]::Create()
        try { $fingerprint=[BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','') } finally { $sha.Dispose() }
        $state=[pscustomobject]@{added=$true; thumbprint=('A'*40); sha256=$fingerprint}
        $script:certificate=[pscustomobject]@{RawData=$bytes; Thumbprint=$state.thumbprint; HasPrivateKey=$false; Subject='CN=PCMRP isolated identity proof'; Issuer='CN=PCMRP isolated identity proof'; NotBefore=(Get-Date).AddDays(-1); NotAfter=(Get-Date).AddDays(10)}
        $script:present=$false
        Mock Test-Path { $script:present }
        Mock Get-Item { if (-not $script:present) { throw 'certificate absent' }; $script:certificate }
        Mock Add-ProofTrust { $script:present=$true }
    }
    It 'restores a missing owned certificate and retains removal ownership' {
        Restore-ProofTrust $script:certificate
        $state.added | Should Be $true
        Assert-MockCalled Add-ProofTrust -Scope It -Exactly 1
    }
    It 'does not add an already matching certificate again' {
        $script:present=$true
        Restore-ProofTrust $script:certificate
        Assert-MockCalled Add-ProofTrust -Scope It -Exactly 0
    }
    It 'refuses a certificate the proof did not originally add' {
        $state.added=$false
        { Restore-ProofTrust $script:certificate } | Should Throw 'same owned'
        Assert-MockCalled Add-ProofTrust -Scope It -Exactly 0
    }
    It 'refuses changed certificate bytes even with a matching thumbprint field' {
        $script:certificate.RawData=[byte[]]@(4,5,6)
        { Restore-ProofTrust $script:certificate } | Should Throw 'differs from the retained enrollment'
        Assert-MockCalled Add-ProofTrust -Scope It -Exactly 0
    }
    It 'refuses expired and private-key certificates' {
        $script:certificate.NotAfter=(Get-Date).AddDays(-1)
        { Restore-ProofTrust $script:certificate } | Should Throw
        $script:certificate.NotAfter=(Get-Date).AddDays(10)
        $script:certificate.HasPrivateKey=$true
        { Restore-ProofTrust $script:certificate } | Should Throw
        Assert-MockCalled Add-ProofTrust -Scope It -Exactly 0
    }
    It 'does not claim success when the certificate add does not persist' {
        Mock Add-ProofTrust { }
        { Restore-ProofTrust $script:certificate } | Should Throw 'certificate absent'
    }
    It 'rejects the old identity certificate in the bridge enrollment' {
        $proofProfile=Get-ProofProfile 'PythonBridge'
        { Restore-ProofTrust $script:certificate } | Should Throw 'same owned'
        Assert-MockCalled Add-ProofTrust -Scope It -Exactly 0
    }
    It 'removes only owned unchanged bytes and verifies absence' {
        $script:present=$true
        Mock Remove-Item { $script:present=$false }
        (Remove-ProofTrust).temporaryProofTrustRemoved | Should Be $true
        Assert-MockCalled Remove-Item -Scope It -Exactly 1 -ParameterFilter { $LiteralPath -eq ('Cert:\CurrentUser\Root\' + ('A'*40)) }
    }
    It 'accepts already absent owned trust without deleting anything' {
        Mock Remove-Item { throw 'must not delete' }
        (Remove-ProofTrust).temporaryProofTrustRemoved | Should Be $true
        Assert-MockCalled Remove-Item -Scope It -Exactly 0
    }
    It 'preserves preexisting trust' {
        $state.added=$false
        $script:present=$true
        Mock Remove-Item { throw 'must not delete' }
        (Remove-ProofTrust).preexistingTrustPreserved | Should Be $true
        Assert-MockCalled Remove-Item -Scope It -Exactly 0
    }
    It 'refuses changed trust and does not claim removal that failed to persist' {
        $script:present=$true
        Mock Remove-Item { }
        { Remove-ProofTrust } | Should Throw 'remains unverified'
        $script:certificate.RawData=[byte[]]@(4,5,6)
        { Remove-ProofTrust } | Should Throw 'changed certificate'
    }
}

Describe 'Retained laptop enrollment ownership' {
    BeforeEach {
        $identity=[pscustomobject]@{User=[Security.Principal.SecurityIdentifier]::new('S-1-5-21-1-2-3-1001')}
        $script:acl=[Security.AccessControl.DirectorySecurity]::new()
        $script:acl.SetOwner($identity.User)
        Mock Get-Item { [pscustomobject]@{Attributes=[IO.FileAttributes]::Directory} }
        Mock Get-Acl { $script:acl }
    }
    It 'accepts this user and rejects another owner' {
        { Assert-EnrollmentOwnership 'fixture' } | Should Not Throw
        $script:acl.SetOwner([Security.Principal.SecurityIdentifier]::new('S-1-5-21-1-2-3-1002'))
        { Assert-EnrollmentOwnership 'fixture' } | Should Throw 'unexpected owner'
    }
    It 'rejects access granted to another user and reparse paths' {
        $script:acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.SecurityIdentifier]::new('S-1-5-21-1-2-3-1002'),'Modify','Allow'))
        { Assert-EnrollmentOwnership 'fixture' } | Should Throw 'another identity'
        Mock Get-Item { [pscustomobject]@{Attributes=[IO.FileAttributes]::ReparsePoint} }
        { Assert-EnrollmentOwnership 'fixture' } | Should Throw 'reparse point'
    }
}

Add-Type @'
public sealed class ProofNativeProcessFixture : System.IDisposable {
    public readonly System.Diagnostics.ProcessStartInfo StartInfo = new System.Diagnostics.ProcessStartInfo();
    public System.IO.StringReader StandardOutput = new System.IO.StringReader("{\"anonymousRejected\":true,\"personalIdentityMatched\":true,\"forgedIdentityIgnored\":true,\"incrementalEventsPassed\":true,\"concurrentEchoPassed\":true}");
    public System.IO.StringReader StandardError = new System.IO.StringReader("fixture failure");
    public bool Timeout, Started, Killed, Disposed;
    public int ExitCode;
    public bool Start() { Started=true; return true; }
    public bool WaitForExit(int timeout) { return !Timeout || Killed; }
    public void Kill() { Killed=true; }
    public void Dispose() { Disposed=true; }
}
'@

Describe 'Bounded native proof launcher' {
    BeforeEach {
        $proofProfile=Get-ProofProfile 'Identity'
        $script:native=[ProofNativeProcessFixture]::new()
        $nativeFile=Join-Path $TestDrive 'fixture.exe'
        [IO.File]::WriteAllBytes($nativeFile,[byte[]]@(1,2,3))
        $nativeHash=(Get-FileHash -LiteralPath $nativeFile -Algorithm SHA256).Hash
        Mock New-NativeProofProcess { $script:native }
    }
    It 'uses only the fixed enrolled mode and verified executable without a visible window' {
        $result=Invoke-NativeProof $nativeFile $nativeHash | ConvertFrom-Json
        $result.incrementalEventsPassed | Should Be $true
        $script:native.StartInfo.Arguments | Should Be '--enrolled-proof'
        $script:native.StartInfo.UseShellExecute | Should Be $false
        $script:native.StartInfo.CreateNoWindow | Should Be $true
        $script:native.Disposed | Should Be $true
    }
    It 'refuses changed executable bytes before launching' {
        { Invoke-NativeProof $nativeFile ('A'*64) } | Should Throw 'differs from the reviewed package'
        Assert-MockCalled New-NativeProofProcess -Scope It -Exactly 0
    }
    It 'kills only its owned child after the process deadline' {
        $script:native.Timeout=$true
        { Invoke-NativeProof $nativeFile $nativeHash } | Should Throw '30-second process deadline'
        $script:native.Killed | Should Be $true
        $script:native.Disposed | Should Be $true
    }
    It 'propagates failed or incomplete results instead of reporting success' {
        $script:native.ExitCode=1
        { Invoke-NativeProof $nativeFile $nativeHash } | Should Throw 'fixture failure'
        $script:native.ExitCode=0
        $script:native.StandardOutput=[IO.StringReader]::new('{"anonymousRejected":true}')
        { Invoke-NativeProof $nativeFile $nativeHash } | Should Throw
    }
    It 'uses the separate bridge mode and requires its receipt' {
        $proofProfile=Get-ProofProfile 'PythonBridge'
        $script:native.StandardOutput=[IO.StringReader]::new('{"proof":"PythonBridge","anonymousRejected":true,"personalIdentityMatched":true,"forgedIdentityIgnored":true,"incrementalEventsPassed":true,"concurrentEchoPassed":true}')
        $result=Invoke-NativeProof $nativeFile $nativeHash | ConvertFrom-Json
        $result.proof | Should Be 'PythonBridge'
        $script:native.StartInfo.Arguments | Should Be '--bridge-proof'
        $result.proof='Identity'
        { Assert-NativeProofReceipt $result } | Should Throw 'another proof'
    }
    It 'refuses truthy strings in success fields' {
        $result=$script:native.StandardOutput.ReadToEnd() | ConvertFrom-Json
        $result.forgedIdentityIgnored='false'
        { Assert-NativeProofReceipt $result } | Should Throw 'incomplete'
    }
}
