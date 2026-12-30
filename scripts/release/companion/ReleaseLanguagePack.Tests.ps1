$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'ReleaseAuthenticode.ps1')
. (Join-Path $PSScriptRoot 'ReleaseLanguagePack.ps1')

Describe 'Optional desktop language and writing support' {
    BeforeEach {
        $pin='a' * 64
        $publisher='B' * 64
        $root=(Get-Item TestDrive:\).FullName
        $member=Join-Path $root 'translation'
    }

    It 'accepts absence only when neither value was supplied' {
        Get-CompanionLanguagePin '' '' | Should BeNullOrEmpty
        { Get-CompanionLanguagePin 'pack' '' } | Should Throw 'together'
        { Get-CompanionLanguagePin '' $pin } | Should Throw 'together'
        { Get-CompanionLanguagePin 'pack' 'invalid' } | Should Throw 'SHA256'
        Get-CompanionLanguagePin 'pack' $pin.ToUpperInvariant() | Should BeExactly $pin
    }

    It 'declines an omitted or unexpected installer subtree' {
        Assert-CompanionInstalledLanguagePack $root '' $publisher
        { Assert-CompanionInstalledLanguagePack $root $pin $publisher } | Should Throw 'missing'
        $null=[IO.Directory]::CreateDirectory($member)
        { Assert-CompanionInstalledLanguagePack $root '' $publisher } | Should Throw 'Unexpected'
    }

    It 'checks the archive output with the same digest and publisher' {
        Mock Assert-CompanionLanguagePack {}
        $null=[IO.Directory]::CreateDirectory($member)
        Assert-CompanionInstalledLanguagePack $root $pin $publisher
        Assert-MockCalled Assert-CompanionLanguagePack -Times 1 -Exactly -Scope It -ParameterFilter {
            $Directory -ceq $member -and $ExpectedDigest -ceq ('a' * 64) -and $ExpectedPublisher -ceq ('B' * 64)
        }
    }

    It 'maps only neutral resources to relative release destinations' {
        $m=[ordered]@{}
        $n='lang-' + [Guid]::NewGuid().ToString('N')
        $names=[pscustomobject]@{'0000.resource'='translate.exe';'0001.resource'='manifest.json';'0002.resource'='_internal/sub/item.dll'}
        Add-CompanionLanguageResources $m $n $names
        $m.Count | Should Be 3
        $m["release-build/$n/0000.resource"] | Should BeExactly 'translation/translate.exe'
        $m["release-build/$n/0002.resource"] | Should BeExactly 'translation/_internal/sub/item.dll'
        foreach ($bad in @('..','../other','C:\temp\worker','_internal//one','_internal/.','a.ps1','/x')) {
            $names.'0002.resource'=$bad
            { Add-CompanionLanguageResources @{} $n $names } | Should Throw
        }
        { Add-CompanionLanguageResources @{} '../shared' $names } | Should Throw
    }

    It 'removes only neutral build copies created for that run' {
        $n='lang-' + [Guid]::NewGuid().ToString('N')
        $folder=Join-Path $root $n
        $null=[IO.Directory]::CreateDirectory($folder)
        $copy=Join-Path $folder '0001.resource'
        $other=Join-Path $folder 'notes.txt'
        [IO.File]::WriteAllText($copy,'inert')
        [IO.File]::WriteAllText($other,'keep')
        { Remove-CompanionLanguageStage $root '../shared' } | Should Throw
        { Remove-CompanionLanguageStage $root $n } | Should Throw
        Test-Path -LiteralPath $other | Should Be $true
        Test-Path -LiteralPath $copy | Should Be $true
        Remove-Item -LiteralPath $other
        Remove-CompanionLanguageStage $root $n
        Test-Path -LiteralPath $folder | Should Be $false
    }
}
