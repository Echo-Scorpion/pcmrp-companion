function Write-Pem([string]$File,[string]$Kind,[byte[]]$Bytes) {
    $base64=[Convert]::ToBase64String($Bytes,[Base64FormattingOptions]::InsertLineBreaks)
    [IO.File]::WriteAllText($File,"-----BEGIN $Kind-----`n$base64`n-----END $Kind-----`n",[Text.Encoding]::ASCII)
}
function Get-BytesHash([byte[]]$Bytes) {
    $sha=[Security.Cryptography.SHA256]::Create()
    try { [BitConverter]::ToString($sha.ComputeHash($Bytes)).Replace('-','') } finally { $sha.Dispose() }
}
function New-ClientLeaf([string]$Directory) {
    $parameters=[Security.Cryptography.CngKeyCreationParameters]::new()
    $parameters.ExportPolicy=[Security.Cryptography.CngExportPolicies]::AllowPlaintextExport
    $parameters.Parameters.Add([Security.Cryptography.CngProperty]::new('Length',[BitConverter]::GetBytes(3072),0))
    $key=[Security.Cryptography.CngKey]::Create([Security.Cryptography.CngAlgorithm]::Rsa,$null,$parameters)
    $private=$null
    try {
        $rsa=[Security.Cryptography.RSACng]::new($key)
        $request=[Security.Cryptography.X509Certificates.CertificateRequest]::new('CN=Companion existing BOM release client',$rsa,[Security.Cryptography.HashAlgorithmName]::SHA256,[Security.Cryptography.RSASignaturePadding]::Pkcs1)
        $usage=[Security.Cryptography.OidCollection]::new()
        $null=$usage.Add([Security.Cryptography.Oid]::new('1.3.6.1.5.5.7.3.2'))
        $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509EnhancedKeyUsageExtension]::new($usage,$false))
        $request.CertificateExtensions.Add([Security.Cryptography.X509Certificates.X509BasicConstraintsExtension]::new($false,$false,0,$true))
        $cert=$request.CreateSelfSigned([DateTimeOffset]::UtcNow.AddMinutes(-5),[DateTimeOffset]::UtcNow.AddYears(1))
        $private=$key.Export([Security.Cryptography.CngKeyBlobFormat]::Pkcs8PrivateBlob)
        Write-Pem (Join-Path $Directory 'client-key.pem') 'PRIVATE KEY' $private
        Write-Pem (Join-Path $Directory 'client.pem') 'CERTIFICATE' $cert.RawData
        Get-BytesHash $cert.RawData
    } finally {
        if ($null -ne $private) { [Array]::Clear($private,0,$private.Length) }
        $key.Dispose()
    }
}
