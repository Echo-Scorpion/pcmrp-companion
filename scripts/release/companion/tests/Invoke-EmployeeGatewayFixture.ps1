#requires -Version 5.1
#requires -RunAsAdministrator
[CmdletBinding()]
param([Parameter(Mandatory=$true)][scriptblock]$RunTest)
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows' -or !$env:RUNNER_TEMP) {
    throw 'Employee setup acceptance requires the disposable hosted Windows runner.'
}
$repository=(Resolve-Path (Join-Path $PSScriptRoot '../../../..')).Path
. (Join-Path $PSScriptRoot 'EmployeeFixtureNetwork.ps1')
$metadata=Get-Content -LiteralPath (Join-Path $env:RUNNER_TEMP 'signed-workstation-fixture/fixture.json') -Raw | ConvertFrom-Json
if ($metadata.address -cne (Get-EmployeeFixtureAddress) -or $metadata.tlsThumbprint -cnotmatch '^[A-F0-9]{40}$') { throw 'Unexpected setup fixture.' }
$leaf=Get-Item -LiteralPath ('Cert:\LocalMachine\My\'+$metadata.tlsThumbprint)
$sha=[Security.Cryptography.SHA256]::Create()
try { $hash=[BitConverter]::ToString($sha.ComputeHash($leaf.RawData)).Replace('-','') } finally { $sha.Dispose() }
if ($hash -cne $metadata.certificateSha256 -or -not $leaf.HasPrivateKey) { throw 'Fixture TLS does not match Setup enrollment.' }
foreach ($name in @('HostPackage','HostSecurity','HostRuntime','HostIis')) {
    . (Join-Path $repository ('scripts/probes/policy-service/'+$name+'.ps1'))
}
$project=Join-Path $repository 'scripts/probes/service-bridge/iis/BridgeHandler.csproj'
& dotnet restore $project --locked-mode
if ($LASTEXITCODE) { throw 'IIS gateway restore failed.' }
& dotnet build $project -c Release --no-restore
if ($LASTEXITCODE) { throw 'IIS gateway build failed.' }

$features=Install-WindowsFeature Web-Server,Web-Asp-Net45,Web-Windows-Auth,Web-IP-Security -IncludeManagementTools
if (-not $features.Success) { throw 'IIS features unavailable in the acceptance VM.' }
$name='PCMRP-Companion'
$manager=New-PilotIisManager
try {
    if ($manager.Sites[$name] -or $manager.ApplicationPools[$name]) { throw 'Fixture gateway already exists.' }
} finally { $manager.Dispose() }

$directory=Join-Path $env:RUNNER_TEMP ('employee-gateway-'+[guid]::NewGuid().ToString('N'))
$null=New-Item -ItemType Directory -Path $directory
$identity=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
& icacls $directory /inheritance:r /grant:r ('*'+$identity+':(OI)(CI)(F)') '*S-1-5-18:(OI)(CI)(F)' | Out-Null
if ($LASTEXITCODE) { throw 'Private fixture directory permissions failed.' }
$originalPythonPath=$env:PYTHONPATH
$poolOwned=$false
$backend=$null
$signer=$null
try {
    New-OwnedIisPool $name
    $poolOwned=$true
    $poolIdentity=([Security.Principal.NTAccount]::new('IIS AppPool',$name)).Translate([Security.Principal.SecurityIdentifier])
    $site=Join-Path $directory 'site'
    $bin=Join-Path $site 'bin'
    $null=New-Item -ItemType Directory -Path $bin -Force
    $compiled=Join-Path (Split-Path -Parent $project) 'bin/Release/net481'
    Get-ChildItem -LiteralPath $compiled -File -Filter '*.dll' | Copy-Item -Destination $bin
    & icacls $site /grant ("*"+$poolIdentity.Value+':(OI)(CI)(RX)') | Out-Null
    if ($LASTEXITCODE) { throw 'Gateway fixture site permissions failed.' }
    $signer=New-SelfSignedCertificate -Subject 'CN=Companion hosted employee request signer' -CertStoreLocation Cert:\LocalMachine\My -KeyExportPolicy NonExportable -KeyAlgorithm RSA -KeyLength 2048 -Provider 'Microsoft Software Key Storage Provider' -KeyUsage DigitalSignature -NotAfter (Get-Date).AddHours(3)
    [IO.File]::WriteAllBytes((Join-Path $directory 'gateway.cer'),$signer.RawData)
    $rsa=[Security.Cryptography.X509Certificates.RSACertificateExtensions]::GetRSAPrivateKey($signer)
    try { $keyPath=Join-Path $env:ProgramData ('Microsoft/Crypto/Keys/'+$rsa.Key.UniqueName) } finally { $rsa.Dispose() }
    & icacls $keyPath /grant ("*"+$poolIdentity.Value+':(R)') | Out-Null
    if ($LASTEXITCODE) { throw 'Fixture request signer permissions failed.' }

    $utf8=[Text.UTF8Encoding]::new($false)
    $accounts=@(foreach ($username in @('fixture.employee','fixture.second')) {
        $random=[byte[]]::new(32); $rng=[Security.Cryptography.RandomNumberGenerator]::Create()
        try { $rng.GetBytes($random) } finally { $rng.Dispose() }
        [pscustomobject]@{username=$username;temporaryPassword=[Convert]::ToBase64String($random);part='COMP'}
    })
    [IO.File]::WriteAllText((Join-Path $directory 'accounts.json'),(@{instance=$metadata.instance;employees=$accounts}|ConvertTo-Json -Depth 4),$utf8)
    $env:PYTHONPATH=Join-Path $repository 'python'
    $python=Join-Path $env:pythonLocation 'python.exe'
    if (!(Test-Path -LiteralPath $python -PathType Leaf)) { throw 'The fixture requires the hosted setup-python interpreter.' }
    & $python -c 'import dbf, psycopg, uvicorn, jwt; from pilot_tests.test_source_publication import generation'
    if ($LASTEXITCODE) { throw 'The hosted Python environment is missing service test dependencies.' }
    $scriptPath=Join-Path $PSScriptRoot 'employee_gateway_backend.py'
    $arguments='"'+$scriptPath+'" "'+$directory+'"'
    $backend=Start-Process -FilePath $python -ArgumentList $arguments -WindowStyle Hidden -PassThru -RedirectStandardError (Join-Path $directory 'worker-errors.txt') -RedirectStandardOutput (Join-Path $directory 'worker-output.txt')
    $ready=Join-Path $directory 'backend.ready'
    $deadline=[DateTime]::UtcNow.AddMinutes(4)
    while (-not (Test-Path -LiteralPath $ready)) {
        if ($backend.HasExited -or [DateTime]::UtcNow -gt $deadline) {
            $phaseFile=Join-Path $directory 'worker.phase'
            $phase='Python startup'
            if (Test-Path -LiteralPath $phaseFile) { $phase=[IO.File]::ReadAllText($phaseFile) }
            if ($phase -cnotin @('Python startup','test certificate','PostgreSQL initialization','service enrollment',
                                  'synthetic source publication','employee provisioning','HTTPS startup')) { $phase='unavailable' }
            $diagnostic=Get-Content -LiteralPath (Join-Path $directory 'worker-errors.txt') |
                Where-Object { $_ -cmatch '^Fixture worker failed \[[A-Za-z]+\](?: [A-Za-z0-9_.-]+:[0-9]+){1,5}$' } | Select-Object -Last 1
            throw ('Private fixture worker stopped during '+$phase+'. '+$diagnostic)
        }
        Start-Sleep -Milliseconds 300
    }
    $backendPin=[IO.File]::ReadAllText($ready)
    $enrollment=@{address=$metadata.address;publicCertificate=$leaf.Thumbprint;signingCertificate=$signer.Thumbprint;backendCertificate=$backendPin}
    [IO.File]::WriteAllText((Join-Path $site 'audience.txt'),('urn:pcmrp:companion:'+([guid]$metadata.instance).ToString('N')),$utf8)
    [IO.File]::WriteAllText((Join-Path $site 'web.config'),(Get-PilotWebConfig $directory $enrollment 'companion'),$utf8)
    New-PilotIisSite $directory $enrollment 'companion'
    $manager=New-PilotIisManager
    try {
        $access=$manager.GetApplicationHostConfiguration().GetSection('system.webServer/security/ipSecurity',$name)
        $access['allowUnlisted']=$false
        $addresses=$access.GetCollection()
        $addresses.Clear()
        $local=$addresses.CreateElement('add')
        $local['ipAddress']=$metadata.address
        $local['allowed']=$true
        $addresses.Add($local)
        $manager.CommitChanges()
        Assert-PilotIisConfiguration $manager $directory $enrollment 'companion'
        $null=$manager.ApplicationPools[$name].Start()
        $null=$manager.Sites[$name].Start()
    } finally { $manager.Dispose() }
    $seed=[pscustomobject]@{username=$accounts[0].username;temporaryPassword=$accounts[0].temporaryPassword;part='COMP';second=$accounts[1]}
    & $RunTest $seed
} finally {
    $env:PYTHONPATH=$originalPythonPath
    $cleanup=[Collections.Generic.List[string]]::new()
    if ($poolOwned) {
        try {
            $manager=New-PilotIisManager
            try {
                if ($manager.Sites[$name]) { $manager.Sites.Remove($manager.Sites[$name]) }
                if ($manager.ApplicationPools[$name]) { $manager.ApplicationPools.Remove($manager.ApplicationPools[$name]) }
                foreach ($location in @(($name+'/employee'),$name)) {
                    $configuration=$manager.GetApplicationHostConfiguration()
                    if ($configuration.GetLocationPaths() -ccontains $location) { $configuration.RemoveLocationPath($location) }
                }
                $manager.CommitChanges()
            } finally { $manager.Dispose() }
        } catch { $cleanup.Add('IIS') }
    }
    if ($backend) {
        try {
            [IO.File]::WriteAllText((Join-Path $directory 'stop'),'stop')
            if (-not $backend.WaitForExit(45000)) { $backend.Kill(); $cleanup.Add('worker shutdown') }
            if ($backend.ExitCode) { $cleanup.Add('worker exit') }
        } catch { $cleanup.Add('worker') }
    }
    if ($signer) { try { Remove-Item -LiteralPath ('Cert:\LocalMachine\My\'+$signer.Thumbprint) -DeleteKey } catch { $cleanup.Add('signer') } }
    $resolved=(Resolve-Path -LiteralPath $directory).Path
    if ((Split-Path -Parent $resolved) -ine (Resolve-Path -LiteralPath $env:RUNNER_TEMP).Path -or
        (Split-Path -Leaf $resolved) -cnotmatch '^employee-gateway-[0-9a-f]{32}$') { throw 'Unexpected fixture cleanup target.' }
    try { Remove-Item -LiteralPath $resolved -Recurse -Force } catch { $cleanup.Add('private fixture files') }
    if ($cleanup.Count) { throw ('Employee gateway fixture cleanup failed for '+($cleanup -join ', ')) }
}
