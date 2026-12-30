# Validate the complete distributable in place, against an independently selected manifest.
function Confirm-CompanionBackendArchive([string]$Path,[string]$ExpectedManifest) {
    $ErrorActionPreference='Stop'
    Add-Type -AssemblyName System.IO.Compression.FileSystem
    $archive=[IO.Compression.ZipFile]::OpenRead($Path)
    $hash=[Security.Cryptography.SHA256]::Create()
    try {
        $manifest=@($archive.Entries | Where-Object FullName -ceq 'payload-manifest.json')
        if ($manifest.Count -ne 1 -or $manifest[0].Length -gt 16MB) { throw 'Invalid backend manifest.' }
        $stream=$manifest[0].Open()
        try { $actual=[BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','') } finally { $stream.Dispose() }
        if ($actual -cne $ExpectedManifest) { throw 'Backend manifest differs from the accepted release.' }
        $reader=[IO.StreamReader]::new($manifest[0].Open())
        try { $catalog=$reader.ReadToEnd()|ConvertFrom-Json } finally { $reader.Dispose() }
        $files=@($catalog.files)
        if ($files.Count -lt 1 -or $files.Count -gt 25000 -or $files.Count + 1 -ne $archive.Entries.Count) { throw 'Unexpected backend package membership.' }
        $names=[Collections.Generic.HashSet[string]]::new([StringComparer]::OrdinalIgnoreCase)
        foreach ($file in $files) {
            if ($file.path -isnot [string] -or $file.path -match '[\\:]|(?:^|/)\.{0,2}(?:/|$)' -or
                $file.sha256 -cnotmatch '^[A-F0-9]{64}$' -or -not $names.Add($file.path)) { throw 'Invalid backend package member.' }
            $entry=$archive.GetEntry('payload/'+$file.path)
            if (-not $entry -or $entry.Length -ne $file.bytes) { throw 'Backend member missing or size changed.' }
            $stream=$entry.Open()
            try { $memberHash=[BitConverter]::ToString($hash.ComputeHash($stream)).Replace('-','') } finally { $stream.Dispose() }
            if ($memberHash -cne $file.sha256) { throw 'Backend member bytes differ from the accepted manifest.' }
        }
        return $files.Count
    } finally { $hash.Dispose(); $archive.Dispose() }
}
