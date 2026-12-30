# Companion payload staging. Import after shared HostPackage/HostSecurity.
# Every destination is new and administrator-protected; no execution or SCM.
function Read-CompanionPayload([string]$PayloadRoot, [string]$ManifestPath, [string]$ExpectedSha256) {
    return Read-ServicePayload $PayloadRoot $ManifestPath $ExpectedSha256 'companion'
}

function Assert-CompanionBundleClosure([string]$Bundle, $Manifest, [switch]$Staged) {
    $ErrorActionPreference='Stop'
    $files=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $directories=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $null=$files.Add('payload-manifest.json')
    if($Staged){$null=$files.Add('stage.launch.json');$null=$files.Add('complete.json')}
    foreach ($item in $Manifest.files) {
        $name='payload/'+$item.path
        $null=$files.Add($name)
        while ($name.Contains('/')) {
            $name=$name.Substring(0,$name.LastIndexOf('/'))
            $null=$directories.Add($name)
        }
    }
    $pending=[Collections.Generic.Stack[string]]::new()
    $pending.Push($Bundle)
    $visited=0
    while ($pending.Count) {
        $directory=$pending.Pop()
        Assert-PilotPath $directory
        foreach ($item in Get-ChildItem -LiteralPath $directory -Force -ErrorAction Stop) {
            if (++$visited -gt 20000) { throw 'Companion bundle exceeds its inventory bound.' }
            Assert-PilotPath $item.FullName
            $name=$item.FullName.Substring($Bundle.Length+1).Replace('\','/')
            if ($item.PSIsContainer) {
                if (-not $directories.Remove($name)) { throw 'Unlisted Companion bundle directory.' }
                $pending.Push($item.FullName)
            } else {
                if (-not $files.Remove($name)) { throw 'Unlisted Companion bundle file.' }
                Assert-PilotSingleFile $item.FullName
            }
        }
    }
    if ($files.Count -or $directories.Count) { throw 'Companion bundle inventory changed during verification.' }
}

function New-CompanionPayloadStage([string]$Bundle, [string]$ManifestSha256, [string]$Destination) {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Bundle
    Assert-PilotLocalPath $Destination
    $parent=[IO.Path]::GetDirectoryName($Destination)
    Assert-PilotPath $parent
    Assert-PilotDescriptor (Get-Acl -LiteralPath $parent) $true
    if (Test-Path -LiteralPath $Destination) { throw 'Companion payload destination already exists; inspect retained staging.' }
    foreach ($pair in @(@($Bundle,$Destination),@($Destination,$Bundle))) {
        if ($pair[0].Equals($pair[1],[StringComparison]::OrdinalIgnoreCase) -or
            $pair[0].StartsWith($pair[1]+'\',[StringComparison]::OrdinalIgnoreCase)) { throw 'Companion payload paths overlap.' }
    }
    $manifestPath=Join-Path $Bundle 'payload-manifest.json'
    $payload=Join-Path $Bundle 'payload'
    $manifest=Read-CompanionPayload $payload $manifestPath $ManifestSha256
    # Source delivery must be completely closed. Installed payload verification
    # remains selective so it never walks database data or runtime state.
    Assert-CompanionBundleClosure $Bundle $manifest
    New-PilotDirectory $Destination (New-PilotDescriptor $true)
    Write-PilotNewJson (Join-Path $Destination 'stage.launch.json') @{schema='companion-payload-stage-1';manifestSha256=$ManifestSha256;path=$Destination}
    New-PilotDirectory (Join-Path $Destination 'payload') (New-PilotDescriptor $true)
    foreach ($item in @(@{path='payload-manifest.json';bytes=(Get-Item -LiteralPath $manifestPath).Length;sha256=$ManifestSha256}) +
        @($manifest.files | ForEach-Object { @{path=('payload/'+$_.path);bytes=$_.bytes;sha256=$_.sha256} })) {
        $source=Join-Path $Bundle $item.path.Replace('/','\')
        $target=Join-Path $Destination $item.path.Replace('/','\')
        $parts=$item.path.Split('/')
        $directory=$Destination
        for ($index=0;$index -lt $parts.Count-1;$index++) {
            $directory=Join-Path $directory $parts[$index]
            if (-not (Test-Path -LiteralPath $directory)) { New-PilotDirectory $directory (New-PilotDescriptor $true) }
            Assert-PilotPath $directory
            Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
        }
        Assert-PilotSingleFile $source
        $stream=[IO.FileStream]::new($source,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
        try { Copy-PilotStream $stream $target $item.bytes } finally { $stream.Dispose() }
        Assert-PilotSingleFile $target
        Assert-PilotDescriptor (Get-Acl -LiteralPath $target) $false @{} $true $true
        if ((Get-FileHash -LiteralPath $target -Algorithm SHA256).Hash -cne $item.sha256) { throw 'Companion staged bytes changed during copying.' }
    }
    $verified=Read-CompanionPayload (Join-Path $Destination 'payload') (Join-Path $Destination 'payload-manifest.json') $ManifestSha256
    $receipt=@{schema='companion-payload-stage-1';manifestSha256=$ManifestSha256;path=$Destination;files=$verified.files.Count}
    Write-PilotNewJson (Join-Path $Destination 'complete.json') $receipt
    return $receipt
}
