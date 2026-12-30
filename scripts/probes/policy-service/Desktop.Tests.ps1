# Own files and mocked certificate store only; never launches an app or sign-in prompt.
$desktopSource=Join-Path $PSScriptRoot 'Start-PilotDesktop.ps1'
$desktopTemplate=Join-Path $PSScriptRoot 'Open-Desktop.ps1.template'
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Start-PilotDesktop.ps1'),[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Desktop launcher syntax failed.' }
foreach ($function in $ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]},$true)) {
    . ([scriptblock]::Create($function.Extent.Text))
}

Describe 'Companion employee sign-in' {
    It 'uses the selected employee on the enrolled server' {
        Mock Read-Host { 'Pat Lee' }
        Read-CompanionSignInAccount 'OFFICE' | Should Be 'OFFICE\Pat Lee'
    }
    It 'preserves an explicitly qualified company account' {
        Mock Read-Host { 'COMPANY\Pat' }
        Read-CompanionSignInAccount 'OFFICE' | Should Be 'COMPANY\Pat'
    }
    It 'cancels without substituting a shared account' {
        Mock Read-Host { '' }
        Read-CompanionSignInAccount 'OFFICE' | Should BeNullOrEmpty
    }
    It 'requires an unambiguous Windows account' {
        Mock Read-Host { 'COMPANY\Pat\Other' }
        $failure=$null
        try { $null=Read-CompanionSignInAccount 'OFFICE' } catch { $failure=$_.Exception.Message }
        $failure | Should Be 'Enter a personal Windows account in SERVER\username or DOMAIN\username form.'
    }
    It 'passes a single intact worker command and opens its exact kit when paths contain spaces' {
        $wrapper=Join-Path $TestDrive "employee's installed launcher.ps1"
        $kit=Join-Path $TestDrive 'PCMRP Companion Side-by-side Trial'
        [IO.File]::WriteAllText($wrapper,@'
param([string]$KitDirectory,[string]$Mode,[string]$Rendering)
@{kit=$KitDirectory;mode=$Mode;rendering=$Rendering} | ConvertTo-Json -Compress
'@)
        $command=Get-PilotDesktopLaunchCommand $wrapper 'software' ($kit+'\')
        $start=New-PilotDesktopSignInStartInfo 'OFFICE\Pat Lee' $command
        $start.FileName | Should Be "$env:windir\System32\runas.exe"
        $start.UseShellExecute | Should Be $false
        $start.RedirectStandardInput | Should Be $false

        # Substitute a native argument reader for runas; no sign-in prompt or credentials.
        $reader=Join-Path $TestDrive 'read arguments.ps1'
        [IO.File]::WriteAllText($reader,'ConvertTo-Json -InputObject $args -Compress')
        $start.FileName="$env:windir\System32\WindowsPowerShell\v1.0\powershell.exe"
        $start.Arguments='-NoProfile -NonInteractive -File "'+$reader+'" '+$start.Arguments
        $start.RedirectStandardOutput=$true
        $first=[Diagnostics.Process]::Start($start)
        try {
            $received=$first.StandardOutput.ReadToEnd() | ConvertFrom-Json
            $first.WaitForExit()
            $first.ExitCode | Should Be 0
        } finally { $first.Dispose() }
        $received.Count | Should Be 3
        $received[0] | Should Be '/netonly'
        $received[1] | Should Be '/user:OFFICE\Pat Lee'
        $received[2] | Should Be $command

        $start.Arguments=$received[2].Substring('powershell.exe '.Length)
        $worker=[Diagnostics.Process]::Start($start)
        try {
            $completed=$worker.StandardOutput.ReadToEnd() | ConvertFrom-Json
            $worker.WaitForExit()
            $worker.ExitCode | Should Be 0
        } finally { $worker.Dispose() }
        $completed.kit | Should Be $kit
        $completed.mode | Should Be 'Worker'
        $completed.rendering | Should Be 'software'
    }
}

Describe 'Retained laptop enrollment' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $config=[pscustomobject]@{schema='pilot-desktop-1';instanceId='17000000-0000-4000-8000-000000000001';serverAddress='10.20.30.40';port=18448;certificate=@{sha256=('B'*64)}}
        # Certificate store is a public OS boundary, never touched by these tests.
        Mock Get-PilotDesktopTrust { return $script:trusted }
        Mock Add-PilotDesktopTrust {
            Test-Path -LiteralPath (Join-Path $Root 'trust.json') | Should Be $true
            $script:trusted=$true
        }
        $script:trusted=$false
    }
    It 'records exact trust ownership and creates native enrollment before admitting launch' {
        $result=Enable-PilotDesktop $config $root
        $result.enrollmentVerified | Should Be $true
        $saved=Get-Content -LiteralPath (Join-Path $root 'enrollment.json') -Raw | ConvertFrom-Json
        $saved.version | Should Be 1
        $saved.host | Should Be '10.20.30.40'
        $saved.port | Should Be 18448
        $saved.certificateSha256 | Should Be ('B'*64)
        $saved.instanceId | Should Be '17000000-0000-4000-8000-000000000001'
        ([IO.File]::ReadAllBytes((Join-Path $root 'enrollment.json')))[0] | Should Be 123
        (Get-Content -LiteralPath (Join-Path $root 'trust.json') -Raw | ConvertFrom-Json).added | Should Be $true
        Assert-MockCalled Add-PilotDesktopTrust -Times 1 -Exactly -Scope It
    }
    It 'preserves preexisting trust and reuses only the same complete enrollment' {
        $script:trusted=$true
        $first=Enable-PilotDesktop $config $root
        $second=Enable-PilotDesktop $config $root
        $first.trustAddedByEnrollment | Should Be $false
        $second.enrollmentVerified | Should Be $true
        Assert-MockCalled Add-PilotDesktopTrust -Times 0 -Exactly -Scope It
    }
    It 'resumes a failed owned trust add without replacing enrollment or claiming success early' {
        Mock Add-PilotDesktopTrust { throw 'Trust store write failed.' }
        { Enable-PilotDesktop $config $root } | Should Throw 'Trust store write failed'
        Test-Path -LiteralPath (Join-Path $root 'enrollment.json') | Should Be $false
        Test-Path -LiteralPath (Join-Path $root 'trust.json') | Should Be $true
        Mock Add-PilotDesktopTrust { $script:trusted=$true }
        (Enable-PilotDesktop $config $root).enrollmentVerified | Should Be $true
    }
    It 'rejects a different instance before adding or restoring trust' {
        $null=Enable-PilotDesktop $config $root
        $script:trusted=$false
        $config.instanceId='be2bf58f-5e94-4e86-a55a-c61ea4c65c09'
        { Enable-PilotDesktop $config $root } | Should Throw 'Retained desktop ownership differs'
        Assert-MockCalled Add-PilotDesktopTrust -Times 1 -Exactly -Scope It
    }
    It 'refuses changed routing after a failed first trust import' {
        Mock Add-PilotDesktopTrust { throw 'Trust store write failed.' }
        { Enable-PilotDesktop $config $root } | Should Throw 'Trust store write failed'
        $config.serverAddress='10.20.30.41'
        Mock Add-PilotDesktopTrust { $script:trusted=$true }
        { Enable-PilotDesktop $config $root } | Should Throw 'Retained desktop ownership differs'
        Test-Path -LiteralPath (Join-Path $root 'enrollment.json') | Should Be $false
        Assert-MockCalled Add-PilotDesktopTrust -Times 1 -Exactly -Scope It
    }
    It 'rejects changed native routing without overwriting or adding trust' {
        $null=Enable-PilotDesktop $config $root
        $path=Join-Path $root 'enrollment.json'
        [IO.File]::WriteAllText($path,'{"host":"different"}')
        $script:trusted=$false
        { Enable-PilotDesktop $config $root } | Should Throw 'Retained native enrollment differs'
        [IO.File]::ReadAllText($path) | Should Be '{"host":"different"}'
        Assert-MockCalled Add-PilotDesktopTrust -Times 1 -Exactly -Scope It
    }
    It 'does not recreate missing preexisting trust under new ownership' {
        $script:trusted=$true
        $null=Enable-PilotDesktop $config $root
        $script:trusted=$false
        { Enable-PilotDesktop $config $root } | Should Throw 'Preexisting pilot trust is missing'
        Assert-MockCalled Add-PilotDesktopTrust -Times 0 -Exactly -Scope It
    }
    It 'requires successful trust readback before creating native enrollment' {
        Mock Add-PilotDesktopTrust {}
        { Enable-PilotDesktop $config $root } | Should Throw 'Pilot certificate trust could not be verified'
        Test-Path -LiteralPath (Join-Path $root 'enrollment.json') | Should Be $false
    }
}

