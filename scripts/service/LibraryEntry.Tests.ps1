# Entry dispatch and real exclusive lock, with every privileged boundary inert.
Describe 'Library installation shares the gateway lifetime lock' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $service=Join-Path $fixture 'scripts/service';$shared=Join-Path $fixture 'scripts/probes/policy-service'
        $root=Join-Path $fixture 'host'
        foreach ($path in @($service,(Join-Path $shared 'update'),(Join-Path $root 'admin/gateway'))) {
            New-Item -ItemType Directory -Path $path -Force | Out-Null
        }
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Install-CompanionLibrary.ps1') -Destination $service
        foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis','Set-UpPilotHost','update/PayloadUpdate')) {
            [IO.File]::WriteAllText((Join-Path $shared ($name+'.ps1')),'')
        }
        foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostSetup','HostLifecycle','HostInstallation','HostGateway','HostGatewayLifecycle','HostWorkerUpdate')) {
            [IO.File]::WriteAllText((Join-Path $service ($name+'.ps1')),'')
        }
        $helpers=@'
function Read-CompanionInstalledIdentity { @{root='FIXTURE'} }
function Assert-PilotPath {}
function Assert-PilotDescriptor {}
function Assert-PilotSingleFile {}
function Install-CompanionLibraryRead($Address,$Manifest,$Attempt,$Request,$Generation) {
    $value=@{address=$Address;manifest=$Manifest;attempt=$Attempt;request=$Request;generation=$Generation}
    [IO.File]::WriteAllText('FIXTURE/result.json',($value | ConvertTo-Json))
    return $value
}
'@.Replace('FIXTURE',$root.Replace("'","''"))
        [IO.File]::WriteAllText((Join-Path $service 'HostLibrary.ps1'),$helpers)
        $entry=Join-Path $service 'Install-CompanionLibrary.ps1'
        $lockPath=Join-Path $root 'admin/gateway/operation.lock'
        $arguments=@{ExpectedAddress='192.0.2.98';ManifestSha256=('A'*64);Attempt=('b'*32);RequestSha256=('c'*64);GenerationId=('d'*64)}
    }
    It 'passes only the exact selected pins and releases its held lock' {
        $null=& $entry @arguments
        $result=Get-Content -LiteralPath (Join-Path $root 'result.json') -Raw | ConvertFrom-Json
        $result.address | Should Be $arguments.ExpectedAddress
        $result.manifest | Should Be $arguments.ManifestSha256
        $result.attempt | Should Be $arguments.Attempt
        $result.request | Should Be $arguments.RequestSha256
        $result.generation | Should Be $arguments.GenerationId
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::Open,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        $handle.Dispose()
    }
    It 'refuses a competing lifecycle operation before any mutation' {
        $handle=[IO.FileStream]::new($lockPath,[IO.FileMode]::CreateNew,[IO.FileAccess]::ReadWrite,[IO.FileShare]::None)
        try {
            { & $entry @arguments } | Should Throw
            (Test-Path -LiteralPath (Join-Path $root 'result.json')) | Should Be $false
        } finally { $handle.Dispose() }
    }
}
