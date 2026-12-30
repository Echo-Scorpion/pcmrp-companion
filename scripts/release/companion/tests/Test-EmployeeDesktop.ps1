# Runs within Invoke-WorkstationSetupAsUser.ps1 under a new standard Windows profile.
function Test-EmployeeDesktop([Diagnostics.Process]$Desktop) {
    if ($env:USERNAME -cnotmatch '^CompSetup[0-9a-f]{8}$' -or $expected.scenario -cne 'Employee') { throw 'Expected disposable employee profile.' }
    Add-Type -AssemblyName UIAutomationClient,UIAutomationTypes
    $seed=Get-Content -Raw -LiteralPath (Join-Path $PSScriptRoot 'employee-seed.json') | ConvertFrom-Json
    $personal=[guid]::NewGuid().ToString('N')
    $replacement=[guid]::NewGuid().ToString('N')
    function Find-EmployeeControl([string]$Name, [string]$Kind) {
        $deadline=[DateTime]::UtcNow.AddSeconds(32)
        do {
            $Desktop.Refresh()
            $root=[Windows.Automation.AutomationElement]::FromHandle($Desktop.MainWindowHandle)
            $condition=[Windows.Automation.PropertyCondition]::new([Windows.Automation.AutomationElement]::NameProperty,$Name)
            $elements=$root.FindAll([Windows.Automation.TreeScope]::Descendants,$condition)
            foreach ($element in $elements) {
                if (!$element.Current.IsOffscreen -and $element.Current.IsEnabled -and (!$Kind -or $element.Current.ControlType.ProgrammaticName -ceq ('ControlType.'+$Kind))) { return $element }
            }
            Start-Sleep -Milliseconds 250
        } while ([DateTime]::UtcNow -lt $deadline)
        throw ("Missing desktop control '{0}' ({1})" -f $Name,$Kind)
    }
    function Enter-EmployeeField([string]$Name,[string]$Value) {
        $inputField=Find-EmployeeControl $Name Edit
        $inputField.GetCurrentPattern([Windows.Automation.ValuePattern]::Pattern).SetValue($Value)
    }
    function Invoke-EmployeeButton([string]$Name) {
        $button=Find-EmployeeControl $Name Button
        $button.GetCurrentPattern([Windows.Automation.InvokePattern]::Pattern).Invoke()
    }
    function Confirm-EmployeeInventory {
        $null=Find-EmployeeControl 'Connected' ''
        $null=Find-EmployeeControl ('Find {0} in Inventory' -f $seed.part) Button
    }
    function Open-RememberedProfile {
        Close-TestDesktop $Desktop
        Start-Process -FilePath $shortcut
        Get-StartedDesktop
    }
    Enter-EmployeeField 'Companion username' $seed.username
    Enter-EmployeeField 'Password' $seed.temporaryPassword
    Invoke-EmployeeButton 'Sign in'
    Enter-EmployeeField 'New password' $personal
    Enter-EmployeeField 'Confirm new password' $personal
    Invoke-EmployeeButton 'Save password'
    Confirm-EmployeeInventory
    $Desktop=Open-RememberedProfile
    Confirm-EmployeeInventory
    Add-Content -LiteralPath $result -Value 'Activated the employee and verified the real protected inventory row after a normal reopen.'
    Invoke-EmployeeButton 'Settings'
    Invoke-EmployeeButton 'My account'
    Enter-EmployeeField 'Current password' $personal
    Enter-EmployeeField 'New password' $replacement
    Enter-EmployeeField 'Confirm new password' $replacement
    Invoke-EmployeeButton 'Save password'
    Confirm-EmployeeInventory
    Invoke-EmployeeButton 'Settings'
    Invoke-EmployeeButton 'My account'
    Invoke-EmployeeButton 'Sign out'
    Enter-EmployeeField 'Companion username' $seed.username
    Enter-EmployeeField 'Password' $personal
    Invoke-EmployeeButton 'Sign in'
    $null=Find-EmployeeControl 'Check your username and password. An expired temporary password can be reset in Settings.' ''
    Enter-EmployeeField 'Password' $replacement
    Invoke-EmployeeButton 'Sign in'
    Confirm-EmployeeInventory
    $Desktop=Open-RememberedProfile
    Confirm-EmployeeInventory
    Close-TestDesktop $Desktop
    Add-Content -LiteralPath $result -Value 'The previous personal password was refused; the new password reopened the employee inventory.'
}
