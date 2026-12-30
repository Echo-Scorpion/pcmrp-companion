# Executable workers are verified release inputs. Optional language data
# has separate fixed digests in the native desktop and contains no code.
function Get-CompanionLanguagePin([string]$Directory, [string]$Digest) {
    if (-not $Directory -and -not $Digest) { return }
    if (-not $Directory -or -not $Digest) { throw 'Supply the offline pack directory and its SHA256 together.' }
    if ($Digest -cnotmatch '\A[A-Fa-f0-9]{64}\z') { throw 'Supply the complete offline manifest SHA256.' }
    return $Digest.ToLowerInvariant()
}

function Invoke-CompanionPackCheck([string]$Directory,[string]$Digest,[string]$Stage) {
    $ErrorActionPreference='Stop'
    $helper=Join-Path $PSScriptRoot '../../../apps/aerial-book-builder/src-tauri/translation_worker/pack.py'
    $python=(Get-Command python.exe -CommandType Application | Select-Object -First 1).Source
    $options=@('-I','-S','-B',$helper,$Directory,'--check',$Digest)
    if ($Stage) { $options += @('--resources',$Stage) }
    $result=& $python @options
    if ($LASTEXITCODE -or -not $result) { throw 'Offline language package inventory check failed.' }
    if ($Stage) { return ($result | ConvertFrom-Json) }
}

function Assert-CompanionLanguagePack([string]$Directory,[string]$ExpectedDigest,[string]$ExpectedPublisher) {
    $digest=Get-CompanionLanguagePin $Directory $ExpectedDigest
    if (-not $digest) { throw 'Missing offline manifest SHA256.' }
    Invoke-CompanionPackCheck $Directory $digest
    Assert-CompanionAuthenticode (Join-Path $Directory 'translate.exe') $ExpectedPublisher
}

function Assert-CompanionInstalledLanguagePack([string]$Extracted,[string]$Digest,[string]$Publisher) {
    $directory=Join-Path $Extracted 'translation'
    if (-not $Digest) {
        if (Test-Path -LiteralPath $directory) { throw 'Unexpected offline language package.' }
        return
    }
    if (-not (Test-Path -LiteralPath $directory -PathType Container)) { throw 'The language package is missing.' }
    Assert-CompanionLanguagePack -Directory $directory -ExpectedDigest $Digest -ExpectedPublisher $Publisher
}

function Add-CompanionLanguageResources([Collections.IDictionary]$Resources,[string]$Name,$Members) {
    if ($Name -cnotmatch '\Alang-[a-f0-9]{32}\z') { throw 'Invalid language staging name.' }
    $destinations=@{}
    foreach ($entry in $Members.PSObject.Properties) {
        $relative=[string]$entry.Value
        if ($entry.Name -cnotmatch '\A[0-9]{4}\.resource\z' -or
            $relative -cnotmatch '\A(?:manifest\.json|NOTICE\.txt|translate\.exe|(?:_internal|models|voice|writer|notices)/[a-zA-Z0-9_.+/-]+)\z' -or
            ($relative.Split('/') | Where-Object { -not $_ -or $_.EndsWith('.') } | Measure-Object).Count -gt 0 -or
            $destinations.ContainsKey($relative)) { throw 'Invalid offline package mapping.' }
        $destinations[$relative]=$true
        $Resources.Add("release-build/$Name/$($entry.Name)","translation/$relative")
    }
    if (-not $destinations.ContainsKey('translate.exe') -or -not $destinations.ContainsKey('manifest.json')) {
        throw 'The language pack must include its worker and manifest.'
    }
}

function Remove-CompanionLanguageStage([string]$Generated,[string]$Name) {
    if ($Name -cnotmatch '\Alang-[a-f0-9]{32}\z') { throw 'Invalid temporary staging name.' }
    $base=[IO.Path]::GetFullPath($Generated).TrimEnd([IO.Path]::DirectorySeparatorChar)
    if ($base.Length -le 2) { throw 'A build subdirectory is required.' }
    $path=[IO.Path]::GetFullPath((Join-Path $base $Name))
    if ([IO.Path]::GetDirectoryName($path) -ine $base) { throw 'Unexpected staging parent.' }
    if (-not (Test-Path -LiteralPath $path)) { return }
    foreach ($directory in @($base,$path)) {
        $item=Get-Item -Force -LiteralPath $directory
        if (-not $item.PSIsContainer -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Unexpected staging directory type.'
        }
    }
    $copies=@(Get-ChildItem -Force -LiteralPath $path)
    foreach ($item in $copies) {
        if ($item.PSIsContainer -or $item.Name -cnotmatch '\A[0-9]{4}\.resource\z' -or
            $item.DirectoryName -ine $path -or ($item.Attributes -band [IO.FileAttributes]::ReparsePoint)) {
            throw 'Unexpected file in temporary language staging.'
        }
    }
    foreach ($item in $copies) { Remove-Item -LiteralPath $item.FullName -ErrorAction Stop }
    [IO.Directory]::Delete($path,$false)
}
