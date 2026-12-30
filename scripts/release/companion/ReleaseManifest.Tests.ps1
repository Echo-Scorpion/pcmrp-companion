$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'ReleaseManifest.ps1')
Add-Type -AssemblyName System.Security
function New-TestEnvelope($Body, $Certificate) {
    $bytes=[Text.Encoding]::UTF8.GetBytes(($Body|ConvertTo-Json -Compress))
    $cms=[Security.Cryptography.Pkcs.SignedCms]::new([Security.Cryptography.Pkcs.ContentInfo]::new($bytes))
    $signer=[Security.Cryptography.Pkcs.CmsSigner]::new($Certificate)
    $signer.DigestAlgorithm=[Security.Cryptography.Oid]::new('2.16.840.1.101.3.4.2.1')
    $signer.IncludeOption='EndCertOnly'
    $cms.ComputeSignature($signer,$true)
    return (@{signedRelease=[Convert]::ToBase64String($cms.Encode())}|ConvertTo-Json -Compress)
}
Describe 'Signed Companion releases' {
    BeforeAll {
        $rsa=[Security.Cryptography.RSA]::Create(2048)
        $request=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Fixture only',$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
        $cert=$request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddDays(-1),[DateTimeOffset]::UtcNow.AddDays(1))
        $pin=Get-CompanionCertificatePin $cert
    }
    BeforeEach {
        $body=[ordered]@{schema='pcmrp-companion-windows-x64-1';channel='candidate';version='1.2.3';installerBytes=6;installerSha256='A'*64;executableSha256='B'*64;backendSha256='C'*64;backendManifestSha256='D'*64}
    }
    AfterAll { $cert.Dispose(); $rsa.Dispose() }
    It 'accepts only the selected product, publisher and channel' {
        $envelope=New-TestEnvelope $body $cert
        (Read-CompanionSignedRelease $envelope $pin 'candidate').version | Should Be '1.2.3'
        { Read-CompanionSignedRelease $envelope ('0'*64) 'candidate' } | Should Throw
        { Read-CompanionSignedRelease $envelope $pin 'stable' } | Should Throw
        $body.schema='legacy-book-builder'
        { Read-CompanionSignedRelease (New-TestEnvelope $body $cert) $pin 'candidate' } | Should Throw
    }
    It 'authenticates a workstation connection without accepting it as an application release' {
        $connection=@{schema='pcmrp-companion-workstation-enrollment-1';connectionSha256='A'*64}
        $envelope=New-TestEnvelope $connection $cert
        (Read-CompanionSignedPayload $envelope $pin).connectionSha256 | Should BeExactly $connection.connectionSha256
        { Read-CompanionSignedRelease $envelope $pin 'candidate' } | Should Throw
        { Read-CompanionSignedPayload $envelope ('0'*64) } | Should Throw
    }
    It 'refuses a changed signed message and an invalid version or byte count' {
        $envelope=New-TestEnvelope $body $cert
        $data=[Convert]::FromBase64String(($envelope|ConvertFrom-Json).signedRelease)
        $index=[Text.Encoding]::ASCII.GetString($data).IndexOf('1.2.3')
        ($index -ge 0)|Should Be $true
        $data[$index]=[byte][char]'9'
        { Read-CompanionSignedRelease (@{signedRelease=[Convert]::ToBase64String($data)}|ConvertTo-Json) $pin 'candidate' }|Should Throw
        $body.version='../installer'
        { Read-CompanionSignedRelease (New-TestEnvelope $body $cert) $pin 'candidate' }|Should Throw
        $body.version='1.2.4';$body.installerBytes=-1
        { Read-CompanionSignedRelease (New-TestEnvelope $body $cert) $pin 'candidate' }|Should Throw
    }
    It 'publishes an immutable artifact before the pointer, supports retries and rejects downgrades' {
        $root=(Get-Item TestDrive:\).FullName
        $setup=Join-Path $root 'test-installer'
        $manifest=Join-Path $root 'signed.json'
        $feed=[IO.Directory]::CreateDirectory((Join-Path $root 'site')).FullName
        [IO.File]::WriteAllText($setup,'sample')
        $body.installerSha256=(Get-FileHash -LiteralPath $setup).Hash
        [IO.File]::WriteAllText($manifest,(New-TestEnvelope $body $cert))
        $publish=@{SignedRelease=$manifest;Installer=$setup;FeedDirectory=$feed;Channel='candidate';PublisherSha256=$pin}
        $script=Join-Path $PSScriptRoot 'Publish-CompanionRelease.ps1'
        $null=& $script @publish
        $null=& $script @publish
        $pointer=Join-Path $feed 'candidate/current.json'
        $original=(Get-FileHash -LiteralPath $pointer).Hash
        $body.version='1.2.2'
        [IO.File]::WriteAllText($manifest,(New-TestEnvelope $body $cert))
        { & $script @publish }|Should Throw
        $body.version='1.2.3'
        [IO.File]::WriteAllText($setup,'change')
        $body.installerSha256=(Get-FileHash -LiteralPath $setup).Hash
        [IO.File]::WriteAllText($manifest,(New-TestEnvelope $body $cert))
        { & $script @publish }|Should Throw
        $body.version='1.2.4'
        [IO.File]::WriteAllText($manifest,(New-TestEnvelope $body $cert))
        [IO.File]::WriteAllText($setup,'broken')
        { & $script @publish }|Should Throw
        (Get-FileHash -LiteralPath $pointer).Hash|Should Be $original
    }
}
