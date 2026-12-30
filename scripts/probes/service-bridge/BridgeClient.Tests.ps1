# Function-only tests: no credential prompt, trust store, or remote requests.
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Run-BridgeClient.ps1'),[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Bridge client runner does not parse.' }
foreach ($function in $ast.FindAll({ param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] },$true)) {
    . ([scriptblock]::Create($function.Extent.Text))
}

Describe 'Bridge laptop check cleanup' {
    BeforeEach {
        $config=[pscustomobject]@{serverAddress='192.168.1.2'; expectedSid='S-1-5-21-1-2-3-1001'; certificate=[pscustomobject]@{sha256=('A'*64)}}
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $script:actions=@()
        $script:failAction=''
        $script:failCleanup=$false
        Mock Invoke-BridgeClientCommand {
            $script:actions+=$Action
            if ($Action -eq $script:failAction -or ($Action -eq 'RemoveTrust' -and $script:failCleanup)) { throw ('fixture failure: ' + $Action) }
            switch ($Action) {
                'TestNative' { return '{"proof":"PythonBridge","anonymousRejected":true}' }
                'RemoveTrust' { return '{"temporaryProofTrustRemoved":true,"preexistingTrustPreserved":false}' }
                default { return 'fixture completed' }
            }
        }
    }
    It 'cleans up after success and retains the native receipt' {
        $result=Invoke-BridgeCheck $config $root
        $result.passed | Should Be $true
        $result.native.proof | Should Be 'PythonBridge'
        ($script:actions -join ',') | Should Be 'Enroll,TestNative,RemoveTrust'
    }
    It 'cleans up after a rejected native check' {
        $script:failAction='TestNative'
        $result=Invoke-BridgeCheck $config $root
        $result.passed | Should Be $false
        $result.error | Should Match 'TestNative'
        $result.cleanup.temporaryProofTrustRemoved | Should Be $true
        ($script:actions -join ',') | Should Be 'Enroll,TestNative,RemoveTrust'
    }
    It 'attempts cleanup after partial enrollment failure' {
        $script:failAction='Enroll'
        $result=Invoke-BridgeCheck $config $root
        $result.passed | Should Be $false
        ($script:actions -join ',') | Should Be 'Enroll,RemoveTrust'
    }
    It 'retains both check and cleanup failures without claiming success' {
        $script:failAction='TestNative'; $script:failCleanup=$true
        $result=Invoke-BridgeCheck $config $root
        $result.passed | Should Be $false
        $result.error | Should Match 'TestNative'
        $result.cleanupError | Should Match 'RemoveTrust'
    }
    It 'does not turn a successful check with failed cleanup into a pass' {
        $script:failCleanup=$true
        (Invoke-BridgeCheck $config $root).passed | Should Be $false
    }
    It 'leaves mismatched existing enrollment untouched' {
        $null=New-Item -ItemType Directory -Path $root
        @{proof='Identity';endpoint='https://192.168.1.2:18443';sid=$config.expectedSid;sha256=('A'*64);added=$true} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'enrollment.json')
        $result=Invoke-BridgeCheck $config $root
        $result.passed | Should Be $false
        $result.error | Should Match 'differs'
        $script:actions.Count | Should Be 0
    }
    It 'restores the same owned enrollment before checking and cleans up again' {
        $null=New-Item -ItemType Directory -Path $root
        @{proof='PythonBridge';endpoint='https://192.168.1.2:18445';sid=$config.expectedSid;sha256=('A'*64);added=$true} | ConvertTo-Json | Set-Content -LiteralPath (Join-Path $root 'enrollment.json')
        (Invoke-BridgeCheck $config $root).passed | Should Be $true
        ($script:actions -join ',') | Should Be 'RestoreTrust,TestNative,RemoveTrust'
    }
}

Describe 'Pinned bridge launcher' {
    It 'rejects changed bytes' {
        $file=Join-Path $TestDrive 'client.ps1'
        'fixture' | Set-Content -LiteralPath $file
        $hash=(Get-FileHash -LiteralPath $file -Algorithm SHA256).Hash
        { Assert-BridgeFile $file $hash } | Should Not Throw
        'changed' | Set-Content -LiteralPath $file
        { Assert-BridgeFile $file $hash } | Should Throw 'bytes changed'
    }
    It 'encodes paths safely without passing credentials on the command line' {
        $path="C:\fixture with space\user's check.ps1"
        $command=Get-BridgeLaunchCommand $path
        $encoded=($command -split ' ')[-1]
        [Text.Encoding]::Unicode.GetString([Convert]::FromBase64String($encoded)) | Should Be "& 'C:\fixture with space\user''s check.ps1' -Mode Worker"
        $command.Length | Should BeLessThan 1024
    }
    It 'refuses a command Windows runas would truncate' {
        { Get-BridgeLaunchCommand ('C:\' + ('x'*1000)) } | Should Throw 'length limit'
    }
}
