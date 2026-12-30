$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Net.Http
. (Join-Path $PSScriptRoot 'ReleaseFeedTls.ps1')
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
Describe 'Release feed HTTPS trust' {
    BeforeAll {
        $rsa=[Security.Cryptography.RSA]::Create(2048)
        $request=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=localhost',$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
        $cert=$request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddDays(-1),[DateTimeOffset]::UtcNow.AddDays(1))
        $chain=[Security.Cryptography.X509Certificates.X509Chain]::new()
        $chain.ChainPolicy.RevocationMode='NoCheck'
        $null=$chain.Build($cert)
        $handler=[Net.Http.HttpClientHandler]::new()
        Set-CompanionFeedCertificate $handler (Get-CompanionCertificatePin $cert)
        $callback=$handler.ServerCertificateCustomValidationCallback
    }
    AfterAll { $handler.Dispose(); $chain.Dispose(); $cert.Dispose(); $rsa.Dispose() }
    It 'allows the enrolled private HTTPS leaf on a workstation that has never trusted it' {
        $chain.ChainStatus[0].Status.ToString() | Should Be 'UntrustedRoot'
        $callback.Invoke($null,$cert,$chain,'RemoteCertificateChainErrors') | Should Be $true
    }
    It 'rejects a wrong name, absent certificate or different untrusted certificate' {
        $callback.Invoke($null,$cert,$chain,'RemoteCertificateNameMismatch, RemoteCertificateChainErrors') | Should Be $false
        $callback.Invoke($null,$null,$chain,'RemoteCertificateNotAvailable') | Should Be $false
        $other=[CompanionRelease.FeedTls]::ForPin('0'*64)
        $other.Invoke($null,$cert,$chain,'RemoteCertificateChainErrors') | Should Be $false
    }
    It 'preserves ordinary Windows HTTPS verification and leaves the global store alone' {
        $callback.Invoke($null,$cert,$chain,'None') | Should Be $true
        $plain=[Net.Http.HttpClientHandler]::new()
        try {
            Set-CompanionFeedCertificate $plain ''
            $plain.ServerCertificateCustomValidationCallback | Should BeNullOrEmpty
        } finally { $plain.Dispose() }
    }
}
