# Pure package admission tests; no elevation, service, ACL or network changes.
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'HostPackage.ps1'),[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Host package syntax failed.' }
foreach ($function in $ast.FindAll({ param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) {
    . ([scriptblock]::Create($function.Extent.Text))
}

Describe 'Exact pilot payload verification' {
    BeforeEach {
        $bundle=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $payload=Join-Path $bundle 'payload'
        New-Item -ItemType Directory -Path $payload | Out-Null
        $members=@('worker/PilotServiceWorker.exe','report-worker/PilotReportWorker.exe','enrollment/PilotBackendEnrollment.exe',
            'service/Pcmrp.PilotService.exe','database-service/Pcmrp.PilotDatabase.exe','report-host/Pcmrp.ReportHost.exe',
            'setup-host/Pcmrp.PilotSetup.exe','site/bin/Pcmrp.BridgeProof.dll','postgres/bin/pg_ctl.exe','postgres/bin/initdb.exe','postgres/bin/postgres.exe')
        $files=@(foreach ($name in $members) {
            $path=Join-Path $payload $name
            New-Item -ItemType Directory -Path (Split-Path -Parent $path) -Force | Out-Null
            [IO.File]::WriteAllText($path,'inert test bytes')
            [pscustomobject]@{path=$name; bytes=16; sha256=(Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash}
        })
        $manifest=Join-Path $bundle 'payload-manifest.json'
        @{schema='pilot-payload-1'; synthetic=$true; stage='inputs-only'; files=$files} |
            ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $manifest
        $pin=(Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash
    }
    It 'verifies the manifest pin and complete member closure before use' {
        $accepted=Read-PilotPayload $payload $manifest $pin
        $accepted.files.Count | Should Be 11
    }
    It 'rejects edited manifest or binary bytes' {
        Add-Content -LiteralPath $manifest -Value ' '
        { Read-PilotPayload $payload $manifest $pin } | Should Throw 'manifest differs'
        $changedPin=(Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash
        Add-Content -LiteralPath (Join-Path $payload 'service/Pcmrp.PilotService.exe') -Value 'changed'
        { Read-PilotPayload $payload $manifest $changedPin } | Should Throw 'file differs'
    }
    It 'rejects unlisted files inside any immutable group' {
        Set-Content -LiteralPath (Join-Path $payload 'site/bin/extra.dll') -Value 'unlisted'
        { Read-PilotPayload $payload $manifest $pin } | Should Throw 'Unlisted'
    }
    It 'does not traverse retained database or Report work during installed verification' {
        New-Item -ItemType Directory -Path (Join-Path $payload 'runtime/reports') -Force | Out-Null
        Set-Content -LiteralPath (Join-Path $payload 'runtime/reports/capture.json') -Value 'retained'
        (Read-PilotPayload $payload $manifest $pin).files.Count | Should Be 11
        (Get-Content -LiteralPath (Join-Path $payload 'runtime/reports/capture.json')) | Should Be 'retained'
    }
    It 'rejects case collisions even with a newly pinned malformed manifest' {
        $bad=@{schema='pilot-payload-1'; synthetic=$true; stage='inputs-only'; files=@($files)+@($files[0])}
        $bad | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $manifest
        $badPin=(Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash
        { Read-PilotPayload $payload $manifest $badPin } | Should Throw 'duplicate'
    }
    It 'rejects missing fixed entry points even if a different file has a matching hash' {
        $files[0].path='worker/different.exe'
        Move-Item -LiteralPath (Join-Path $payload 'worker/PilotServiceWorker.exe') -Destination (Join-Path $payload 'worker/different.exe')
        @{schema='pilot-payload-1'; synthetic=$true; stage='inputs-only'; files=$files} | ConvertTo-Json -Depth 6 | Set-Content -LiteralPath $manifest
        $badPin=(Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash
        { Read-PilotPayload $payload $manifest $badPin } | Should Throw 'entry point is missing'
    }
    It 'fails closed when an additional subtree cannot be enumerated' {
        $unreadable=Join-Path $payload 'worker/unreadable'
        New-Item -ItemType Directory -Path $unreadable | Out-Null
        $unreadable=(Get-Item -LiteralPath $unreadable).FullName
        Mock Get-ChildItem { Write-Error 'Synthetic directory read failure' } -ParameterFilter { $LiteralPath -eq $unreadable }
        $ErrorActionPreference='Continue'
        { Read-PilotPayload $payload $manifest $pin } | Should Throw 'Synthetic directory read failure'
    }
}

Describe 'Bounded pilot package admission' {
    BeforeEach {
        $controls=@(foreach ($name in @('Set-UpPilotHost.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','payload-manifest.json')) {
            [pscustomobject]@{FullName=$name; Length=10; ExternalAttributes=0}
        })
    }
    It 'admits the current payload groups without relaxing the older proof package' {
        $entries=@(foreach ($name in @('Set-UpPilotHost.ps1','HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','payload-manifest.json',
            'payload/worker/PilotServiceWorker.exe','payload/database-service/Pcmrp.PilotDatabase.exe',
            'payload/postgres/bin/pg_ctl.exe','payload/enrollment/_internal/tzdata/zoneinfo/Etc/GMT+1',
            'payload/enrollment/_internal/setuptools/_vendor/jaraco/text/Lorem ipsum.txt')) {
            [pscustomobject]@{FullName=$name; Length=10; ExternalAttributes=0}
        })
        { Assert-PilotArchive ([pscustomobject]@{Entries=$entries}) } | Should Not Throw
    }
    It 'rejects traversal, devices, streams, case collisions and ambiguous trailing characters' {
        foreach ($name in @('../outside','payload/postgres/../../outside','payload/worker/x:stream','payload/worker/AUX.dll',
            'payload/worker/trailing.','payload/worker/trailing ','payload//worker/x','payload/worker/./x','PAYLOAD/worker/x','set-upPilothost.ps1')) {
            $bad=@($controls)+@([pscustomobject]@{FullName=$name; Length=1; ExternalAttributes=0})
            { Assert-PilotArchive ([pscustomobject]@{Entries=$bad}) } | Should Throw
        }
    }
    It 'rejects zip links and directories before extraction' {
        foreach ($attributes in @(1024,16,(-1610612736))) {
            $bad=@($controls)+@([pscustomobject]@{FullName='payload/worker/link'; Length=1; ExternalAttributes=$attributes})
            { Assert-PilotArchive ([pscustomobject]@{Entries=$bad}) } | Should Throw 'ordinary files'
        }
    }
    It 'rejects size/count excess and absent control files' {
        $bad=@($controls)+@([pscustomobject]@{FullName='payload/worker/large'; Length=1073741824; ExternalAttributes=0})
        { Assert-PilotArchive ([pscustomobject]@{Entries=$bad}) } | Should Throw 'expanded size'
        { Assert-PilotArchive ([pscustomobject]@{Entries=(@($controls[0])*10006)}) } | Should Throw 'Too many'
        { Assert-PilotArchive ([pscustomobject]@{Entries=@()}) } | Should Throw 'control files are missing'
    }
}
