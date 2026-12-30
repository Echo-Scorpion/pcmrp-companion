# Actual command dispatch and lifecycle lock; file movement has its own fixtures.
Describe 'Partial library preservation entry' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $service=Join-Path $fixture 'scripts/service';$shared=Join-Path $fixture 'scripts/probes/policy-service'
        $root=Join-Path $fixture 'host'
        foreach($directory in @($service,(Join-Path $shared 'update'),(Join-Path $root 'admin/gateway'))){
            New-Item -ItemType Directory -Path $directory -Force | Out-Null
        }
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Preserve-CompanionLibraryPayload.ps1') -Destination $service
        foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')){
            [IO.File]::WriteAllText((Join-Path $shared ($name+'.ps1')),'')
        }
        foreach($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation',
            'HostGateway','HostGatewayLifecycle','HostWorkerUpdate','HostLibraryPayload')){
            [IO.File]::WriteAllText((Join-Path $service ($name+'.ps1')),'')
        }
        $helpers=@'
function Read-CompanionInstalledIdentity { @{root='FIXTURE'} }
function Assert-PilotPath {}
function Assert-PilotDescriptor {}
function Assert-PilotSingleFile { if(-not(Test-Path -LiteralPath $args[0])){throw 'Missing owned lock'} }
function Preserve-CompanionLibraryPayload($Journal,$Recovery,$Address,$Previous,$Next) {
    [IO.File]::WriteAllText('FIXTURE/result.json',(@{journal=$Journal;recovery=$Recovery;address=$Address;previous=$Previous;next=$Next}|ConvertTo-Json))
    return @{preserved=$true}
}
'@.Replace('FIXTURE',$root.Replace("'","''"))
        [IO.File]::WriteAllText((Join-Path $service 'HostLibraryPayloadRecovery.ps1'),$helpers)
        $entry=Join-Path $service 'Preserve-CompanionLibraryPayload.ps1'
        $lockPath=Join-Path $root 'admin/gateway/operation.lock';[IO.File]::WriteAllText($lockPath,'')
        $arguments=@{ExpectedAddress='192.0.2.98';PreviousSha256=('A'*64);NextSha256=('B'*64);Journal='fixed-history';Recovery='fixed-preservation'}
    }
    It 'binds the concrete history and preservation pins and releases the lock' {
        $null=& $entry @arguments
        $result=Get-Content -LiteralPath (Join-Path $root 'result.json') -Raw | ConvertFrom-Json
        $result.journal | Should Be 'fixed-history';$result.recovery | Should Be 'fixed-preservation'
        $result.previous | Should Be ('A'*64);$result.next | Should Be ('B'*64)
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None);$handle.Dispose()
    }
    It 'refuses competing lifecycle work before preservation' {
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try{{ & $entry @arguments } | Should Throw;(Test-Path -LiteralPath (Join-Path $root 'result.json')) | Should Be $false}
        finally{$handle.Dispose()}
    }
    It 'does not create a missing lifecycle lock or perform preservation' {
        [IO.File]::Move($lockPath,$lockPath+'.retained')
        { & $entry @arguments } | Should Throw 'Missing owned lock'
        (Test-Path -LiteralPath $lockPath) | Should Be $false
        (Test-Path -LiteralPath (Join-Path $root 'result.json')) | Should Be $false
    }
}
