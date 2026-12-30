# Actual entry dispatch and exclusive lifecycle lock; imported owners are inert.
Describe 'Library acquisition setup entry' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $service=Join-Path $fixture 'scripts/service';$shared=Join-Path $fixture 'scripts/probes/policy-service'
        $root=Join-Path $fixture 'host'
        foreach($directory in @($service,(Join-Path $shared 'update'),(Join-Path $root 'admin/gateway'))){
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
        }
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Install-CompanionLibraryAcquisition.ps1') -Destination $service
        foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')){
            [IO.File]::WriteAllText((Join-Path $shared ($name+'.ps1')),'')
        }
        foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
            'HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostLibraryPayload','HostReportRelease','HostDocumentRelease','HostSourceScheduleRebind','HostLibraryCredential')){
            [IO.File]::WriteAllText((Join-Path $service ($name+'.ps1')),'')
        }
        $helpers=@'
function Read-CompanionInstalledIdentity { @{root='FIXTURE'} }
function Read-CompanionInstalledOwner { @{root='FIXTURE';state=@{identities=@{app='S-1-5-80-1-2-3-4-5'}}} }
function Assert-PilotPath {}
function Assert-PilotDescriptor {}
function Assert-PilotSingleFile { if(-not(Test-Path -LiteralPath $args[0])){throw 'Missing owned file'} }
function Read-CompanionLibraryAcquisitionPlan {
    @{configurationSha256=('a'*64);sourceStateSha256=('b'*64);publicationSha256=('c'*64);
      grant=@{certificateSha256=('d'*64);beforeSha256=('e'*64);afterSha256=('f'*64)}}
}
function Install-CompanionLibraryAcquisition($Address,$Manifest) {
    [IO.File]::WriteAllText('FIXTURE/result.json',(@{address=$Address;manifest=$Manifest}|ConvertTo-Json))
    return @{installed=$true}
}
'@.Replace('FIXTURE',$root.Replace("'","''"))
        [IO.File]::WriteAllText((Join-Path $service 'HostLibraryAcquisition.ps1'),$helpers)
        $entry=Join-Path $service 'Install-CompanionLibraryAcquisition.ps1'
        $lockPath=Join-Path $root 'admin/gateway/operation.lock'
        [IO.File]::WriteAllText($lockPath,'')
        $arguments=@{ExpectedAddress='192.0.2.98';ManifestSha256=('A'*64)}
    }
    It 'passes only fixed host pins and releases the lifecycle lock' {
        $null=& $entry -Mode Install @arguments
        $result=Get-Content -LiteralPath (Join-Path $root 'result.json') -Raw | ConvertFrom-Json
        $result.address | Should Be '192.0.2.98'
        $result.manifest | Should Be ('A'*64)
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        $handle.Dispose()
    }
    It 'inspects without calling installation or creating new files' {
        $before=@(Get-ChildItem -LiteralPath $root -File -Recurse).Count
        $result=(& $entry -Mode Inspect @arguments) | ConvertFrom-Json
        $result.mutation | Should Be $false
        (Test-Path -LiteralPath (Join-Path $root 'result.json')) | Should Be $false
        @(Get-ChildItem -LiteralPath $root -File -Recurse).Count | Should Be $before
    }
    It 'refuses competing lifecycle work before installing' {
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try {
            { & $entry -Mode Install @arguments } | Should Throw
            (Test-Path -LiteralPath (Join-Path $root 'result.json')) | Should Be $false
        }finally{$handle.Dispose()}
    }
    It 'refuses a missing initial-publication lock without recreating it' {
        Remove-Item -LiteralPath $lockPath
        { & $entry -Mode Inspect @arguments } | Should Throw 'Missing owned file'
        (Test-Path -LiteralPath $lockPath) | Should Be $false
    }
}
