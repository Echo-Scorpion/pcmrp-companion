# Inert local bytes only; protected-directory/ACL operations are substituted.
. (Join-Path $PSScriptRoot '../probes/policy-service/HostPackage.ps1')
. (Join-Path $PSScriptRoot '../probes/policy-service/HostSecurity.ps1')
. (Join-Path $PSScriptRoot 'HostPackage.ps1')

Describe 'Fixed Companion payload and retained staging' {
    BeforeEach {
        $script:companionCopyFailureRoot=$null
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $bundle=Join-Path $root 'bundle'; $payload=Join-Path $bundle 'payload'; $destination=Join-Path $root 'staged'
        New-Item -ItemType Directory -Path $payload -Force | Out-Null
        $members=(Get-ServicePayloadProfile 'companion').entries
        $files=@(foreach ($name in $members) {
            $path=Join-Path $payload $name.Replace('/','\')
            New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($path)) -Force | Out-Null
            [IO.File]::WriteAllText($path,'inert test bytes')
            @{path=$name;bytes=16;sha256=(Get-FileHash -LiteralPath $path).Hash}
        })
        $manifestPath=Join-Path $bundle 'payload-manifest.json'
        $manifest=@{schema='companion-payload-1';stage='inputs-only';files=$files}
        Write-PilotNewJson $manifestPath $manifest
        $pin=(Get-FileHash -LiteralPath $manifestPath).Hash
        Mock Assert-PilotDescriptor {}
        Mock New-PilotDirectory { New-Item -ItemType Directory -Path $Path | Out-Null }
    }
    It 'admits exact Companion entries and rejects the pilot schema' {
        (Read-CompanionPayload $payload $manifestPath $pin).files.Count | Should Be 11
        { Read-PilotPayload $payload $manifestPath $pin } | Should Throw
        { Read-ServicePayload $payload $manifestPath $pin 'unknown' } | Should Throw
    }
    It 'rejects any synthetic claim even when the updated manifest is pinned' {
        foreach ($value in @($false,$true,$null)) {
            $manifest.synthetic=$value
            [IO.File]::WriteAllText($manifestPath,($manifest | ConvertTo-Json -Depth 5))
            $pin=(Get-FileHash -LiteralPath $manifestPath).Hash
            { Read-CompanionPayload $payload $manifestPath $pin } | Should Throw
        }
    }
    It 'rejects a foreign or aliased payload path <name>' -TestCases @(
        @{name='report-worker/PilotReportWorker.exe'},@{name='worker/../outside'},@{name='view-worker/NUL.exe'},
        @{name='view-host/extra.dll '},@{name="view-host/file.dll`n"},@{name='view-host/sub:stream'}
    ) {
        param($name)
        { Assert-ServicePayloadName $name (Get-ServicePayloadProfile 'companion') } | Should Throw
    }
    It 'rejects unlisted bytes and changed pins before creating any destination' {
        [IO.File]::WriteAllText((Join-Path $payload 'view-host/extra.dll'),'unlisted')
        { New-CompanionPayloadStage $bundle $pin $destination } | Should Throw 'Unlisted'
        Test-Path -LiteralPath $destination | Should Be $false
        { New-CompanionPayloadStage $bundle ($pin+"`n") $destination } | Should Throw
    }
    It 'rejects hard-linked inputs before creating a destination' {
        New-Item -ItemType HardLink -Path (Join-Path $root 'alias') -Target (Join-Path $payload 'view-host/Pcmrp.InventoryViewHost.exe') | Out-Null
        { New-CompanionPayloadStage $bundle $pin $destination } | Should Throw 'unaliased'
        Test-Path -LiteralPath $destination | Should Be $false
    }
    It 'rejects an extra physical bundle member <name> outside installed immutable groups' -TestCases @(
        @{name='payload/report-worker/PilotReportWorker.exe'},@{name='payload/unexpected.bin'},
        @{name='payload/site/web.config'},@{name='unlisted.txt'}
    ) {
        param($name)
        $path=Join-Path $bundle $name.Replace('/','\')
        New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($path)) -Force | Out-Null
        [IO.File]::WriteAllText($path,'unlisted fixture')
        { New-CompanionPayloadStage $bundle $pin $destination } | Should Throw 'Unlisted'
        Test-Path -LiteralPath $destination | Should Be $false
    }
    It 'rejects an unlisted empty directory before creating a destination' {
        New-Item -ItemType Directory -Path (Join-Path $payload 'empty') | Out-Null
        { New-CompanionPayloadStage $bundle $pin $destination } | Should Throw 'Unlisted'
        Test-Path -LiteralPath $destination | Should Be $false
    }
    It 'creates a complete byte-identical stage exactly once' {
        $receipt=New-CompanionPayloadStage $bundle $pin $destination
        $receipt.files | Should Be 11
        $receipt.manifestSha256 | Should Be $pin
        Test-Path -LiteralPath (Join-Path $destination 'complete.json') | Should Be $true
        foreach ($item in $files) {
            (Get-FileHash -LiteralPath (Join-Path $destination ('payload/'+$item.path))).Hash | Should Be $item.sha256
        }
        { New-CompanionPayloadStage $bundle $pin $destination } | Should Throw 'already exists'
    }
    It 'stages a complete additive drawing worker without weakening the original profile' {
        foreach ($name in ((Get-ServicePayloadProfile 'companion').optionalCapabilities | Where-Object { $_.name -ceq 'drawing acquisition' }).entries) {
            $path=Join-Path $payload $name.Replace('/','\')
            New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($path)) -Force | Out-Null
            [IO.File]::WriteAllText($path,'inert drawing fixture')
            $manifest.files+=@{path=$name;bytes=(Get-Item -LiteralPath $path).Length;sha256=(Get-FileHash -LiteralPath $path).Hash}
        }
        [IO.File]::WriteAllText($manifestPath,($manifest | ConvertTo-Json -Depth 5))
        $pin=(Get-FileHash -LiteralPath $manifestPath).Hash
        (New-CompanionPayloadStage $bundle $pin $destination).files | Should Be 14
        { Assert-PilotPayloadName 'library-worker/LibraryWorker.exe' } | Should Throw
        [IO.File]::WriteAllText((Join-Path $payload 'library-worker/extra.dll'),'unlisted')
        { Read-CompanionPayload $payload $manifestPath $pin } | Should Throw 'Unlisted'
    }
    It 'rejects every partial drawing capability <missing>' -TestCases @(
        @{missing='library-host/Pcmrp.LibraryWorkerHost.exe'},@{missing='library-host/Pcmrp.LibraryWorkerHost.exe.config'},
        @{missing='library-worker/LibraryWorker.exe'}
    ) {
        param($missing)
        foreach ($name in ((Get-ServicePayloadProfile 'companion').optionalCapabilities | Where-Object { $_.name -ceq 'drawing acquisition' }).entries) {
            if ($name -ceq $missing) { continue }
            $path=Join-Path $payload $name.Replace('/','\')
            New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($path)) -Force | Out-Null
            [IO.File]::WriteAllText($path,'fixture')
            $manifest.files+=@{path=$name;bytes=7;sha256=(Get-FileHash -LiteralPath $path).Hash}
        }
        [IO.File]::WriteAllText($manifestPath,($manifest | ConvertTo-Json -Depth 5))
        $pin=(Get-FileHash -LiteralPath $manifestPath).Hash
        { New-CompanionPayloadStage $bundle $pin $destination } | Should Throw 'Incomplete'
        Test-Path -LiteralPath $destination | Should Be $false
    }
    It 'rejects even an empty unlisted installed drawing group' {
        New-Item -ItemType Directory -Path (Join-Path $payload 'library-worker') | Out-Null
        { Read-CompanionPayload $payload $manifestPath $pin } | Should Throw 'Unlisted'
    }
    It 'retains an incomplete copy and blocks another attempt' {
        $script:companionCopyFailureRoot=$destination+[IO.Path]::DirectorySeparatorChar
        Mock Copy-PilotStream { throw 'synthetic copy failure' } -ParameterFilter {
            $script:companionCopyFailureRoot -and $Target.StartsWith($script:companionCopyFailureRoot,[StringComparison]::Ordinal) -and
                [IO.Path]::GetFileName($Target) -ceq 'Pcmrp.InventoryViewHost.exe'
        }
        { New-CompanionPayloadStage $bundle $pin $destination } | Should Throw 'copy failure'
        Test-Path -LiteralPath (Join-Path $destination 'stage.launch.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $destination 'complete.json') | Should Be $false
        { New-CompanionPayloadStage $bundle $pin $destination } | Should Throw 'already exists'
    }
    It 'admits complete document execution independently <capability>' -TestCases @(
        @{capability='documents';members=@('document-host/Pcmrp.DocumentWorkerHost.exe','document-host/Pcmrp.DocumentWorkerHost.exe.config','document-worker/DocumentWorker.exe');expected=14},
        @{capability='documents and drawings';members=@('document-host/Pcmrp.DocumentWorkerHost.exe','document-host/Pcmrp.DocumentWorkerHost.exe.config','document-worker/DocumentWorker.exe','library-host/Pcmrp.LibraryWorkerHost.exe','library-host/Pcmrp.LibraryWorkerHost.exe.config','library-worker/LibraryWorker.exe');expected=17}
    ) {
        param($capability,$members,$expected)
        foreach ($name in $members) {
            $path=Join-Path $payload $name.Replace('/','\')
            New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($path)) -Force | Out-Null
            [IO.File]::WriteAllText($path,'inert document fixture')
            $manifest.files+=@{path=$name;bytes=(Get-Item -LiteralPath $path).Length;sha256=(Get-FileHash -LiteralPath $path).Hash}
        }
        [IO.File]::WriteAllText($manifestPath,($manifest | ConvertTo-Json -Depth 5))
        $pin=(Get-FileHash -LiteralPath $manifestPath).Hash
        (New-CompanionPayloadStage $bundle $pin $destination).files | Should Be $expected
        { Assert-PilotPayloadName 'document-worker/DocumentWorker.exe' } | Should Throw
    }
    It 'refuses partial document execution before staging <missing>' -TestCases @(
        @{missing='document-host/Pcmrp.DocumentWorkerHost.exe'},@{missing='document-host/Pcmrp.DocumentWorkerHost.exe.config'},@{missing='document-worker/DocumentWorker.exe'}
    ) {
        param($missing)
        foreach ($name in @('document-host/Pcmrp.DocumentWorkerHost.exe','document-host/Pcmrp.DocumentWorkerHost.exe.config','document-worker/DocumentWorker.exe')) {
            if ($name -ceq $missing) { continue }
            $path=Join-Path $payload $name.Replace('/','\')
            New-Item -ItemType Directory -Path ([IO.Path]::GetDirectoryName($path)) -Force | Out-Null
            [IO.File]::WriteAllText($path,'fixture')
            $manifest.files+=@{path=$name;bytes=7;sha256=(Get-FileHash -LiteralPath $path).Hash}
        }
        [IO.File]::WriteAllText($manifestPath,($manifest | ConvertTo-Json -Depth 5))
        $pin=(Get-FileHash -LiteralPath $manifestPath).Hash
        { New-CompanionPayloadStage $bundle $pin $destination } | Should Throw 'Incomplete'
        Test-Path -LiteralPath $destination | Should Be $false
    }
    It 'rejects an empty unlisted installed document group' {
        New-Item -ItemType Directory -Path (Join-Path $payload 'document-worker') | Out-Null
        { Read-CompanionPayload $payload $manifestPath $pin } | Should Throw 'Unlisted'
    }
    It 'rejects overlapping paths and a parent whose protection is unverified' {
        { New-CompanionPayloadStage $bundle $pin (Join-Path $bundle 'inside') } | Should Throw 'overlap'
        Mock Assert-PilotDescriptor { throw 'unexpected existing grants' }
        { New-CompanionPayloadStage $bundle $pin $destination } | Should Throw 'grants'
        Test-Path -LiteralPath $destination | Should Be $false
    }

}