Describe 'Separate stockroom desktop profiles' {
    BeforeEach {
        $kit=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        New-Item -ItemType Directory -Path $kit | Out-Null
        $manifest=Join-Path $kit 'package.json'
        $root=Join-Path $kit 'profile'
        $user='S-1-5-21-4-5-6-1001'; $other='S-1-5-21-4-5-6-1002'
        $package=@{schema='pilot-desktop-2';synthetic=$true;instanceId='17000000-0000-4000-8000-000000000001';
            serverAddress='10.20.30.40';port=18448;vmAccount='TESTVM\Recorder';profileSid=$user;
            certificate=@{file='public.cer'};executable=@{file='inert.exe'}}
        foreach ($member in @($package.certificate,$package.executable)) {
            $path=Join-Path $kit $member.file
            [IO.File]::WriteAllText($path,'inert')
            $member.sha256=(Get-FileHash -LiteralPath $path).Hash
        }
        Mock Read-PilotDesktopCertificate { [IO.MemoryStream]::new() }
        Mock Assert-PilotDesktopOwnership {}
        Mock New-PilotDesktopDirectory { New-Item -ItemType Directory -Path $Root | Out-Null }
        Mock Get-PilotDesktopTrust { $true }
        Mock Add-PilotDesktopTrust { throw 'Unexpected trust import' }
    }
    It 'uses only the preassigned account under its own Windows profile' {
        Write-PilotDesktopNewJson $manifest $package
        $hash=(Get-FileHash -LiteralPath $manifest).Hash
        $config=Read-PilotDesktopPackage $manifest $hash
        Assert-PilotDesktopProfile $config $user $root
        { Assert-PilotDesktopProfile $config $other $root } | Should Throw 'different Windows profile'
        $info=New-PilotDesktopSignInStartInfo $config.vmAccount 'inert command'
        $info.Arguments | Should Be '/netonly "/user:TESTVM\Recorder" "inert command"'
        { Read-PilotDesktopPackage $manifest $hash 'companion' } | Should Throw 'Unexpected synthetic desktop package'
        Test-Path -LiteralPath $root | Should Be $false
    }
    It 'rejects a missing or malformed local identity and any supplied role or server SID' {
        foreach ($bad in @($null,'','S-1-5-18','S-1-5-21-4-5-6-01','S-1-5-21-4-5-6-4294967296')) {
            $package.profileSid=$bad
            [IO.File]::WriteAllText($manifest,($package | ConvertTo-Json))
            # Out-of-range subauthorities can also throw directly from SecurityIdentifier.
            $rejected=$false
            try { $null=Read-PilotDesktopPackage $manifest (Get-FileHash -LiteralPath $manifest).Hash }
            catch { $rejected=$true }
            $rejected | Should Be $true
        }
        $package.profileSid=$user
        foreach ($key in @('role','stockroomSid','allowedSid')) {
            $changed=$package.Clone(); $changed[$key]='unexpected'
            [IO.File]::WriteAllText($manifest,($changed | ConvertTo-Json))
            { Read-PilotDesktopPackage $manifest (Get-FileHash -LiteralPath $manifest).Hash } | Should Throw 'personal pilot desktop package'
        }
        Assert-MockCalled Read-PilotDesktopCertificate -Scope It -Exactly 0
    }
    It 'refuses a changed account or downgraded package before trust is reused' {
        Write-PilotDesktopNewJson $manifest $package
        $config=Read-PilotDesktopPackage $manifest (Get-FileHash -LiteralPath $manifest).Hash
        New-Item -ItemType Directory -Path $root | Out-Null
        $trust=Join-Path $root 'trust.json'
        $record=@{schema='pilot-desktop-trust-2';instanceId=$config.instanceId;host=$config.serverAddress;port=18448;
            certificateSha256=$config.certificate.sha256;added=$false;profileSid=$user;vmAccount=$config.vmAccount}
        Write-PilotDesktopNewJson $trust $record
        $hash=(Get-FileHash -LiteralPath $trust).Hash
        $config.vmAccount='TESTVM\Approver'
        { Assert-PilotDesktopProfile $config $user $root } | Should Throw 'ownership differs'
        { Enable-PilotDesktop $config $root } | Should Throw 'ownership differs'
        $config.schema='pilot-desktop-1'
        { Enable-PilotDesktop $config $root } | Should Throw 'ownership differs'
        Assert-MockCalled Get-PilotDesktopTrust -Scope It -Exactly 0
        (Get-FileHash -LiteralPath $trust).Hash | Should Be $hash
        Test-Path -LiteralPath (Join-Path $root 'enrollment.json') | Should Be $false
    }
    It 'never accepts an unbound workstation profile or an ambiguous account' {
        foreach ($bad in @('.\Recorder','TESTVM\..','Recorder','TESTVM\Recorder" /savecred','TESTVM\A\B')) {
            $package.vmAccount=$bad
            [IO.File]::WriteAllText($manifest,($package | ConvertTo-Json))
            { Read-PilotDesktopPackage $manifest (Get-FileHash -LiteralPath $manifest).Hash } | Should Throw 'personal pilot desktop package'
        }
        $package.vmAccount='TESTVM\Recorder'
        $package.schema='pilot-desktop-1'
        [IO.File]::WriteAllText($manifest,($package | ConvertTo-Json))
        { Read-PilotDesktopPackage $manifest (Get-FileHash -LiteralPath $manifest).Hash } | Should Throw 'Unexpected desktop identity field'
        Assert-MockCalled Read-PilotDesktopCertificate -Scope It -Exactly 0
    }
    It 'pins two distinct profile accounts while keeping the native route identical and free of identity fields' {
        $routes=@()
        foreach ($person in @(@{profile=$user;account='TESTVM\Recorder'},@{profile=$other;account='TESTVM\Approver'})) {
            $profileRoot=Join-Path $kit $person.profile
            $package.profileSid=$person.profile; $package.vmAccount=$person.account
            [IO.File]::WriteAllText($manifest,($package | ConvertTo-Json))
            $config=Read-PilotDesktopPackage $manifest (Get-FileHash -LiteralPath $manifest).Hash
            Assert-PilotDesktopProfile $config $person.profile $profileRoot
            (Enable-PilotDesktop $config $profileRoot).enrollmentVerified | Should Be $true
            $owner=Get-Content -LiteralPath (Join-Path $profileRoot 'trust.json') -Raw | ConvertFrom-Json
            $owner.schema | Should Be 'pilot-desktop-trust-2'
            $owner.profileSid | Should Be $person.profile
            $owner.vmAccount | Should Be $person.account
            Assert-PilotDesktopProfile $config $person.profile $profileRoot
            (Enable-PilotDesktop $config $profileRoot).enrollmentVerified | Should Be $true
            $routes+=([IO.File]::ReadAllText((Join-Path $profileRoot 'enrollment.json')))
        }
        $routes[0] | Should Be $routes[1]
        $native=$routes[0] | ConvertFrom-Json
        ($native.PSObject.Properties.Name -join ',') | Should Be 'version,instanceId,host,port,certificateSha256'
        $native.version | Should Be 1
        $native.port | Should Be 18448
        $native.instanceId | Should Be $package.instanceId
    }
    It 'preserves policy-only and ordinary Companion routes without introducing a profile selector' {
        $package.Remove('profileSid')
        foreach ($surface in @('pilot','companion')) {
            $profileRoot=Join-Path $kit $surface
            $package.schema=$surface+'-desktop-1'; $package.synthetic=($surface -ceq 'pilot')
            $package.port=if ($package.synthetic) { 18448 } else { 18449 }
            [IO.File]::WriteAllText($manifest,($package | ConvertTo-Json))
            $config=Read-PilotDesktopPackage $manifest (Get-FileHash -LiteralPath $manifest).Hash $surface
            (Enable-PilotDesktop $config $profileRoot $surface).enrollmentVerified | Should Be $true
            (Enable-PilotDesktop $config $profileRoot $surface).enrollmentVerified | Should Be $true
            $trust=Get-Content -LiteralPath (Join-Path $profileRoot 'trust.json') -Raw | ConvertFrom-Json
            $trust.schema | Should Be ($surface+'-desktop-trust-1')
            @($trust.PSObject.Properties).Count | Should Be 6
            $native=Get-Content -LiteralPath (Join-Path $profileRoot 'enrollment.json') -Raw | ConvertFrom-Json
            $native.port | Should Be $package.port
            if ($package.synthetic) { $native.version | Should Be 1 }
            else { $native.contract | Should Be 'companion-v1'; $native.version | Should Be 2 }
        }
    }
}

