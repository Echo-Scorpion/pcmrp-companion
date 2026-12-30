# Functions for the generated, pinned pilot launcher. No operation on import.
function Assert-PilotLocalPath([string]$Path) {
    if ($Path -cnotmatch '^[A-Za-z]:\\' -or [IO.Path]::GetFullPath($Path) -cne $Path) { throw 'Pilot paths must be canonical local paths.' }
    if ($Path.Length -gt 3) {
        foreach ($part in $Path.Substring(3).Split('\')) { Assert-PilotPathPart $part }
    }
}

function Assert-PilotPathPart([string]$Part) {
    if ($Part -in @('','..','.') -or $Part -match '[. ]$|[<>:"|?*\x00-\x1f]' -or
        $Part -match '^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)') { throw 'Windows alias in pilot path.' }
}

function Assert-PilotPath([string]$Path) {
    Assert-PilotLocalPath $Path
    $item=Get-Item -LiteralPath $Path -Force -ErrorAction Stop
    while ($null -ne $item) {
        if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Pilot paths cannot traverse reparse points.' }
        $item=if ($item -is [IO.FileInfo]) { $item.Directory } else { $item.Parent }
    }
}

function Get-ServicePayloadProfile([string]$Profile) {
    $groups=@('postgres','worker','enrollment','service','database-service','setup-host','site/bin')
    $entries=@('site/bin/Pcmrp.BridgeProof.dll','postgres/bin/pg_ctl.exe','postgres/bin/initdb.exe','postgres/bin/postgres.exe')
    if ($Profile -ceq 'pilot') {
        return @{schema='pilot-payload-1';synthetic=$true;groups=($groups+@('report-worker','report-host'));optionalGroups=@();optionalCapabilities=@();
            entries=($entries+@('worker/PilotServiceWorker.exe','report-worker/PilotReportWorker.exe','enrollment/PilotBackendEnrollment.exe',
                'service/Pcmrp.PilotService.exe','database-service/Pcmrp.PilotDatabase.exe','report-host/Pcmrp.ReportHost.exe','setup-host/Pcmrp.PilotSetup.exe'))}
    }
    if ($Profile -ceq 'companion') {
        $capabilities=@(
            @{name='drawing acquisition';groups=@('library-host','library-worker');
                entries=@('library-host/Pcmrp.LibraryWorkerHost.exe','library-host/Pcmrp.LibraryWorkerHost.exe.config','library-worker/LibraryWorker.exe')},
            @{name='document execution';groups=@('document-host','document-worker');
                entries=@('document-host/Pcmrp.DocumentWorkerHost.exe','document-host/Pcmrp.DocumentWorkerHost.exe.config','document-worker/DocumentWorker.exe')}
        )
        return @{schema='companion-payload-1';synthetic=$false;groups=($groups+@('view-worker','view-host'));
            optionalGroups=@($capabilities | ForEach-Object { $_.groups });optionalCapabilities=$capabilities;
            entries=($entries+@('worker/InventoryServiceWorker.exe','view-worker/InventoryViewWorker.exe','enrollment/CompanionEnrollment.exe',
                'service/Pcmrp.CompanionService.exe','database-service/Pcmrp.CompanionDatabase.exe','view-host/Pcmrp.InventoryViewHost.exe','setup-host/Pcmrp.CompanionSetup.exe'))}
    }
    throw 'Unknown fixed service payload profile.'
}

function Assert-ServicePayloadName([string]$Name, [hashtable]$Spec) {
    $groups=(@($Spec.groups)+@($Spec.optionalGroups) | ForEach-Object { [regex]::Escape($_) }) -join '|'
    if ($Name -cnotmatch ('\A('+$groups+')/[A-Za-z0-9_./+ -]+\z')) { throw 'Invalid service payload member.' }
    foreach ($part in $Name.Split('/')) { Assert-PilotPathPart $part }
}

function Assert-PilotPayloadName([string]$Name) {
    Assert-ServicePayloadName $Name (Get-ServicePayloadProfile 'pilot')
}

function Assert-PilotArchive($Archive) {
    $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    $controls=Get-PilotControlNames
    [long]$total=0
    if ($Archive.Entries.Count -gt 10005) { throw 'Too many pilot package members.' }
    foreach ($entry in $Archive.Entries) {
        $name=$entry.FullName
        if (-not $seen.Add($name)) { throw 'Invalid or duplicate pilot package member.' }
        if ($name -cnotin $controls) {
            if (-not $name.StartsWith('payload/',[StringComparison]::Ordinal)) { throw 'Invalid pilot package member.' }
            Assert-PilotPayloadName $name.Substring(8)
        }
        [long]$attributes=$entry.ExternalAttributes
        [long]$kind=($attributes -shr 16) -band 61440
        if (($attributes -band 1040) -ne 0 -or $kind -notin @(0,32768)) { throw 'Pilot package members must be ordinary files.' }
        if ($entry.Length -lt 0 -or $entry.Length -gt 1073741824) { throw 'Invalid pilot package member size.' }
        $total+=$entry.Length
        if ($total -gt 1073741824) { throw 'Pilot package expanded size exceeds its bound.' }
    }
    foreach ($name in $controls) {
        if (-not $seen.Contains($name)) { throw 'Pilot package control files are missing.' }
    }
}

function Get-PilotControlNames {
    return @('Set-UpPilotHost.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','payload-manifest.json')
}

function Assert-PilotPackagePins([hashtable]$Values) {
    if ($Values.archiveSha256 -cnotmatch '^[A-F0-9]{64}$' -or
        ($Values.archiveBytes -isnot [int] -and $Values.archiveBytes -isnot [long]) -or
        $Values.archiveBytes -le 0 -or $Values.archiveBytes -gt 1073741824 -or
        $Values.controls -isnot [hashtable] -or $Values.controls.Count -ne 5) { throw 'Invalid pilot package pins.' }
    foreach ($name in (Get-PilotControlNames)) {
        if (-not $Values.controls.ContainsKey($name) -or $Values.controls[$name] -cnotmatch '^[A-F0-9]{64}$') {
            throw 'Invalid pilot control pins.'
        }
    }
}

function Copy-PilotStream([IO.Stream]$InputStream, [string]$Target, [long]$Length) {
    $ErrorActionPreference='Stop'
    if ($Length -lt 0 -or $Length -gt 1073741824) { throw 'Invalid pilot copy bound.' }
    Assert-PilotLocalPath $Target
    Assert-PilotPath ([IO.Path]::GetDirectoryName($Target))
    $output=[IO.FileStream]::new($Target,[IO.FileMode]::CreateNew,[IO.FileAccess]::Write,[IO.FileShare]::None)
    try {
        $buffer=[byte[]]::new(65536)
        [long]$copied=0
        while (($count=$InputStream.Read($buffer,0,$buffer.Length)) -gt 0) {
            if ($copied+$count -gt $Length) { throw 'Pilot stream length differs from its pinned member.' }
            $output.Write($buffer,0,$count); $copied+=$count
        }
        if ($copied -ne $Length) { throw 'Pilot stream length differs from its pinned member.' }
        $output.Flush($true)
    } finally { $output.Dispose() }
}

function Write-PilotNewJson([string]$Path, $Value) {
    $bytes=[Text.Encoding]::UTF8.GetBytes(($Value | ConvertTo-Json -Depth 8 -Compress))
    $inputStream=[IO.MemoryStream]::new($bytes,$false)
    try { Copy-PilotStream $inputStream $Path $bytes.Length } finally { $inputStream.Dispose() }
}

function Read-PilotJson([string]$Path) {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Path
    $file=Get-Item -LiteralPath $Path -Force
    if ($file.PSIsContainer -or $file.Length -le 0 -or $file.Length -gt 65536) { throw 'Invalid pilot ownership record size.' }
    return (Get-Content -LiteralPath $Path -Raw | ConvertFrom-Json)
}

function Assert-PilotStageBase([string]$Base) {
    $ErrorActionPreference='Stop'
    Assert-PilotPath $Base
    Assert-PilotDescriptor (Get-Acl -LiteralPath $Base) $true
    $path=Join-Path $Base 'ownership.json'
    $record=Read-PilotJson $path
    Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
    if ($record.schema -cne 'pilot-package-base-1' -or $record.path -cne $Base) { throw 'Unowned pilot package base.' }
}

function Assert-PilotStagePermissions([string]$Stage) {
    $ErrorActionPreference='Stop'
    $pending=[Collections.Generic.Stack[string]]::new()
    $pending.Push($Stage)
    $visited=0
    while ($pending.Count) {
        $path=$pending.Pop()
        if (++$visited -gt 25000) { throw 'Pilot staging tree exceeds its bound.' }
        Assert-PilotPath $path
        $item=Get-Item -LiteralPath $path -Force
        Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $item.PSIsContainer @{} $true (-not $item.PSIsContainer)
        if ($item.PSIsContainer) {
            foreach ($child in @(Get-ChildItem -LiteralPath $path -Force -ErrorAction Stop)) { $pending.Push($child.FullName) }
        }
    }
}

function Read-PilotStage([string]$Base, [hashtable]$Values, [bool]$VerifyPayload) {
    $ErrorActionPreference='Stop'
    Assert-PilotPackagePins $Values
    Assert-PilotStageBase $Base
    $stage=Join-Path $Base $Values.archiveSha256
    Assert-PilotPath $stage
    Assert-PilotDescriptor (Get-Acl -LiteralPath $stage) $true
    foreach ($name in @('stage.json','complete.json')) {
        $path=Join-Path $stage $name
        $record=Read-PilotJson $path
        Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
        if ($record.schema -cne 'pilot-package-stage-1' -or $record.archiveSha256 -cne $Values.archiveSha256 -or
            $record.archiveBytes -ne $Values.archiveBytes -or $record.manifestSha256 -cne $Values.controls['payload-manifest.json']) {
            throw 'Pilot stage ownership differs from its pinned package.'
        }
    }
    $content=Join-Path $stage 'content'
    Assert-PilotPath $content
    Assert-PilotDescriptor (Get-Acl -LiteralPath $content) $true
    foreach ($name in (Get-PilotControlNames)) {
        $path=Join-Path $content $name
        Assert-PilotPath $path
        Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
        if ((Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne $Values.controls[$name]) { throw 'Staged pilot control differs from its pin.' }
    }
    if ($VerifyPayload) {
        Assert-PilotStagePermissions $stage
        $null=Read-PilotPayload (Join-Path $content 'payload') (Join-Path $content 'payload-manifest.json') $Values.controls['payload-manifest.json']
    }
    return $content
}

function Open-PilotOperationLock([string]$Base) {
    $ErrorActionPreference='Stop'
    Assert-PilotStageBase $Base
    $path=Join-Path $Base 'operation.lock'
    $exists=Test-Path -LiteralPath $path
    if ($exists) {
        Assert-PilotSingleFile $path
        Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true
    }
    $mode=if ($exists) { [IO.FileMode]::Open } else { [IO.FileMode]::CreateNew }
    # Sharing.None makes concurrent mutations fail immediately. The protected
    # base is shared across package versions; a process exit releases the handle.
    $handle=[IO.FileStream]::new($path,$mode,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
    try { Assert-PilotDescriptor (Get-Acl -LiteralPath $path) $false @{} $true $true }
    catch { $handle.Dispose(); throw }
    return $handle
}

function New-PilotStage([string]$ArchivePath, [string]$Base, [hashtable]$Values) {
    $ErrorActionPreference='Stop'
    Assert-PilotPackagePins $Values
    Assert-PilotPath $ArchivePath
    Assert-PilotLocalPath $Base
    $source=Get-Item -LiteralPath $ArchivePath -Force
    if ($source.PSIsContainer -or $source.Length -ne $Values.archiveBytes -or
        (Get-FileHash -LiteralPath $ArchivePath -Algorithm SHA256).Hash -cne $Values.archiveSha256) { throw 'Pilot archive differs from its reviewed pin.' }
    $descriptor=New-PilotDescriptor $true
    if (-not (Test-Path -LiteralPath $Base)) {
        New-PilotDirectory $Base $descriptor
        Write-PilotNewJson (Join-Path $Base 'ownership.json') @{schema='pilot-package-base-1';path=$Base}
    }
    Assert-PilotStageBase $Base
    $stage=Join-Path $Base $Values.archiveSha256
    if (Test-Path -LiteralPath $stage) { throw 'Pilot stage already exists; inspect retained evidence rather than retrying extraction.' }
    New-PilotDirectory $stage $descriptor
    $record=@{schema='pilot-package-stage-1';archiveSha256=$Values.archiveSha256;archiveBytes=$Values.archiveBytes;manifestSha256=$Values.controls['payload-manifest.json']}
    Write-PilotNewJson (Join-Path $stage 'stage.json') $record
    $copy=Join-Path $stage 'verified-package.zip'
    $inputStream=[IO.FileStream]::new($ArchivePath,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
    try { Copy-PilotStream $inputStream $copy $Values.archiveBytes } finally { $inputStream.Dispose() }
    if ((Get-FileHash -LiteralPath $copy -Algorithm SHA256).Hash -cne $Values.archiveSha256) { throw 'Copied pilot archive differs from its reviewed pin.' }
    Add-Type -AssemblyName System.IO.Compression
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive=[IO.Compression.ZipFile]::OpenRead($copy)
    try {
        Assert-PilotArchive $archive
        $content=Join-Path $stage 'content'
        New-PilotDirectory $content $descriptor
        foreach ($entry in $archive.Entries) {
            $parts=$entry.FullName.Split('/')
            $directory=$content
            for ($index=0; $index -lt $parts.Length-1; $index++) {
                $directory=Join-Path $directory $parts[$index]
                if (-not (Test-Path -LiteralPath $directory)) { New-PilotDirectory $directory $descriptor }
                Assert-PilotPath $directory
                Assert-PilotDescriptor (Get-Acl -LiteralPath $directory) $true
            }
            $inputStream=$entry.Open()
            try { Copy-PilotStream $inputStream (Join-Path $directory $parts[-1]) $entry.Length } finally { $inputStream.Dispose() }
        }
    } finally { $archive.Dispose() }
    # Hash every immutable member and every executable control before publishing
    # completion. No script or payload is loaded by staging itself.
    foreach ($name in (Get-PilotControlNames)) {
        if ((Get-FileHash -LiteralPath (Join-Path $content $name) -Algorithm SHA256).Hash -cne $Values.controls[$name]) { throw 'Extracted pilot control differs from its pin.' }
    }
    $null=Read-PilotPayload (Join-Path $content 'payload') (Join-Path $content 'payload-manifest.json') $Values.controls['payload-manifest.json']
    Assert-PilotStagePermissions $stage
    Write-PilotNewJson (Join-Path $stage 'complete.json') $record
    return $stage
}

function Read-PilotPayload([string]$PayloadRoot, [string]$ManifestPath, [string]$ExpectedSha256) {
    return Read-ServicePayload $PayloadRoot $ManifestPath $ExpectedSha256 'pilot'
}

function Read-ServicePayload([string]$PayloadRoot, [string]$ManifestPath, [string]$ExpectedSha256, [string]$Profile) {
    $ErrorActionPreference='Stop'
    $spec=Get-ServicePayloadProfile $Profile
    Assert-PilotPath $PayloadRoot
    Assert-PilotPath $ManifestPath
    $item=Get-Item -LiteralPath $ManifestPath -Force
    if ($item.PSIsContainer -or $item.Length -le 0 -or $item.Length -gt 8388608 -or
        $ExpectedSha256 -cnotmatch '\A[A-F0-9]{64}\z' -or
        (Get-FileHash -LiteralPath $ManifestPath -Algorithm SHA256).Hash -cne $ExpectedSha256) { throw 'Pilot manifest differs from its reviewed identity.' }
    $manifest=Get-Content -LiteralPath $ManifestPath -Raw | ConvertFrom-Json
    if ($manifest.schema -cne $spec.schema -or
        ($spec.synthetic -and ($manifest.synthetic -isnot [bool] -or -not $manifest.synthetic)) -or
        (-not $spec.synthetic -and @($manifest.PSObject.Properties.Name | Where-Object { $_ -ieq 'synthetic' }).Count) -or
        $manifest.stage -cne 'inputs-only' -or $manifest.files.Count -lt 11 -or $manifest.files.Count -gt 10000) { throw 'Invalid pilot payload manifest.' }
    $seen=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
    [long]$total=0
    foreach ($file in $manifest.files) {
        Assert-ServicePayloadName $file.path $spec
        if (-not $seen.Add($file.path) -or $file.sha256 -cnotmatch '\A[A-F0-9]{64}\z' -or
            ($file.bytes -isnot [int] -and $file.bytes -isnot [long]) -or $file.bytes -lt 0 -or $file.bytes -gt 1073741824) { throw 'Invalid or duplicate pilot payload metadata.' }
        $total+=$file.bytes
        if ($total -gt 1073741824) { throw 'Pilot payload exceeds its size bound.' }
        $path=Join-Path $PayloadRoot $file.path.Replace('/','\')
        Assert-PilotPath $path
        $source=Get-Item -LiteralPath $path -Force
        if ($source.PSIsContainer -or $source.Length -ne $file.bytes -or
            (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash -cne $file.sha256) { throw 'Pilot payload file differs from the reviewed manifest.' }
    }
    foreach ($name in $spec.entries) {
        if (-not $seen.Contains($name)) { throw 'Fixed pilot entry point is missing.' }
    }
    # Each additive capability is complete independently. Inventory-only and
    # drawing-only packages remain valid; one pair never admits another's files.
    $groups=@($spec.groups)
    foreach ($capability in $spec.optionalCapabilities) {
        $optional=@($manifest.files | Where-Object { $_.path.Split('/')[0] -cin $capability.groups })
        if ($optional.Count) {
            foreach ($name in $capability.entries) {
                if (-not $seen.Contains($name)) { throw ('Incomplete '+$capability.name+' payload.') }
            }
            $groups+=@($capability.groups)
        } else {
            foreach ($name in $capability.groups) {
                if (Test-Path -LiteralPath (Join-Path $PayloadRoot $name)) { throw ('Unlisted '+$capability.name+' payload group.') }
            }
        }
    }
    # Enumerate only immutable payload groups so the same verification can run
    # after installation without walking database data, secrets or Reports.
    $pending=[Collections.Generic.Stack[string]]::new()
    foreach ($group in $groups) {
        $pending.Push((Join-Path $PayloadRoot $group))
    }
    [int]$visited=0; [int]$files=0
    while ($pending.Count) {
        $directory=$pending.Pop()
        Assert-PilotPath $directory
        foreach ($child in Get-ChildItem -LiteralPath $directory -Force -ErrorAction Stop) {
            $visited++
            if ($visited -gt 20000) { throw 'Pilot payload tree exceeds its bound.' }
            Assert-PilotPath $child.FullName
            if ($child.PSIsContainer) { $pending.Push($child.FullName) }
            else {
                $relative=$child.FullName.Substring($PayloadRoot.Length+1).Replace('\','/')
                if (-not $seen.Contains($relative)) { throw 'Unlisted pilot payload file.' }
                $files++
            }
        }
    }
    if ($files -ne $seen.Count) { throw 'Pilot payload inventory changed during verification.' }
    return $manifest
}
