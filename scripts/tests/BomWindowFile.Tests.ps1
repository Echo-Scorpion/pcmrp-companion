#requires -Version 5.1
# Exercise just the third argument of the Windows file replacement in TestDrive.
# No route configuration, peer script or service is ever invoked.
$ErrorActionPreference = 'Stop'
$tokens = $null
$errors = $null
$file = Join-Path $PSScriptRoot '../bom-relay/Set-CompanionBomPeer.ps1'
$tree = [Management.Automation.Language.Parser]::ParseFile($file,[ref]$tokens,[ref]$errors)
if ($errors) { throw $errors[0] }
$replacement = @($tree.FindAll({
    param($node)
    $node -is [Management.Automation.Language.InvokeMemberExpressionAst] -and
        $node.Expression.Extent.Text -eq '[IO.File]' -and $node.Member.Value -eq 'Replace'
}, $true))

Describe 'Renewing the detached BOM window on Windows PowerShell' {
    It 'replaces each previous window in place without interpreting an empty backup as a file name' {
        $replacement.Count | Should Be 1
        $call = $replacement[0]
        $call.Arguments.Count | Should Be 3
        $call.Arguments[0].Extent.Text | Should Be '$temp'
        $call.Arguments[1].Extent.Text | Should Be '$dest'
        $argument = $call.Arguments[2].Extent.Text
        $argument | Should Be '[Management.Automation.Language.NullString]::Value'
        # Keep this value inline. Assigning it to a variable first can change
        # the distinction between a null string and an empty path.
        $replace = [scriptblock]::Create('[IO.File]::Replace($temp,$dest,' + $argument + ')')
        $root = (Get-Item TestDrive:\).FullName
        $dest = Join-Path $root 'test window.dat'
        [IO.File]::WriteAllText($dest,'prior')
        foreach ($size in 1,256,3,4097) {
            $temp = Join-Path $root 'replacement.new'
            $next = 'w' * $size
            [IO.File]::WriteAllText($temp,$next)
            & $replace
            [IO.File]::ReadAllText($dest) | Should BeExactly $next
            [IO.File]::Exists($temp) | Should Be $false
            [IO.Directory]::GetFileSystemEntries($root).Count | Should Be 1
        }
    }
}
