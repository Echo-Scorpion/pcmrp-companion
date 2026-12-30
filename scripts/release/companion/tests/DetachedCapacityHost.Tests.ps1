# Exercise fixed Windows evidence using only synthetic names. Never register a
# service, task, site, certificate or HTTP.sys endpoint in these tests.
. (Join-Path $PSScriptRoot 'DetachedCapacityHost.ps1')
function New-PilotIisManager { throw 'A synthetic IIS reader is required.' }
$launcherPath = Join-Path $PSScriptRoot 'Start-DetachedCapacityGateway.ps1'
$helperPath = Join-Path $PSScriptRoot 'DetachedCapacityHost.ps1'

Describe 'Machine IIS rehearsal host evidence' {
    BeforeEach {
        $script:roots = @()
        $script:services = @('Schedule','WAS')
        $script:tasks = @()
        $script:locations = @()
        $script:folder = [pscustomobject]@{}
        $script:folder | Add-Member ScriptMethod GetTasks {
            param($flags)
            if ($flags -ne 1) { throw 'Hidden tasks must be inspected.' }
            return ,$script:tasks
        }
        $script:scheduler = [pscustomobject]@{}
        $script:scheduler | Add-Member ScriptMethod Connect {}
        $script:scheduler | Add-Member ScriptMethod GetFolder {
            param($path)
            if ($path -cne '\') { throw 'Wrong task folder.' }
            return $script:folder
        }
        $script:config = [pscustomobject]@{}
        $script:config | Add-Member ScriptMethod GetLocationPaths { return $script:locations }
        $script:manager = [pscustomobject]@{Sites=@{}; ApplicationPools=@{}}
        $script:manager | Add-Member ScriptMethod GetApplicationHostConfiguration { return $script:config }
        $script:manager | Add-Member ScriptMethod Dispose {}
        Mock Test-DetachedNativeAdministrator { $true }
        Mock Get-ChildItem { throw 'Unknown inspection path.' }
        Mock Get-ChildItem { $script:roots } -ParameterFilter {
            $LiteralPath -eq [Environment]::GetFolderPath('CommonApplicationData') -and $Filter -ceq 'PCMRP*' -and $Name -and $Force
        }
        Mock Get-ChildItem { $script:services } -ParameterFilter {
            $LiteralPath -ceq 'Registry::HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Services' -and $Name
        }
        Mock New-Object { $script:scheduler } -ParameterFilter { $ComObject -ceq 'Schedule.Service' }
        Mock New-PilotIisManager { $script:manager }
    }
    It 'allows a standalone host, including an unrelated workstation client and unrelated IIS fixtures' {
        $script:roots = @('PCMRPCompanion')
        $script:services = @('W3SVC','PCMRPCompanionExample')
        $script:tasks = @(@{Name='Employee Desktop Update'})
        $script:manager.Sites['Companion-Capacity-test'] = $true
        (Get-DetachedCapacityHostDecision).status | Should Be 'standalone'
    }
    It 'defers for either installation root, even without a usable enrollment' {
        foreach ($leaf in 'PCMRPCompanionService','PCMRPSourceReader') {
            $script:roots = @($leaf)
            (Get-DetachedCapacityHostDecision).reason | Should Be 'companion-installation'
        }
        Assert-MockCalled New-PilotIisManager -Times 0 -Exactly -Scope It
    }
    It 'recognizes either service registration without requiring a running service' {
        foreach ($name in 'PCMRPCompanion','PCMRPCompanionDatabase') {
            $script:services = @($name)
            (Get-DetachedCapacityHostDecision).reason | Should Be 'companion-service'
        }
    }
    It 'recognizes the automatic schedule and private source reader even when disabled and hidden' {
        foreach ($name in 'PCMRP-Companion-Source-abc','PCMRP-Source-Reader-abc') {
            $script:tasks = @(@{Name=$name;Enabled=$false;Hidden=$true})
            (Get-DetachedCapacityHostDecision).reason | Should Be 'companion-source-task'
        }
    }
    It 'recognizes a surviving site, pool, root location or employee location independently' {
        foreach ($collection in $script:manager.Sites,$script:manager.ApplicationPools) {
            $collection['PCMRP-Companion'] = $true
            (Get-DetachedCapacityHostDecision).reason | Should Be 'companion-iis'
            $collection.Clear()
        }
        foreach ($location in 'PCMRP-Companion','PCMRP-Companion/employee') {
            $script:locations = @($location)
            (Get-DetachedCapacityHostDecision).reason | Should Be 'companion-iis'
        }
    }
    It 'defers on unavailable evidence and returns only a public reason' {
        Mock New-PilotIisManager { throw 'private exception detail' }
        $result = Get-DetachedCapacityHostDecision
        $result.status | Should Be 'deferred'
        $result.reason | Should Be 'host-inspection-unavailable'
        ($result | ConvertTo-Json) | Should Not Match 'private exception detail'
    }
    It 'defers when the hidden task inventory cannot be read, even if IIS is empty' {
        Mock New-Object { throw 'Task Scheduler unavailable' } -ParameterFilter { $ComObject -ceq 'Schedule.Service' }
        (Get-DetachedCapacityHostDecision).reason | Should Be 'host-inspection-unavailable'
        Assert-MockCalled New-PilotIisManager -Times 0 -Exactly -Scope It
    }
    It 'defers on an unexpectedly empty Windows service registration store' {
        $script:services = @()
        (Get-DetachedCapacityHostDecision).reason | Should Be 'host-inspection-unavailable'
    }
}

Describe 'Machine IIS rehearsal entry points' {
    BeforeEach {
        $script:testsDir = [IO.Directory]::CreateDirectory((Join-Path $TestDrive 'kit/scripts/release/companion/tests')).FullName
        $hostHelpers = [IO.Directory]::CreateDirectory((Join-Path $TestDrive 'kit/scripts/probes/policy-service')).FullName
        foreach ($helper in 'HostPackage','HostSecurity','HostRuntime','HostIis') {
            [IO.File]::WriteAllText((Join-Path $hostHelpers ($helper+'.ps1')),'')
        }
        # Run the actual launcher, with deterministic read-only OS evidence in
        # its staged helper. No real machine service or IIS mutation command is supplied.
        $script:entry = Join-Path $script:testsDir 'Start-DetachedCapacityGateway.ps1'
        [IO.File]::Copy($launcherPath,$script:entry,$true)
        $script:hostHelper = Join-Path $script:testsDir 'DetachedCapacityHost.ps1'
        [IO.File]::Copy($helperPath,$script:hostHelper,$true)
        [IO.File]::AppendAllText($script:hostHelper,[Environment]::NewLine+@'
function Test-DetachedNativeAdministrator { return $true }
function Test-DetachedCompanionRoot { return $true }
'@)
        $script:powershell = Join-Path ([Environment]::GetFolderPath('System')) 'WindowsPowerShell/v1.0/powershell.exe'
        $script:fixture = Join-Path $TestDrive 'companion-capacity-owned'
    }
    It 'defers preflight and direct setup before reading or creating a fixture' {
        $reply = & $script:powershell -NoProfile -NonInteractive -File $script:entry -Preflight
        $LASTEXITCODE | Should Be 75
        ($reply | ConvertFrom-Json).reason | Should Be 'companion-installation'
        $reply = & $script:powershell -NoProfile -NonInteractive -File $script:entry -Directory $script:fixture
        $LASTEXITCODE | Should Be 75
        ($reply | ConvertFrom-Json).status | Should Be 'deferred'
        [IO.Directory]::Exists($script:fixture) | Should Be $false
    }
    It 'allows standalone preflight and still requires an actual fixture for setup' {
        [IO.File]::AppendAllText($script:hostHelper,[Environment]::NewLine+@'
function Test-DetachedCompanionRoot { return $false }
function Test-DetachedCompanionService { return $false }
function Test-DetachedCompanionTask { return $false }
function Test-DetachedCompanionIis { return $false }
'@)
        $reply = & $script:powershell -NoProfile -NonInteractive -File $script:entry -Preflight
        $LASTEXITCODE | Should Be 0
        ($reply | ConvertFrom-Json).reason | Should Be 'standalone-host'
        $null = & $script:powershell -NoProfile -NonInteractive -File $script:entry -Directory $script:fixture 2>&1
        $LASTEXITCODE | Should Be 1
        [IO.Directory]::Exists($script:fixture) | Should Be $false
    }
    It 'allows idempotent cleanup on a shared host and refuses a foreign ownership marker' {
        $null = [IO.Directory]::CreateDirectory($script:fixture)
        $acl = Get-Acl -LiteralPath $script:fixture
        $acl.SetAccessRuleProtection($true,$false)
        $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new(
            [Security.Principal.WindowsIdentity]::GetCurrent().User,'FullControl','ContainerInherit,ObjectInherit','None','Allow'))
        Set-Acl -LiteralPath $script:fixture -AclObject $acl
        $instance = [guid]::NewGuid().ToString('N')
        $metadata = @{instance=$instance;publicPort=55001;backendPort=55002;publicThumbprint=('A'*40);signerThumbprint=('B'*40);backendCertificateSha256=('C'*64)}
        [IO.File]::WriteAllText((Join-Path $script:fixture 'gateway.json'),($metadata | ConvertTo-Json))
        $null = & $script:powershell -NoProfile -NonInteractive -File $script:entry -Directory $script:fixture -Stop
        $LASTEXITCODE | Should Be 0
        $marker = Join-Path $script:fixture 'owned-iis.json'
        $foreign = @{instance=[guid]::NewGuid().ToString('N');directory=$script:fixture} | ConvertTo-Json
        [IO.File]::WriteAllText($marker,$foreign)
        $errorText = & $script:powershell -NoProfile -NonInteractive -File $script:entry -Directory $script:fixture -Stop 2>&1 | Out-String
        $LASTEXITCODE | Should Be 1
        $errorText | Should Match 'Test ownership changed'
        [IO.File]::ReadAllText($marker) | Should Be $foreign
    }
}
