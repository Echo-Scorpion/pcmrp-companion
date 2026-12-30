$ErrorActionPreference = 'Stop'
Describe 'Companion Windows installer coexistence' {
    BeforeEach {
        $native = Join-Path $PSScriptRoot '../../../apps/aerial-book-builder/src-tauri'
        $production = Get-Content -Raw -LiteralPath (Join-Path $native 'tauri.conf.json') | ConvertFrom-Json
        $companion = Get-Content -Raw -LiteralPath (Join-Path $native 'tauri.companion.conf.json') | ConvertFrom-Json
        $guard = Join-Path $PSScriptRoot 'Assert-CompanionDesktopIdentity.ps1'
    }
    It 'accepts the two shipped configurations independently of their version numbers' {
        $companion.version = $production.version
        { & $guard -Production $production -Companion $companion } | Should Not Throw
    }
    It 'rejects a Windows install folder and Uninstall key shared across the two products' {
        $production.productName = $companion.productName.ToUpperInvariant()
        { & $guard -Production $production -Companion $companion } | Should Throw 'separate Windows installation'
    }
    It 'rejects a shared application profile, including a case-only spelling difference' {
        $production.identifier = $companion.identifier.ToUpperInvariant()
        { & $guard -Production $production -Companion $companion } | Should Throw 'separate Windows installation'
    }
    It 'rejects a reused executable name' {
        $production | Add-Member -Force -NotePropertyName mainBinaryName -NotePropertyValue $companion.mainBinaryName.ToLowerInvariant()
        { & $guard -Production $production -Companion $companion } | Should Throw 'separate Windows installation'
    }
    It 'rejects a renamed trial that would leave enrolled Companion installs behind' {
        $companion.identifier = 'com.compass.other-trial'
        { & $guard -Production $production -Companion $companion } | Should Throw 'retain its installed product name'
    }
    It 'rejects a Companion installer outside the per-user scope' {
        $companion.bundle.windows.nsis.installMode = 'perMachine'
        { & $guard -Production $production -Companion $companion } | Should Throw 'per-user Windows installation'
    }
}
