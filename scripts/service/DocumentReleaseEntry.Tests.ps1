# Actual entry dispatch and exclusive lifecycle lock; installer itself is an
# inert fixture so no common-data package or installed service is changed.
. (Join-Path $PSScriptRoot '../probes/policy-service/HostPackage.ps1')
. (Join-Path $PSScriptRoot '../probes/policy-service/HostRuntime.ps1')
Describe 'Explicit same-schema Document refresh entry' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $service=Join-Path $fixture 'scripts/service';$shared=Join-Path $fixture 'scripts/probes/policy-service'
        $root=Join-Path $fixture 'host'
        foreach($path in @($service,(Join-Path $shared 'update'),(Join-Path $root 'admin/gateway'))){New-Item -ItemType Directory -Path $path -Force | Out-Null}
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Update-CompanionDocumentRelease.ps1') -Destination $service
        foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')){
            [IO.File]::WriteAllText((Join-Path $shared ($name+'.ps1')),'')
        }
        foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle',
            'HostSource','HostRefresh','HostSourceRetention','HostAcquisition','HostSourcePreparation','HostSourceCycle','HostWorkerUpdate','HostSourceScheduleTask','HostSourceSchedule','HostReportRelease')){
            [IO.File]::WriteAllText((Join-Path $service ($name+'.ps1')),'')
        }
        $helpers=@'
function Assert-PilotAdministrator {}
function Assert-PilotAssignedAddress {}
function Assert-PilotPath {}
function Assert-PilotDescriptor {}
function Assert-PilotSingleFile {}
function Get-CompanionInstallationRoot { 'FIXTURE' }
function Read-PilotJson { Get-Content -LiteralPath (Join-Path 'FIXTURE' 'ownership.json') -Raw | ConvertFrom-Json }
function Read-CompanionInstalledIdentity {
    param($ExpectedAddress,$ManifestSha256)
    if($ManifestSha256 -cne ('A'*64)){throw 'Unselected installed package'}
    return @{root='FIXTURE'}
}
function Restore-CompanionDocumentRelease {
    param($Journal,$Address,$PreviousSha256,$NextSha256,[switch]$BeforeStart)
    $operation=@{mode='Restore';journal=$Journal;address=$Address;previous=$PreviousSha256;next=$NextSha256}
    [IO.File]::WriteAllText((Join-Path 'FIXTURE' 'operation.json'),($operation | ConvertTo-Json))
    return @{operationSucceeded=$true}
}
function Install-CompanionDocumentRelease {
    param($Content,$Journal,$Address,$PreviousSha256,$NextSha256)
    $prior=Join-Path 'FIXTURE' 'operation.json'
    $calls=if(Test-Path -LiteralPath $prior){(Get-Content -LiteralPath $prior -Raw | ConvertFrom-Json).calls+1}else{1}
    $value=@{content=$Content;journal=$Journal;address=$Address;previous=$PreviousSha256;next=$NextSha256;calls=$calls}
    [IO.File]::WriteAllText((Join-Path 'FIXTURE' 'operation.json'),($value | ConvertTo-Json))
    return @{operationSucceeded=(-not(Test-Path -LiteralPath (Join-Path 'FIXTURE' 'fail.marker')))}
}
'@.Replace('FIXTURE',$root.Replace("'","''"))
        [IO.File]::WriteAllText((Join-Path $service 'HostDocumentRelease.ps1'),$helpers)
        $entry=Join-Path $service 'Update-CompanionDocumentRelease.ps1';$lockPath=Join-Path $root 'admin/gateway/operation.lock'
        $journalId=[guid]::NewGuid().ToString('N');$operation=Join-Path $root 'operation.json'
    }
    It 'dispatches only the selected package into a separately retained bounded journal' {
        $null=& $entry -ExpectedAddress '192.0.2.98' -PreviousSha256 ('A'*64) -NextSha256 ('B'*64) -JournalId $journalId
        $result=Get-Content -LiteralPath $operation -Raw | ConvertFrom-Json
        $packages=Join-Path ([Environment]::GetFolderPath('CommonApplicationData')) 'PCMRPCompanionPackages'
        $result.content | Should Be (Join-Path $packages ('B'*64))
        $result.journal | Should Be (Join-Path $packages ('document-release-'+$journalId))
        $result.previous | Should Be ('A'*64);$result.next | Should Be ('B'*64)
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$handle.Dispose()
    }
    It 'refuses a competing administrative operation without entering the installer' {
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try{
            { & $entry -ExpectedAddress '192.0.2.98' -PreviousSha256 ('A'*64) -NextSha256 ('B'*64) -JournalId $journalId } | Should Throw
            (Test-Path -LiteralPath $operation) | Should Be $false
        }finally{$handle.Dispose()}
    }
    It 'dispatches explicit recovery under the same lock and never enters Apply' {
        [IO.File]::WriteAllText((Join-Path $root 'ownership.json'),(@{packageIdentity=('A'*64)} | ConvertTo-Json))
        $null=& $entry -ExpectedAddress '192.0.2.98' -PreviousSha256 ('A'*64) -NextSha256 ('B'*64) -JournalId $journalId -Mode Restore
        $result=Get-Content -LiteralPath $operation -Raw | ConvertFrom-Json
        $result.mode | Should Be 'Restore'
        $result.previous | Should Be ('A'*64)
        $result.next | Should Be ('B'*64)
    }
    It 'rejects invalid or unselected intent before creating the mutation lock: <fault>' -TestCases @(
        @{fault='journal'},@{fault='previous'},@{fault='next'},@{fault='same'}
    ) {
        param($fault)
        $previous='A'*64;$next='B'*64
        switch -CaseSensitive ($fault){'journal' {$journalId='../outside'} 'previous' {$previous='C'*64} 'next' {$next='unreviewed'} 'same' {$next=$previous}}
        { & $entry -ExpectedAddress '192.0.2.98' -PreviousSha256 $previous -NextSha256 $next -JournalId $journalId } | Should Throw
        (Test-Path -LiteralPath $operation) | Should Be $false
        (Test-Path -LiteralPath $lockPath) | Should Be $false
    }
    It 'retains an unsuccessful result and releases the lock without a second installer call' {
        [IO.File]::WriteAllText((Join-Path $root 'fail.marker'),'incomplete fixture result')
        { & $entry -ExpectedAddress '192.0.2.98' -PreviousSha256 ('A'*64) -NextSha256 ('B'*64) -JournalId $journalId } | Should Throw 'incomplete'
        (Test-Path -LiteralPath $operation) | Should Be $true
        (Get-Content -LiteralPath $operation -Raw | ConvertFrom-Json).calls | Should Be 1
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$handle.Dispose()
    }
}
