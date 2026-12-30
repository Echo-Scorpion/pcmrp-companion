# Existing software-CNG credential admission. No key export, signing, network or
# permission change on import or by these readers. The caller owns lifecycle.
function Get-CompanionLibraryTextDigest([string]$Text) {
    $hash=[Security.Cryptography.SHA256]::Create()
    try { return [BitConverter]::ToString($hash.ComputeHash([Text.Encoding]::UTF8.GetBytes($Text))).Replace('-','').ToLowerInvariant() }
    finally { $hash.Dispose() }
}

function Read-CompanionLibraryCertificate($Request) {
    $certificate=Get-Item -LiteralPath ('Cert:\LocalMachine\My\'+$Request.certificate_thumbprint)
    $rsa=$null;$key=$null
    try {
        $hash=[Security.Cryptography.SHA256]::Create()
        try { $pin=[BitConverter]::ToString($hash.ComputeHash($certificate.RawData)).Replace('-','').ToLowerInvariant() }
        finally { $hash.Dispose() }
        if (-not $certificate.HasPrivateKey -or $pin -cne $Request.certificate_sha256 -or
            $certificate.NotBefore.ToUniversalTime() -gt [DateTime]::UtcNow -or
            $certificate.NotAfter.ToUniversalTime() -le [DateTime]::UtcNow) { throw 'Selected library certificate is unavailable or differs.' }
        $rsa=[Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($certificate)
        if ($rsa -isnot [Security.Cryptography.RSACng]) { throw 'Expected the enrolled software CNG machine key.' }
        $key=$rsa.Key
        if (-not $key.IsMachineKey -or $key.Provider.Provider -cne 'Microsoft Software Key Storage Provider' -or
            $key.UniqueName -cnotmatch '\A[A-Za-z0-9_-]{1,200}\z') { throw 'Expected the enrolled software CNG machine key.' }
        $keyPath=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) ('Microsoft/Crypto/Keys/'+$key.UniqueName)
        Assert-PilotSingleFile $keyPath
        return @{keyPath=$keyPath;certificateSha256=$pin}
    } finally {
        if ($null -ne $key) { $key.Dispose() }
        if ($null -ne $rsa) { $rsa.Dispose() }
        if ($null -ne $certificate) { $certificate.Dispose() }
    }
}

function Read-CompanionLibraryKeyGrant($Request, [string]$AppSid) {
    if ($AppSid -cnotmatch '\AS-1-5-80-(?:[0-9]+-){4}[0-9]+\z' -or
        [Security.Principal.SecurityIdentifier]::new($AppSid).Value -cne $AppSid) { throw 'Expected the installed application service SID.' }
    $selected=Read-CompanionLibraryCertificate $Request
    $before=Get-Acl -LiteralPath $selected.keyPath
    # Never adopt an existing grant, unexpected principal, deny or inherited key.
    Assert-PilotDescriptor $before $false
    # A fresh native descriptor tracks only the added DACL rule as modified;
    # do not rewrite ownership, group or audit information from an SDDL clone.
    $after=Get-Acl -LiteralPath $selected.keyPath
    if ($after.Sddl -cne $before.Sddl) { throw 'Library key permissions changed during admission.' }
    $after.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
        [Security.Principal.SecurityIdentifier]::new($AppSid),'Read','None','None','Allow'))
    Assert-PilotDescriptor $after $false @{$AppSid='Read'}
    return @{keyPath=$selected.keyPath;certificateSha256=$selected.certificateSha256;
        before=$before;after=$after;beforeSha256=(Get-CompanionLibraryTextDigest $before.Sddl);
        afterSha256=(Get-CompanionLibraryTextDigest $after.Sddl)}
}

function Set-CompanionLibraryKeyGrant($Grant) {
    Assert-PilotSingleFile $Grant.keyPath
    if ((Get-Acl -LiteralPath $Grant.keyPath).Sddl -cne $Grant.before.Sddl) { throw 'Library key permissions changed before the selected grant.' }
    Set-Acl -LiteralPath $Grant.keyPath -AclObject $Grant.after
    Assert-PilotSingleFile $Grant.keyPath
    $actual=Get-Acl -LiteralPath $Grant.keyPath
    $ownership=[Security.AccessControl.AccessControlSections]'Owner,Group'
    if (-not $actual.AreAccessRulesProtected -or
        $actual.GetSecurityDescriptorSddlForm($ownership) -cne $Grant.before.GetSecurityDescriptorSddlForm($ownership) -or
        (Get-PilotRuleSignature $actual) -cne (Get-PilotRuleSignature $Grant.after)) {
        throw 'Library key read grant could not be verified; inspect retained intent.'
    }
    # Bind completion to the actual Windows descriptor, including harmless ACE
    # ordering normalization, while requiring the exact intended permissions.
    $Grant.after=$actual
    $Grant.afterSha256=Get-CompanionLibraryTextDigest $actual.Sddl
}
