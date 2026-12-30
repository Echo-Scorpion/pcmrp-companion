# Use Windows' SIP verification for the exact file. Only the dedicated private root may be untrusted.
function Assert-CompanionAuthenticode([string]$Path,[string]$ExpectedPin) {
    $ErrorActionPreference='Stop'
    $signature=Get-AuthenticodeSignature -LiteralPath $Path
    $cert=$signature.SignerCertificate
    if (-not $cert -or (Get-CompanionCertificatePin $cert) -cne $ExpectedPin -or
        '1.3.6.1.5.5.7.3.3' -notin @($cert.EnhancedKeyUsageList.ObjectId) -or
        $cert.NotBefore.ToUniversalTime() -gt [DateTime]::UtcNow -or $cert.NotAfter.ToUniversalTime() -le [DateTime]::UtcNow) {
        throw 'The artifact was not signed by the enrolled, current Windows code signer.'
    }
    if ($signature.Status -eq 'Valid') { return }
    # Authenticode reports CERT_E_UNTRUSTEDROOT as UnknownError. Compare the OS-localized
    # message for its specific HRESULT. HashMismatch and every other error remain failures.
    $untrusted=(New-Object ComponentModel.Win32Exception(-2146762487)).Message.Trim()
    if ($cert.Subject -cne $cert.Issuer -or $signature.Status -ne 'UnknownError' -or $signature.StatusMessage.Trim() -cne $untrusted) {
        throw ('Windows rejected the Authenticode signature on '+[IO.Path]::GetFileName($Path)+'. '+$signature.StatusMessage)
    }
}
