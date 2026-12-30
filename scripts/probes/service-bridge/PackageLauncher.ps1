# Functions embedded in the locally generated launcher with exact package pins.
# This source file alone performs no operation.
function Assert-StagePath([string]$Path) {
    $item=Get-Item -LiteralPath $Path -Force
    while ($null -ne $item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Package staging cannot use reparse paths.' }
        $item=if ($item -is [IO.FileInfo]) { $item.Directory } else { $item.Parent }
    }
}

function Protect-StageDirectory([string]$Path) {
    $administrators=[Security.Principal.SecurityIdentifier]::new('S-1-5-32-544')
    $system=[Security.Principal.SecurityIdentifier]::new('S-1-5-18')
    if (-not (Test-Path -LiteralPath $Path)) {
        New-Item -ItemType Directory -Path $Path | Out-Null
        Assert-StagePath $Path
        $acl=[Security.AccessControl.DirectorySecurity]::new()
        $acl.SetAccessRuleProtection($true,$false); $acl.SetOwner($administrators)
        foreach ($sid in @($administrators,$system)) { $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($sid,'FullControl','ContainerInherit,ObjectInherit','None','Allow')) }
        Set-Acl -LiteralPath $Path -AclObject $acl
    }
    Assert-StagePath $Path
    $observed=Get-Acl -LiteralPath $Path
    if (-not $observed.AreAccessRulesProtected -or $observed.GetOwner([Security.Principal.SecurityIdentifier]).Value -notin @($administrators.Value,$system.Value)) { throw 'Existing package staging is not administrator-owned.' }
    foreach ($rule in $observed.GetAccessRules($true,$true,[Security.Principal.SecurityIdentifier])) {
        if ($rule.AccessControlType -eq 'Allow' -and $rule.IdentityReference.Value -notin @($administrators.Value,$system.Value)) { throw 'Existing package staging has an unexpected grant.' }
    }
}

function Assert-ArchiveMembers($Archive) {
    $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    [long]$total=0
    if ($Archive.Entries.Count -gt 512) { throw 'Too many package members.' }
    foreach ($entry in $Archive.Entries) {
        $name=$entry.FullName
        if ($name -notmatch '^(Set-UpBridge\.ps1|payload-manifest\.json|payload/(worker|service|site/bin)/[A-Za-z0-9_./-]+)$' -or
            @($name.Split('/') | Where-Object { $_ -in @('','..','.') }).Count -ne 0 -or -not $seen.Add($name)) { throw 'Invalid or duplicate archive member.' }
        $total+=$entry.Length
        if ($total -gt 134217728) { throw 'Package expanded size exceeds the reviewed bound.' }
    }
    if (-not $seen.Contains('Set-UpBridge.ps1') -or -not $seen.Contains('payload-manifest.json')) { throw 'Package control files are missing.' }
}

function Invoke-ProofPackage([string]$Mode, $Values) {
    $ErrorActionPreference='Stop'
    $principal=[Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())
    if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator) -or -not [Environment]::Is64BitProcess) { throw 'Run in 64-bit Administrator PowerShell on the VM.' }
    if (-not (Get-NetIPAddress -AddressFamily IPv4 | Where-Object IPAddress -eq $Values.address)) { throw 'This is not the enrolled VM.' }
    $base=Join-Path $env:ProgramData 'PCMRPBridgePackages'
    $stage=Join-Path $base $Values.archiveSha256
    $exists=Test-Path -LiteralPath $stage
    if (-not $exists) {
        if ($Mode -ne 'Install') { throw 'The reviewed package has not been staged by Install; nothing changed.' }
        $archivePath=Join-Path $PSScriptRoot $Values.archiveName
        Assert-StagePath $archivePath
        if ((Get-FileHash -LiteralPath $archivePath -Algorithm SHA256).Hash -ne $Values.archiveSha256) { throw 'ZIP differs from the reviewed package.' }
    }
    Protect-StageDirectory $base
    Protect-StageDirectory $stage
    if (-not $exists) {
        # Copy to protected staging and check again before opening/extracting.
        $copy=Join-Path $stage 'verified-package.zip'
        Copy-Item -LiteralPath $archivePath -Destination $copy
        if ((Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash -ne $Values.archiveSha256) { throw 'Staged ZIP differs from the reviewed package.' }
        Add-Type -AssemblyName System.IO.Compression.FileSystem
        $archive=[IO.Compression.ZipFile]::OpenRead($copy)
        try { Assert-ArchiveMembers $archive } finally { $archive.Dispose() }
        [IO.Compression.ZipFile]::ExtractToDirectory($copy,$stage)
    }
    $installer=Join-Path $stage 'Set-UpBridge.ps1'
    $manifest=Join-Path $stage 'payload-manifest.json'
    Assert-StagePath $installer; Assert-StagePath $manifest
    if ((Get-FileHash -LiteralPath $installer -Algorithm SHA256).Hash -ne $Values.installerSha256 -or
        (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash -ne $Values.manifestSha256) { throw 'Staged control files differ from the reviewed package.' }
    & $installer -Mode $Mode -ExpectedAddress $Values.address -ClientAddress $Values.client -AllowedSid $Values.allowedSid -ExpectedManifestSha256 $Values.manifestSha256
}
