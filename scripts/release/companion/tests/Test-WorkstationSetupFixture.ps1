# Run only the synthetic fixture produced by this workflow, under a new standard user.
#requires -Version 5.1
#requires -RunAsAdministrator
[CmdletBinding()]
param([object]$EmployeeSeed)
$ErrorActionPreference='Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or !$env:RUNNER_TEMP) { throw 'Use a disposable GitHub Windows runner.' }
$fixture=Join-Path $env:RUNNER_TEMP 'signed-workstation-fixture'
$built=Join-Path $fixture 'Setup.exe'
$expected=Get-Content -Raw -LiteralPath (Join-Path $fixture 'fixture.json')|ConvertFrom-Json
$fixtureAddress=if ($EmployeeSeed) {
    . (Join-Path $PSScriptRoot 'EmployeeFixtureNetwork.ps1')
    Get-EmployeeFixtureAddress
} else { '192.168.255.254' }
if ($expected.address -cne $fixtureAddress -or $expected.setupSha256 -cne (Get-FileHash -LiteralPath $built).Hash) { throw 'Unexpected ephemeral workstation artifact.' }
if (!$EmployeeSeed) { $null=New-NetFirewallRule -DisplayName 'Isolate workstation acceptance fixture' -Direction Outbound -Action Block -RemoteAddress $expected.address -Protocol TCP -RemotePort 443,18449 }
function Invoke-FreshWorkstation([string]$Scenario, $Seed) {
    $name='CompSetup'+[guid]::NewGuid().ToString('N').Substring(0,8)
    $password=ConvertTo-SecureString ([guid]::NewGuid().ToString('N')+'aA7!') -AsPlainText -Force
    $user=New-LocalUser -Name $name -Password $password -Description 'Disposable workstation setup acceptance'
    $users=Get-LocalGroup -SID 'S-1-5-32-545'
    if ($user.SID -notin @(Get-LocalGroupMember -Group $users | ForEach-Object SID)) { Add-LocalGroupMember -Group $users -Member $user }
    $share=Join-Path $env:PUBLIC ('Documents\CompanionSetup-'+$name)
    $download=Join-Path $share 'Employee downloads'
    $null=New-Item -ItemType Directory -Path $download -Force
    Copy-Item -LiteralPath $built -Destination (Join-Path $download 'Setup.exe')
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Invoke-WorkstationSetupAsUser.ps1') -Destination $share
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'WorkstationSetupControls.cs') -Destination $share
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'FixtureSignInConsole.cs') -Destination $share
    if ($Seed) {
        Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'Test-EmployeeDesktop.ps1') -Destination $share
        $seedFile=Join-Path $share 'employee-seed.json'
        $file=New-Item -ItemType File -Path $seedFile
        $private=Get-Acl -LiteralPath $file.FullName
        $private.SetAccessRuleProtection($true,$false)
        $private.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new([Security.Principal.WindowsIdentity]::GetCurrent().User,'FullControl','Allow'))
        $private.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user.SID,'Read','Allow'))
        Set-Acl -LiteralPath $file.FullName -AclObject $private
        [IO.File]::WriteAllText($seedFile,(($Seed | Select-Object username,temporaryPassword,part) | ConvertTo-Json -Compress))
    }
    $profileExpected=$expected | Select-Object *
    $profileExpected | Add-Member -NotePropertyMembers @{user=$name;sid=$user.SID.Value;scenario=$Scenario}
    [IO.File]::WriteAllText((Join-Path $share 'expected.json'),($profileExpected|ConvertTo-Json))
    $result=Join-Path $share 'result.txt'
    $null=New-Item -ItemType File -Path $result
    $acl=Get-Acl -LiteralPath $result
    $acl.AddAccessRule([Security.AccessControl.FileSystemAccessRule]::new($user.SID,'Modify','Allow'))
    Set-Acl -LiteralPath $result -AclObject $acl
    $credential=[pscredential]::new(($env:COMPUTERNAME+'\'+$name),$password)
    $argsForUser='-NoLogo -NoProfile -NonInteractive -File "'+(Join-Path $share 'Invoke-WorkstationSetupAsUser.ps1')+'"'
    try {
        $child=Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $argsForUser -Credential $credential -LoadUserProfile -WorkingDirectory $share -WindowStyle Hidden -PassThru
        $null=$child.Handle
        $finished=$child.WaitForExit(540000)
    } finally { if ($Seed) { Remove-Item -LiteralPath $seedFile -Force } }
    $lines=Get-Content -LiteralPath $result
    $lines
    if (!$finished -or $child.ExitCode -ne 0 -or 'PASS' -cnotin $lines) { throw ('Fresh user verification failed, exit '+$child.ExitCode) }
}

Start-Service seclogon
if ($EmployeeSeed) {
    if (!$EmployeeSeed.second -or $EmployeeSeed.username -eq $EmployeeSeed.second.username) { throw 'Two distinct fixture employees are required.' }
    Invoke-FreshWorkstation 'Employee' $EmployeeSeed
    Invoke-FreshWorkstation 'Employee' $EmployeeSeed.second
    return
}
Invoke-FreshWorkstation 'Windows'
Invoke-FreshWorkstation 'Alternate'
