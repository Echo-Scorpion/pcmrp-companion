# Privileged boundaries substituted; no system directory or VM is changed.
. (Join-Path $PSScriptRoot '../probes/policy-service/HostPackage.ps1')
. (Join-Path $PSScriptRoot '../probes/policy-service/HostSecurity.ps1')
. (Join-Path $PSScriptRoot '../probes/policy-service/HostRuntime.ps1')
. (Join-Path $PSScriptRoot 'HostPackage.ps1')
$tokens=$null; $errors=$null
$ast=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot 'Stage-CompanionPayload.ps1'),[ref]$tokens,[ref]$errors)
if ($errors.Count) { throw 'Companion staging entry syntax failed.' }
foreach ($function in $ast.FindAll({param($node) $node -is [Management.Automation.Language.FunctionDefinitionAst]},$true)) {
    . ([scriptblock]::Create($function.Extent.Text))
}

Describe 'Fixed VM package-area enrollment' {
    BeforeEach {
        $fixture=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $bundle=Join-Path $fixture 'bundle'; $script:packageBase=Join-Path $fixture 'packages'
        New-Item -ItemType Directory -Path $bundle -Force | Out-Null
        [IO.File]::WriteAllText((Join-Path $bundle 'payload-manifest.json'),'fixture')
        $pin=(Get-FileHash -LiteralPath (Join-Path $bundle 'payload-manifest.json')).Hash
        $script:stageEvents=@()
        Mock Get-CompanionPackageBasePath { $script:packageBase }
        Mock Assert-PilotAdministrator { $script:stageEvents+='administrator' }
        Mock Assert-PilotAssignedAddress { $script:stageEvents+='address' }
        Mock Assert-PilotDescriptor {}
        Mock New-PilotDirectory { $script:stageEvents+='directory'; New-Item -ItemType Directory -Path $Path | Out-Null }
        Mock New-CompanionPayloadStage { $script:stageEvents+='stage'; @{path=$Destination;manifestSha256=$ManifestSha256;files=11} }
    }
    It 'enrolls a fixed protected base and stages only after verifying its ownership' {
        $value=Invoke-CompanionPayloadStage $bundle $pin '192.0.2.98'
        $value.staged | Should Be $true
        $value.receipt.path | Should Be (Join-Path $script:packageBase $pin)
        ($script:stageEvents -join ',') | Should Be 'administrator,address,directory,stage'
        Assert-CompanionPackageBase $script:packageBase
        Assert-MockCalled New-PilotDirectory -Scope It -Exactly 1 -ParameterFilter { $Descriptor.AreAccessRulesProtected }
    }
    It 'reuses only the existing exact base without changing its ownership' {
        $null=Invoke-CompanionPayloadStage $bundle $pin '192.0.2.98'
        $path=Join-Path $script:packageBase 'ownership.json'
        $before=(Get-FileHash -LiteralPath $path).Hash
        $null=Invoke-CompanionPayloadStage $bundle $pin '192.0.2.98'
        (Get-FileHash -LiteralPath $path).Hash | Should Be $before
        Assert-MockCalled New-PilotDirectory -Scope It -Exactly 1
    }
    It 'rejects an existing unrelated base without writing an ownership record' {
        New-Item -ItemType Directory -Path $script:packageBase | Out-Null
        { Invoke-CompanionPayloadStage $bundle $pin '192.0.2.98' } | Should Throw
        Test-Path -LiteralPath (Join-Path $script:packageBase 'ownership.json') | Should Be $false
        Assert-MockCalled New-CompanionPayloadStage -Scope It -Exactly 0
        Assert-MockCalled New-PilotDirectory -Scope It -Exactly 0
    }
    It 'rejects a changed, malformed or duplicated retained ownership record' {
        $null=Invoke-CompanionPayloadStage $bundle $pin '192.0.2.98'
        $path=Join-Path $script:packageBase 'ownership.json'
        $original=[IO.File]::ReadAllText($path)
        foreach ($change in @($original.Replace('companion-package-base-1','pilot-package-base-1'),$original.Replace('"token":','"extra":'),$original.Replace('"schema":','"schema":"unexpected","schema":'),'{broken')) {
            [IO.File]::WriteAllText($path,$change)
            { Assert-CompanionPackageBase $script:packageBase } | Should Throw
        }
    }
    It 'rejects incorrect address or administrator context before filesystem mutation' {
        Mock Assert-PilotAssignedAddress { throw 'Wrong VM' }
        { Invoke-CompanionPayloadStage $bundle $pin '192.0.2.99' } | Should Throw 'Wrong VM'
        Mock Assert-PilotAdministrator { throw 'Not administrator' }
        { Invoke-CompanionPayloadStage $bundle $pin '192.0.2.98' } | Should Throw 'administrator'
        Assert-MockCalled New-PilotDirectory -Scope It -Exactly 0
        Assert-MockCalled New-CompanionPayloadStage -Scope It -Exactly 0
    }
    It 'rejects changed selected manifest before base creation' {
        { Invoke-CompanionPayloadStage $bundle ('A'*64) '192.0.2.98' } | Should Throw 'manifest'
        Test-Path -LiteralPath $script:packageBase | Should Be $false
        Assert-MockCalled New-PilotDirectory -Scope It -Exactly 0
    }
    It 'retains the base and does not report success when staging fails' {
        Mock New-CompanionPayloadStage { throw 'Retained incomplete stage' }
        { Invoke-CompanionPayloadStage $bundle $pin '192.0.2.98' } | Should Throw 'incomplete stage'
        Assert-CompanionPackageBase $script:packageBase
        Assert-MockCalled New-PilotDirectory -Scope It -Exactly 1
    }
}
