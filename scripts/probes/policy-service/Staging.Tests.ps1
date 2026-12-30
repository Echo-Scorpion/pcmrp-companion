# Real ZIP/hash/file operations in TestDrive. Privileged descriptor application
# is mocked; the native current-user creation check lives in Security.Tests.ps1.
$tokens=$null; $errors=$null
foreach ($script in @('HostPackage.ps1','HostSecurity.ps1')) {
    $ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $script),[ref]$tokens,[ref]$errors)
    if ($errors.Count) { throw 'Pilot staging syntax failed.' }
    foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) {
        . ([scriptblock]::Create($function.Extent.Text))
    }
}
Add-Type -AssemblyName System.IO.Compression.FileSystem
Add-Type -AssemblyName System.IO.Compression

Describe 'Protected pilot package staging' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $fixture | Out-Null
        $base=Join-Path $fixture 'packages'
        $source=Join-Path $fixture 'input.zip'
        $pins=@{}
        $members=@('worker/PilotServiceWorker.exe','report-worker/PilotReportWorker.exe','enrollment/PilotBackendEnrollment.exe',
            'service/Pcmrp.PilotService.exe','database-service/Pcmrp.PilotDatabase.exe','report-host/Pcmrp.ReportHost.exe',
            'setup-host/Pcmrp.PilotSetup.exe','site/bin/Pcmrp.BridgeProof.dll','postgres/bin/pg_ctl.exe','postgres/bin/initdb.exe','postgres/bin/postgres.exe')
        $bytes=[Text.Encoding]::UTF8.GetBytes('inert test bytes')
        $sha=[Security.Cryptography.SHA256]::Create()
        try { $hash=[BitConverter]::ToString($sha.ComputeHash($bytes)).Replace('-','') } finally { $sha.Dispose() }
        $manifest=@{schema='pilot-payload-1'; synthetic=$true; stage='inputs-only'; files=@(foreach ($member in $members) {
            @{path=$member;bytes=$bytes.Length;sha256=$hash}
        })} | ConvertTo-Json -Depth 6
        $zip=[IO.Compression.ZipFile]::Open($source,[IO.Compression.ZipArchiveMode]::Create)
        try {
            foreach ($name in @('Set-UpPilotHost.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','payload-manifest.json')) {
                $data=if ($name -eq 'payload-manifest.json') { [Text.Encoding]::UTF8.GetBytes($manifest) } else { [Text.Encoding]::UTF8.GetBytes("throw 'fixture controls must never execute'") }
                $entry=$zip.CreateEntry($name)
                $output=$entry.Open()
                try { $output.Write($data,0,$data.Length) } finally { $output.Dispose() }
                $sha=[Security.Cryptography.SHA256]::Create()
                try { $pins[$name]=[BitConverter]::ToString($sha.ComputeHash($data)).Replace('-','') } finally { $sha.Dispose() }
            }
            foreach ($member in $members) {
                $output=$zip.CreateEntry('payload/'+$member).Open()
                try { $output.Write($bytes,0,$bytes.Length) } finally { $output.Dispose() }
            }
        } finally { $zip.Dispose() }
        $values=@{archiveSha256=(Get-FileHash -LiteralPath $source).Hash;archiveBytes=(Get-Item -LiteralPath $source).Length;controls=$pins}
        $script:failExtraction=$false
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path -ErrorAction Stop | Out-Null }
        Mock Assert-PilotDescriptor { }
        Mock Copy-PilotStream { throw 'synthetic extraction failure' } -ParameterFilter { $script:failExtraction -and $Target -like '*content*' }
    }
    It 'copies, verifies and extracts once without running any payload or control' {
        $stage=New-PilotStage $source $base $values
        $stage | Should Be (Join-Path $base $values.archiveSha256)
        $content=Read-PilotStage $base $values $true
        (Get-Item -LiteralPath (Join-Path $content 'payload/worker/PilotServiceWorker.exe')).Length | Should Be 16
        { New-PilotStage $source $base $values } | Should Throw 'already exists'
    }
    It 'rejects a changed source before creating the staging base' {
        Add-Content -LiteralPath $source -Value 'changed'
        { New-PilotStage $source $base $values } | Should Throw 'archive differs'
        Test-Path -LiteralPath $base | Should Be $false
    }
    It 'refuses an existing unowned base instead of fixing its permissions' {
        New-Item -ItemType Directory -Path $base | Out-Null
        Set-Content -LiteralPath (Join-Path $base 'unrelated.txt') -Value 'retained'
        { New-PilotStage $source $base $values } | Should Throw
        (Get-Content -LiteralPath (Join-Path $base 'unrelated.txt')) | Should Be 'retained'
    }
    It 'retains the failed stage and refuses an automatic retry after extraction failure' {
        $script:failExtraction=$true
        { New-PilotStage $source $base $values } | Should Throw 'synthetic extraction failure'
        $stage=Join-Path $base $values.archiveSha256
        Test-Path -LiteralPath (Join-Path $stage 'stage.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $stage 'complete.json') | Should Be $false
        { New-PilotStage $source $base $values } | Should Throw 'already exists'
        { Read-PilotStage $base $values $false } | Should Throw
    }
    It 'requires control hashes even for containment but permits damaged payload containment' {
        $stage=New-PilotStage $source $base $values
        $worker=Join-Path $stage 'content/payload/worker/PilotServiceWorker.exe'
        Add-Content -LiteralPath $worker -Value 'damaged'
        { Read-PilotStage $base $values $true } | Should Throw 'file differs'
        { Read-PilotStage $base $values $false } | Should Not Throw
        Add-Content -LiteralPath (Join-Path $stage 'content/HostIis.ps1') -Value 'changed'
        { Read-PilotStage $base $values $false } | Should Throw 'control differs'
    }
    It 'does not enumerate a damaged payload for containment operations' {
        $stage=New-PilotStage $source $base $values
        $blocked=Join-Path $stage 'content\payload'
        Mock Get-ChildItem { throw 'synthetic inaccessible payload' } -ParameterFilter { $LiteralPath -eq $blocked }
        { Read-PilotStage $base $values $false } | Should Not Throw
        { Read-PilotStage $base $values $true } | Should Throw 'synthetic inaccessible payload'
    }
    It 'rejects wrong control pins' {
        $stage=New-PilotStage $source $base $values
        $values.controls['HostRuntime.ps1']='A'*64
        { Read-PilotStage $base $values $false } | Should Throw
    }
    It 'rejects changed access grants before accepting staged executable content' {
        $stage=New-PilotStage $source $base $values
        Mock Assert-PilotDescriptor { throw 'access differs' }
        { Read-PilotStage $base $values $false } | Should Throw 'access differs'
    }
}

Describe 'Bounded create-new stream copy' {
    It 'rejects short or oversized data and never overwrites an existing file' {
        foreach ($length in @(1,3)) {
            $stream=[IO.MemoryStream]::new([byte[]]@(1,2))
            $destination=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
            try { { Copy-PilotStream $stream $destination $length } | Should Throw 'length differs' } finally { $stream.Dispose() }
        }
        $destination=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        Set-Content -LiteralPath $destination -Value 'retained'
        $stream=[IO.MemoryStream]::new([byte[]]@(1,2))
        try { { Copy-PilotStream $stream $destination 2 } | Should Throw } finally { $stream.Dispose() }
        (Get-Content -LiteralPath $destination) | Should Be 'retained'
    }
}