Describe 'Synthetic laptop enrollment package' {
    BeforeEach {
        $manifest=Join-Path $TestDrive 'package.json'
        $package=@{schema='pilot-desktop-1';synthetic=$true;instanceId='17000000-0000-4000-8000-000000000001';serverAddress='10.20.30.40';port=18448;vmAccount='TESTVM\Tester';certificate=@{file='../server.cer';sha256=('A'*64)}}
    }
    It 'rejects changed manifest bytes before decoding the package' {
        $manifest=Join-Path $TestDrive 'package.json'
        [IO.File]::WriteAllText($manifest,'{}')
        { Read-PilotDesktopPackage $manifest ('A'*64) } | Should Throw 'Desktop package bytes changed'
    }
    It 'quotes the worker script as literal text and enforces the Windows command limit' {
        $command=Get-PilotDesktopLaunchCommand "C:\synthetic space\user's pilot.ps1"
        $encoded=($command -split ' ')[-1]
        [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($encoded)) | Should Be "& 'C:\synthetic space\user''s pilot.ps1' -Mode Worker"
        { Get-PilotDesktopLaunchCommand ('C:\'+('long'*100)+'.ps1') } | Should Throw 'length limit'
    }
    It 'rejects private service ports and public Internet routing before using any certificate' {
        foreach ($port in @(18446,18447,443)) {
            $package.port=$port
            [IO.File]::WriteAllText($manifest,($package | ConvertTo-Json))
            { Read-PilotDesktopPackage $manifest (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash } | Should Throw 'Unexpected synthetic desktop package'
        }
        $package.port=18448; $package.serverAddress='8.8.8.8'
        [IO.File]::WriteAllText($manifest,($package | ConvertTo-Json))
        { Read-PilotDesktopPackage $manifest (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash } | Should Throw 'Unexpected synthetic desktop package'
    }
    It 'rejects certificate traversal before reading its content' {
        [IO.File]::WriteAllText($manifest,($package | ConvertTo-Json))
        { Read-PilotDesktopPackage $manifest (Get-FileHash -LiteralPath $manifest -Algorithm SHA256).Hash } | Should Throw 'Unexpected desktop member path'
    }
    It 'checks the same certificate bytes that would be imported' {
        $certificate=Join-Path $TestDrive 'changed.cer'
        [IO.File]::WriteAllText($certificate,'changed, not a certificate')
        { Read-PilotDesktopCertificate @{certificate=@{path=$certificate;sha256=('C'*64)}} } | Should Throw 'Pilot certificate bytes changed'
    }
}

Describe 'Independent pilot browser startup' {
    It 'starts the original and secondary cache in the same process context without changing the parent environment' {
        $secondary=Join-Path ([IO.Path]::GetFullPath($TestDrive)) 'second browser'
        $script:desktopStarts=@()
        Mock Start-PilotDesktopProcess {
            $script:desktopStarts+=,$StartInfo
            return (100+$script:desktopStarts.Count)
        }
        $original=$env:WEBVIEW2_USER_DATA_FOLDER
        $processes=@(Start-PilotDesktopPair 'C:\retained pilot\pilot.exe' $secondary)
        $processes.Count | Should Be 2
        $processes[0] | Should Be 101
        $processes[1] | Should Be 102
        $desktopStarts[0].EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER'] | Should Be $original
        $desktopStarts[1].EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER'] | Should Be $secondary
        $env:WEBVIEW2_USER_DATA_FOLDER | Should Be $original
        foreach ($start in $desktopStarts) {
            $start.FileName | Should Be 'C:\retained pilot\pilot.exe'
            $start.Arguments | Should Be '--pcmrp-pilot'
            $start.UseShellExecute | Should Be $false
            $start.UserName | Should BeNullOrEmpty
        }
        Test-Path -LiteralPath $secondary | Should Be $false
    }
    It 'refuses an inherited override that would share the secondary cache again' {
        $original=$env:WEBVIEW2_USER_DATA_FOLDER
        $secondary=Join-Path $TestDrive 'second browser'
        try {
            $env:WEBVIEW2_USER_DATA_FOLDER=$secondary.ToUpperInvariant()+'\'
            Mock Start-PilotDesktopProcess { throw 'Must not launch.' }
            { Start-PilotDesktopPair 'C:\pilot.exe' $secondary } | Should Throw 'same browser cache'
            Assert-MockCalled Start-PilotDesktopProcess -Times 0 -Exactly -Scope It
        } finally { $env:WEBVIEW2_USER_DATA_FOLDER=$original }
    }
}

Describe 'Opt-in Companion software rendering' {
    BeforeEach {
        $script:renderingStarts=@()
        Mock Start-PilotDesktopProcess { $script:renderingStarts+=,$StartInfo;456 }
    }
    It 'sets only child process arguments for both retained Companion profiles' {
        $oldArguments=$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
        try {
            $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$null
            $secondary=Join-Path ([IO.Path]::GetFullPath($TestDrive)) 'software-second'
            $null=Start-PilotDesktopPair 'C:\fixture\Companion.exe' $secondary 'companion' 'software'
            $renderingStarts.Count | Should Be 2
            foreach($start in $renderingStarts) {
                $start.EnvironmentVariables['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] | Should Be '--disable-gpu'
                $start.Arguments | Should Be '--pcmrp-service'
                $start.UseShellExecute | Should Be $false
                $start.UserName | Should BeNullOrEmpty
            }
            $renderingStarts[1].EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER'] | Should Be $secondary
            $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS | Should BeNullOrEmpty
            Test-Path -LiteralPath $secondary | Should Be $false
        } finally { $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$oldArguments }
    }
    It 'refuses to replace inherited browser arguments in software mode' {
        $oldArguments=$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
        try {
            $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--fixture-existing'
            { Start-PilotDesktopPair 'C:\fixture\Companion.exe' (Join-Path $TestDrive 'second') 'companion' 'software' } | Should Throw 'inherited browser arguments'
            $renderingStarts.Count | Should Be 0
            $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS | Should Be '--fixture-existing'
        } finally { $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$oldArguments }
    }
    It 'retains inherited browser arguments when default rendering is selected' {
        $oldArguments=$env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS
        try {
            $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS='--fixture-existing'
            $null=Start-PilotDesktopPair 'C:\fixture\Companion.exe' (Join-Path $TestDrive 'second') 'companion'
            foreach($start in $renderingStarts) {
                $start.EnvironmentVariables['WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS'] | Should Be '--fixture-existing'
            }
            $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS | Should Be '--fixture-existing'
        } finally { $env:WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=$oldArguments }
    }
    It 'rejects software rendering for the separate synthetic pilot' {
        { Start-PilotDesktopPair 'C:\fixture\Pilot.exe' (Join-Path $TestDrive 'second') 'pilot' 'software' } | Should Throw 'only for Companion'
        $renderingStarts.Count | Should Be 0
    }
    It 'preserves the explicit rendering choice through the authenticated worker bootstrap' {
        $command=Get-PilotDesktopLaunchCommand 'C:\fixture\Open-Companion.ps1' 'software'
        $bootstrap=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String(($command -split ' ')[-1]))
        $bootstrap | Should Be "& 'C:\fixture\Open-Companion.ps1' -Mode Worker -Rendering software"
        $default=Get-PilotDesktopLaunchCommand 'C:\fixture\Open-Companion.ps1'
        $defaultBootstrap=[Text.Encoding]::Unicode.GetString([Convert]::FromBase64String(($default -split ' ')[-1]))
        $defaultBootstrap | Should Be "& 'C:\fixture\Open-Companion.ps1' -Mode Worker"
    }
    It 'forwards the explicit rendering choice through the verified wrapper' {
        $bundle=Join-Path $TestDrive 'rendering wrapper'
        $null=New-Item -ItemType Directory -Path $bundle
        $client=Join-Path $bundle 'Start-Desktop.ps1'
        $stub=@'
param($Mode,$Profile,$Rendering,$ManifestPath,$ExpectedManifestSha256,$WrapperPath)
@{mode=$Mode;profile=$Profile;rendering=$Rendering;manifest=$ManifestPath;wrapper=$WrapperPath}|ConvertTo-Json
'@
        [IO.File]::WriteAllText($client,$stub)
        $wrapper=Join-Path $bundle 'Open-Desktop.ps1'
        $template=[IO.File]::ReadAllText($desktopTemplate).Replace('LAUNCHER_SHA',(Get-FileHash -LiteralPath $client).Hash).Replace('MANIFEST_SHA',('A'*64)).Replace('DESKTOP_PROFILE','companion')
        [IO.File]::WriteAllText($wrapper,$template)
        $record=& $wrapper -Mode Worker -Rendering software | ConvertFrom-Json
        $record.mode | Should Be 'Worker'
        $record.profile | Should Be 'companion'
        $record.rendering | Should Be 'software'
        $record.manifest | Should Be ([IO.Path]::Combine([IO.Path]::GetFullPath($bundle),'package.json'))
        $record.wrapper | Should Be ([IO.Path]::GetFullPath($wrapper))
    }
    It 'preserves prior positional package admission when rendering is omitted' {
        $manifest=Join-Path $TestDrive 'positional-invalid-package.json'
        [IO.File]::WriteAllText($manifest,'{}')
        $wrapper=Join-Path $TestDrive 'unused-wrapper.ps1'
        { & $desktopSource 'CheckOnly' 'companion' $manifest ('A'*64) $wrapper } | Should Throw 'Desktop package bytes changed'
    }
}

Describe 'Separate Companion desktop profile' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $config=[pscustomobject]@{instanceId='17000000-0000-4000-8000-000000000001';serverAddress='10.20.30.40';port=18449;certificate=@{sha256=('B'*64)}}
        $script:trusted=$false
        Mock Get-PilotDesktopTrust { $script:trusted }
        Mock Add-PilotDesktopTrust { $script:trusted=$true }
    }
    It 'writes only the explicit Companion native profile and distinct trust record' {
        $result=Enable-PilotDesktop $config $root 'companion'
        $result.enrollmentVerified | Should Be $true
        $saved=Get-Content -LiteralPath (Join-Path $root 'enrollment.json') -Raw | ConvertFrom-Json
        $saved.version | Should Be 2
        $saved.contract | Should Be 'companion-v1'
        $saved.port | Should Be 18449
        (Get-Content -LiteralPath (Join-Path $root 'trust.json') -Raw | ConvertFrom-Json).schema | Should Be 'companion-desktop-trust-1'
        Assert-MockCalled Add-PilotDesktopTrust -Exactly 1 -Scope It -ParameterFilter { $Profile -ceq 'companion' }
        (Enable-PilotDesktop $config $root 'companion').enrollmentVerified | Should Be $true
        { Enable-PilotDesktop $config $root } | Should Throw 'Retained desktop ownership differs'
    }
    It 'cannot adopt a retained synthetic pilot enrollment as Companion' {
        $config.port=18448
        $null=Enable-PilotDesktop $config $root
        $config.port=18449
        $script:trusted=$false
        { Enable-PilotDesktop $config $root 'companion' } | Should Throw 'Retained desktop ownership differs'
        Assert-MockCalled Add-PilotDesktopTrust -Exactly 1 -Scope It
    }
    It 'launches both clients in service mode with independent caches' {
        $script:starts=@()
        Mock Start-PilotDesktopProcess { $script:starts+=,$StartInfo;123 }
        $secondary=Join-Path ([IO.Path]::GetFullPath($TestDrive)) 'companion-second'
        $null=Start-PilotDesktopPair 'C:\fixture\Companion.exe' $secondary 'companion'
        $script:starts.Count | Should Be 2
        foreach ($start in $script:starts) {
            $start.Arguments | Should Be '--pcmrp-service'
            $start.UserName | Should BeNullOrEmpty
        }
        $script:starts[1].EnvironmentVariables['WEBVIEW2_USER_DATA_FOLDER'] | Should Be $secondary
    }
    It 'rejects cross-profile packages before certificate import or app launch' {
        $manifest=Join-Path $TestDrive 'companion-package.json'
        $package=@{schema='companion-desktop-1';synthetic=$false;instanceId=$config.instanceId;
            serverAddress=$config.serverAddress;port=18449;vmAccount='TESTVM\Tester';
            certificate=@{file='server.cer';sha256='A'*64};executable=@{file='client.exe';sha256='B'*64}}
        foreach ($name in @('server.cer','client.exe')) { [IO.File]::WriteAllText((Join-Path $TestDrive $name),'fixture') }
        foreach ($name in @('certificate','executable')) { $package[$name].sha256=(Get-FileHash -LiteralPath (Join-Path $TestDrive $package[$name].file)).Hash }
        Mock Read-PilotDesktopCertificate { [IO.MemoryStream]::new() }
        [IO.File]::WriteAllText($manifest,($package | ConvertTo-Json -Depth 5))
        $hash=(Get-FileHash -LiteralPath $manifest).Hash
        (Read-PilotDesktopPackage $manifest $hash 'companion').port | Should Be 18449
        { Read-PilotDesktopPackage $manifest $hash } | Should Throw 'Unexpected'
        $package.port=18450
        [IO.File]::WriteAllText($manifest,($package | ConvertTo-Json -Depth 5))
        { Read-PilotDesktopPackage $manifest (Get-FileHash -LiteralPath $manifest).Hash 'companion' } | Should Throw 'Unexpected'
        Assert-MockCalled Add-PilotDesktopTrust -Exactly 0 -Scope It
    }
    It 'uses distinct fixed certificate and application identities' {
        $pilot=Get-OwnedDesktopProfile 'pilot'
        $service=Get-OwnedDesktopProfile 'companion'
        $service.subject | Should Be 'CN=PCMRP Companion TLS'
        $service.identifier | Should Be 'com.compass.pcmrp-companion-preview'
        $service.folder | Should Be 'service'
        $pilot.identifier | Should Be 'com.compass.pcmrp-synthetic-pilot'
        { Get-OwnedDesktopProfile 'production' } | Should Throw 'Unknown'
    }
}

Describe 'Desktop bootstrap with unavailable inherited module discovery' {
    It 'loads its engine modules before package validation in initial and worker invocations' {
        $bundle=Join-Path $TestDrive 'module bootstrap'
        $null=New-Item -ItemType Directory -Path $bundle
        $client=Join-Path $bundle 'Start-Desktop.ps1'
        Copy-Item -LiteralPath $desktopSource -Destination $client
        # Deliberately wrong manifest hash stops before certificate trust or runas.
        [IO.File]::WriteAllText((Join-Path $bundle 'package.json'),'{}')
        $wrapper=Join-Path $bundle 'Open-Desktop.ps1'
        $template=[IO.File]::ReadAllText($desktopTemplate).Replace('LAUNCHER_SHA',(Get-FileHash -LiteralPath $client).Hash).Replace('MANIFEST_SHA',('A'*64)).Replace('DESKTOP_PROFILE','companion')
        [IO.File]::WriteAllText($wrapper,$template)
        foreach ($mode in @('CheckOnly','Worker')) {
            $command=@'
$PSModuleAutoLoadingPreference='None'
$ErrorActionPreference='Stop'
try {
    & 'WRAPPER_PATH' -Mode 'INVOCATION_MODE'
    throw 'Unexpected package admission.'
} catch {
    if ($_.Exception.Message -cne 'Desktop package bytes changed.') { throw }
}

foreach ($name in @('Get-FileHash','Get-Item','Get-Acl')) {
    $command=Get-Command -Name $name -ErrorAction Stop
    if (-not $command.Module.Path.StartsWith($PSHOME+'\',[StringComparison]::OrdinalIgnoreCase)) {
        throw 'A required command did not come from this engine.'
    }
}
[Console]::WriteLine('Bootstrap verified; invalid package refused before sign-in.')
'@
            $command=$command.Replace('WRAPPER_PATH',$wrapper.Replace("'","''")).Replace('INVOCATION_MODE',$mode)
            $start=[Diagnostics.ProcessStartInfo]::new()
            $start.FileName="$env:windir\System32\WindowsPowerShell\v1.0\powershell.exe"
            $start.Arguments='-NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -EncodedCommand '+[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($command))
            $start.UseShellExecute=$false
            $start.CreateNoWindow=$true
            $start.RedirectStandardOutput=$true
            $start.RedirectStandardError=$true
            $start.EnvironmentVariables['PSModulePath']=Join-Path $bundle 'unavailable-modules'
            $process=[Diagnostics.Process]::Start($start)
            try {
                $output=$process.StandardOutput.ReadToEndAsync()
                $errors=$process.StandardError.ReadToEndAsync()
                if (-not $process.WaitForExit(20000)) { throw 'Read-only bootstrap check timed out.' }
                if ($process.ExitCode -ne 0) { throw ('Bootstrap child failed: '+$errors.Result) }
                $output.Result.Trim() | Should Be 'Bootstrap verified; invalid package refused before sign-in.'
                $errors.Result | Should BeNullOrEmpty
                $process.ExitCode | Should Be 0
            } finally { $process.Dispose() }
        }
    }
}

Describe 'Fresh desktop certificate readback' {
    BeforeEach {
        $script:trustPresent=$false
        $script:trustBytes=[byte[]]@(1,2,3)
        $script:trustHasPrivateKey=$false
        $script:storeModes=@()
        $script:storesDisposed=0
        $script:certificatesDisposed=0
        Mock Read-PilotDesktopCertificate {
            $expected=[pscustomobject]@{Thumbprint='EXPECTED';RawData=[byte[]]@(1,2,3)}
            $expected | Add-Member ScriptMethod Dispose {}
            return $expected
        }
        # Model a provider still reporting its pre-import absence.
        Mock Test-Path { $false } -ParameterFilter { $LiteralPath -like 'Cert:\*' }
        Mock New-PilotDesktopTrustStore {
            $store=[pscustomobject]@{Certificates=@()}
            $store | Add-Member ScriptMethod Open {
                param($mode)
                $script:storeModes+=,$mode
                if ($script:trustPresent) {
                    $trusted=[pscustomobject]@{Thumbprint='EXPECTED';RawData=$script:trustBytes;HasPrivateKey=$script:trustHasPrivateKey}
                    $trusted | Add-Member ScriptMethod Dispose { $script:certificatesDisposed++ }
                    $this.Certificates=@($trusted)
                }
            }
            $store | Add-Member ScriptMethod Dispose { $script:storesDisposed++ }
            return $store
        }
    }
    It 'sees a completed import even when the certificate provider reports old absence' {
        Get-PilotDesktopTrust @{} 'companion' | Should Be $false
        $script:trustPresent=$true
        Get-PilotDesktopTrust @{} 'companion' | Should Be $true
        $script:storeModes.Count | Should Be 2
        $script:storeModes[0] | Should Be 'ReadOnly'
        $script:storeModes[1] | Should Be 'ReadOnly'
        $script:storesDisposed | Should Be 2
        $script:certificatesDisposed | Should Be 1
    }
    It 'rejects different certificate bytes and releases the read store' {
        $script:trustPresent=$true
        $script:trustBytes=[byte[]]@(4,5,6)
        { Get-PilotDesktopTrust @{} 'companion' } | Should Throw 'Existing pilot trust differs'
        $script:storesDisposed | Should Be 1
        $script:certificatesDisposed | Should Be 1
    }
    It 'rejects a private-key certificate and releases the read store' {
        $script:trustPresent=$true
        $script:trustHasPrivateKey=$true
        { Get-PilotDesktopTrust @{} 'companion' } | Should Throw 'Existing pilot trust differs'
        $script:storesDisposed | Should Be 1
        $script:certificatesDisposed | Should Be 1
    }
}
