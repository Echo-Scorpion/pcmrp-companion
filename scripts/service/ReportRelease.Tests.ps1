# Canonical manifest transitions only; no real installation or service access.
. (Join-Path $PSScriptRoot '../probes/policy-service/HostPackage.ps1')
. (Join-Path $PSScriptRoot '../probes/policy-service/update/PayloadUpdate.ps1')
. (Join-Path $PSScriptRoot 'HostReportRelease.ps1')

function New-ReportReleaseFixture {
    $paths=@('database-service/Pcmrp.CompanionDatabase.exe','enrollment/CompanionEnrollment.exe','enrollment/_internal/base_library.zip',
        'library-host/Pcmrp.LibraryWorkerHost.exe','service/Pcmrp.CompanionService.exe','setup-host/Pcmrp.CompanionSetup.exe',
        'site/bin/Pcmrp.BridgeProof.dll','view-host/Pcmrp.InventoryViewHost.exe','view-worker/InventoryViewWorker.exe',
        'view-worker/_internal/base_library.zip','worker/InventoryServiceWorker.exe','worker/_internal/base_library.zip')
    $previous=@{schema='companion-payload-1';stage='inputs-only';python=@{version='3.13.16'};postgresql=@{version='17.11'};
        runtimeLockSha256=('A'*64);buildLockSha256=('A'*64);files=@()}
    foreach($path in $paths+@('postgres/bin/postgres.exe','worker/_internal/example.dll','site/bin/existing.dll')){
        $previous.files+=@{path=$path;bytes=4;sha256=('A'*64)}
    }
    $next=($previous | ConvertTo-Json -Depth 8 | ConvertFrom-Json)
    $next.runtimeLockSha256='B'*64;$next.buildLockSha256='C'*64
    foreach($row in $next.files){if($row.path -cin $paths){$row.bytes=8;$row.sha256='B'*64}}
    foreach($path in @('document-host/Pcmrp.DocumentWorkerHost.exe','document-host/Pcmrp.DocumentWorkerHost.exe.config','document-worker/DocumentWorker.exe',
        'worker/_internal/book_builder/service/migrations/005_report_preparations.sql',
        'view-worker/_internal/book_builder/service/migrations/005_report_preparations.sql',
        'enrollment/_internal/book_builder/service/migrations/005_report_preparations.sql')){
        $next.files+=([pscustomobject]@{path=$path;bytes=10;sha256=('F'*64)})
    }
    return @{previous=($previous | ConvertTo-Json -Depth 8 | ConvertFrom-Json);next=$next}
}

Describe 'Bounded first Report release manifest admission' {
    BeforeEach {$fixture=New-ReportReleaseFixture;$previous=$fixture.previous;$next=$fixture.next}
    It 'admits only the fixed code replacements, complete pair and three identical migration resources' {
        $delta=Get-CompanionReportReleaseDelta $previous $next
        $delta.changes.Count | Should Be 12
        $delta.additions.Count | Should Be 6
        { Get-ServiceUpdateFiles $previous $next 'companion' } | Should Throw
    }
    It 'rejects unrelated or incomplete changes: <fault>' -TestCases @(
        @{fault='old-document'},@{fault='old-migration'},@{fault='missing-sql'},@{fault='partial-document'},@{fault='different-sql'},
        @{fault='postgres'},@{fault='dll'},@{fault='addition'},@{fault='alias'},@{fault='removal'},@{fault='python'},
        @{fault='postgres-version'},@{fault='lock'},@{fault='missing-host'},@{fault='missing-gateway'}
    ) {
        param($fault)
        switch -CaseSensitive ($fault){
            'old-document' {$previous.files+=([pscustomobject]@{path='document-worker/DocumentWorker.exe';bytes=4;sha256=('A'*64)})}
            'old-migration' {$previous.files+=($next.files | Where-Object path -CEQ 'worker/_internal/book_builder/service/migrations/005_report_preparations.sql')}
            'missing-sql' {$next.files=@($next.files | Where-Object path -CNE 'view-worker/_internal/book_builder/service/migrations/005_report_preparations.sql')}
            'partial-document' {$next.files=@($next.files | Where-Object path -CNE 'document-host/Pcmrp.DocumentWorkerHost.exe.config')}
            'different-sql' {($next.files | Where-Object path -CEQ 'worker/_internal/book_builder/service/migrations/005_report_preparations.sql').sha256='E'*64}
            'postgres' {($next.files | Where-Object path -CEQ 'postgres/bin/postgres.exe').sha256='E'*64}
            'dll' {($next.files | Where-Object path -CEQ 'worker/_internal/example.dll').sha256='E'*64}
            'addition' {$next.files+=([pscustomobject]@{path='worker/_internal/unreviewed.dll';bytes=4;sha256=('E'*64)})}
            'alias' {($next.files | Where-Object path -CEQ 'worker/InventoryServiceWorker.exe').path='worker/inventoryserviceworker.exe'}
            'removal' {$next.files=@($next.files | Where-Object path -CNE 'site/bin/existing.dll')}
            'python' {$next.python.version='different'}
            'postgres-version' {$next.postgresql.version='different'}
            'lock' {$next.runtimeLockSha256='unreviewed'}
            'missing-host' {($next.files | Where-Object path -CEQ 'enrollment/CompanionEnrollment.exe').sha256='A'*64;($next.files | Where-Object path -CEQ 'enrollment/CompanionEnrollment.exe').bytes=4}
            'missing-gateway' {($next.files | Where-Object path -CEQ 'site/bin/Pcmrp.BridgeProof.dll').sha256='A'*64;($next.files | Where-Object path -CEQ 'site/bin/Pcmrp.BridgeProof.dll').bytes=4}
        }
        { Get-CompanionReportReleaseDelta $previous $next } | Should Throw
    }
}
