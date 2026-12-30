# Closed same-schema transition, with no host, database or operational inputs.
. (Join-Path $PSScriptRoot '../probes/policy-service/HostPackage.ps1')
. (Join-Path $PSScriptRoot 'HostRuntime.ps1')
. (Join-Path $PSScriptRoot 'HostDocumentRelease.ps1')

function New-DocumentReleaseFixture([string]$Kind='runtime') {
    $changed=@('document-host/Pcmrp.DocumentWorkerHost.exe','document-worker/DocumentWorker.exe','document-worker/_internal/base_library.zip',
        'enrollment/CompanionEnrollment.exe','enrollment/_internal/base_library.zip','view-worker/InventoryViewWorker.exe',
        'view-worker/_internal/base_library.zip','worker/InventoryServiceWorker.exe','worker/_internal/base_library.zip')
    $old=@{schema='companion-payload-1';stage='inputs-only';python=@{version='3.13.16'};postgresql=@{version='17.11'};
        runtimeLockSha256=('A'*64);buildLockSha256=('B'*64);files=@()}
    foreach($name in $changed+@('document-host/Pcmrp.DocumentWorkerHost.exe.config','postgres/bin/postgres.exe',
        'worker/_internal/book_builder/service/migrations/005_report_preparations.sql','site/bin/Pcmrp.BridgeProof.dll')){
        $old.files+=@{path=$name;bytes=4;sha256=('A'*64)}
    }
    $old=$old | ConvertTo-Json -Depth 8 | ConvertFrom-Json
    $next=$old | ConvertTo-Json -Depth 8 | ConvertFrom-Json
    $selected=if($Kind -ceq 'gateway'){@('site/bin/Pcmrp.BridgeProof.dll')}else{$changed}
    foreach($row in $next.files){if($row.path -cin $selected){$row.bytes=8;$row.sha256='B'*64}}
    return @{old=$old;next=$next}
}

Describe 'Same-schema existing Document payload admission' {
    BeforeEach {$fixture=New-DocumentReleaseFixture;$old=$fixture.old;$next=$fixture.next}
    It 'admits the complete existing nine-member refresh without additions' {
        $delta=Get-CompanionDocumentReleaseDelta $old $next
        $delta.changes.Count | Should Be 9
        $delta.additions.Count | Should Be 0
    }
    It 'admits a gateway-only document route correction without changing frozen workers' {
        $fixture=New-DocumentReleaseFixture 'gateway'
        $delta=Get-CompanionDocumentReleaseDelta $fixture.old $fixture.next
        $delta.changes.Count | Should Be 1
        $delta.changes[0].path | Should Be 'site/bin/Pcmrp.BridgeProof.dll'
        $delta.additions.Count | Should Be 0
    }
    It 'admits the complete runtime and gateway pair together' {
        ($next.files | Where-Object path -CEQ 'site/bin/Pcmrp.BridgeProof.dll').sha256='C'*64
        $delta=Get-CompanionDocumentReleaseDelta $old $next
        $delta.changes.Count | Should Be 10
        $delta.additions.Count | Should Be 0
    }
    It 'refuses an empty or expanded gateway correction: <fault>' -TestCases @(
        @{fault='empty'},@{fault='partial-runtime'},@{fault='configuration'}
    ) {
        param($fault)
        $fixture=New-DocumentReleaseFixture 'gateway';$old=$fixture.old;$next=$fixture.next
        switch -CaseSensitive ($fault){
            'empty' {($next.files | Where-Object path -CEQ 'site/bin/Pcmrp.BridgeProof.dll').sha256='A'*64;($next.files | Where-Object path -CEQ 'site/bin/Pcmrp.BridgeProof.dll').bytes=4}
            'partial-runtime' {$next.files[0].sha256='C'*64}
            'configuration' {($next.files | Where-Object path -CEQ 'document-host/Pcmrp.DocumentWorkerHost.exe.config').sha256='C'*64}
        }
        {Get-CompanionDocumentReleaseDelta $old $next} | Should Throw
    }
    It 'refuses incomplete, unrelated or contract-changing content: <fault>' -TestCases @(
        @{fault='missing-change'},@{fault='config-change'},@{fault='schema-change'},@{fault='runtime-lock'},@{fault='build-lock'},
        @{fault='python'},@{fault='postgresql'},@{fault='sql'},@{fault='partial-runtime-gateway'},@{fault='addition'},@{fault='removal'},
        @{fault='duplicate-old'},@{fault='duplicate-next'},@{fault='alias'},@{fault='missing-old-config'},@{fault='extra-field'}
    ) {
        param($fault)
        switch -CaseSensitive ($fault){
            'missing-change' {$next.files[0].bytes=4;$next.files[0].sha256='A'*64}
            'config-change' {($next.files | Where-Object path -CEQ 'document-host/Pcmrp.DocumentWorkerHost.exe.config').sha256='C'*64}
            'schema-change' {$next.schema='companion-payload-2'}
            'runtime-lock' {$next.runtimeLockSha256='C'*64}
            'build-lock' {$next.buildLockSha256='C'*64}
            'python' {$next.python.version='changed'}
            'postgresql' {$next.postgresql.version='changed'}
            'sql' {($next.files | Where-Object path -Like '*.sql').sha256='C'*64}
            'partial-runtime-gateway' {($next.files | Where-Object path -CEQ 'site/bin/Pcmrp.BridgeProof.dll').sha256='C'*64;$next.files[0].sha256='A'*64;$next.files[0].bytes=4}
            'addition' {$next.files+=([pscustomobject]@{path='worker/_internal/extra.dll';bytes=4;sha256=('C'*64)})}
            'removal' {$next.files=@($next.files | Where-Object path -CNE 'postgres/bin/postgres.exe')}
            'duplicate-old' {$old.files+=($old.files[0])}
            'duplicate-next' {$next.files+=($next.files[0])}
            'alias' {$next.files[0].path=$next.files[0].path.ToUpperInvariant()}
            'missing-old-config' {$old.files=@($old.files | Where-Object path -CNE 'document-host/Pcmrp.DocumentWorkerHost.exe.config');$next.files=@($next.files | Where-Object path -CNE 'document-host/Pcmrp.DocumentWorkerHost.exe.config')}
            'extra-field' {$next | Add-Member -NotePropertyName unreviewed -NotePropertyValue $true}
        }
        {Get-CompanionDocumentReleaseDelta $old $next} | Should Throw
    }
}

Describe 'Book worker dependency admission' {
    It 'admits only the complete seven-file Book dependency addition with a full runtime update' {
        $fixture=New-DocumentReleaseFixture
        foreach($name in @(Get-CompanionBookWorkerDependencies)){
            $fixture.next.files+=([pscustomobject]@{path=$name;bytes=8;sha256=('B'*64)})
        }
        $delta=Get-CompanionDocumentReleaseDelta $fixture.old $fixture.next
        $delta.changes.Count | Should Be 9
        $delta.additions.Count | Should Be 7
        $fixture.next.files=@($fixture.next.files | Select-Object -SkipLast 1)
        {Get-CompanionDocumentReleaseDelta $fixture.old $fixture.next} | Should Throw
    }
    It 'refuses adding the Book files to a gateway-only update' {
        $fixture=New-DocumentReleaseFixture 'gateway'
        foreach($name in @(Get-CompanionBookWorkerDependencies)){
            $fixture.next.files+=([pscustomobject]@{path=$name;bytes=8;sha256=('B'*64)})
        }
        {Get-CompanionDocumentReleaseDelta $fixture.old $fixture.next} | Should Throw
    }
}
