# Windows PowerShell / Pester 3+. Selection tests never send a window message.
$sourcePath = Join-Path $PSScriptRoot '../Close-NativeAcceptanceWindow.ps1'
$tokens = $null
$parseErrors = $null
$sourceAst = [Management.Automation.Language.Parser]::ParseFile((Resolve-Path $sourcePath), [ref]$tokens, [ref]$parseErrors)
$selection = $sourceAst.Find({param($node)
    $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -eq 'Select-AcceptanceMainWindow'
}, $true)
. ([scriptblock]::Create($selection.Extent.Text))

Describe 'Native acceptance window identity' {
    It 'parses in Windows PowerShell' { @($parseErrors).Count | Should Be 0 }

    BeforeEach {
        # The actual failed native run had this ordering. Both windows were visible
        # and unowned, so the process main-window heuristic selected the event target.
        $script:eventTarget = [pscustomobject]@{Handle=11;ClassName='Tao Thread Event Target';Title='';Owner=0;Visible=$true}
        $script:mainWindow = [pscustomobject]@{Handle=22;ClassName='Tauri Window';Title='Isolated acceptance';Owner=0;Visible=$true}
    }

    It 'selects the application window when the visible internal event target comes first' {
        $selected = Select-AcceptanceMainWindow -Windows @($eventTarget,$mainWindow) -Title 'Isolated acceptance'
        $selected.Handle | Should Be 22
    }

    It 'does not fall back to an internal target when the application title is absent' {
        { Select-AcceptanceMainWindow -Windows @($eventTarget,$mainWindow) -Title 'Different application' } | Should Throw 'exactly one'
    }

    It 'refuses ambiguous matching windows' {
        $duplicate = [pscustomobject]@{Handle=33;ClassName='Tauri Window';Title='Isolated acceptance';Owner=0;Visible=$true}
        { Select-AcceptanceMainWindow -Windows @($mainWindow,$duplicate) -Title 'Isolated acceptance' } | Should Throw 'exactly one'
    }

    It 'does not select an owned auxiliary window with a matching title' {
        $owned = [pscustomobject]@{Handle=33;ClassName='Tauri Window';Title='Isolated acceptance';Owner=22;Visible=$true}
        (Select-AcceptanceMainWindow -Windows @($owned,$mainWindow) -Title 'Isolated acceptance').Handle | Should Be 22
    }
}
