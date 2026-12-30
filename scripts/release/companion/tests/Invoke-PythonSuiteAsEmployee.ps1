#requires -RunAsAdministrator
[CmdletBinding()]
param([Parameter(Mandatory)][ValidateSet('tests','pilot_tests')][string]$Suite)
$ErrorActionPreference = 'Stop'
if ($env:GITHUB_ACTIONS -cne 'true' -or $env:RUNNER_OS -cne 'Windows') {
    throw 'Run only on the disposable Windows worker.'
}

# Pytest creates private directories. Run as a normal Windows employee so
# PostgreSQL's reduced token retains access and SID checks resolve a real user.
$work = (Resolve-Path (Join-Path $PSScriptRoot '../../../../python')).Path
$python = (Get-Command python.exe).Source
$userName = 'CompTest' + [guid]::NewGuid().ToString('N').Substring(0,8)
$secret = ConvertTo-SecureString ([guid]::NewGuid().ToString('N') + 'aA7!') -AsPlainText -Force
$account = New-LocalUser -Name $userName -Password $secret
try {
    $users = Get-LocalGroup -SID 'S-1-5-32-545'
    if ($account.SID -notin @(Get-LocalGroupMember -Group $users | ForEach-Object SID)) {
        Add-LocalGroupMember -Group $users -Member $account
    }
    $logDir = Join-Path $env:PUBLIC ('Documents\' + $userName)
    $null = New-Item -ItemType Directory -Path $logDir
    & icacls $logDir /inheritance:r /grant:r ('*'+$account.SID.Value+':(OI)(CI)F') '*S-1-5-32-544:(OI)(CI)F' | Out-Null
    if ($LASTEXITCODE) { throw 'Could not create the private test directory.' }
    $script = Join-Path $logDir 'run.ps1'
    @'
param($Python,$Work,$Suite)
$ErrorActionPreference = 'Stop'
Set-Location -LiteralPath $Work
# Derive the account from the actual Windows token in a credentialed process.
$env:USERDOMAIN, $env:USERNAME = [Security.Principal.WindowsIdentity]::GetCurrent().Name.Split('\',2)
$env:TEMP = $PSScriptRoot
$env:TMP = $PSScriptRoot
$ErrorActionPreference = 'Continue'
& $Python -m pytest -q -ra --tb=short -p no:cacheprovider $Suite *> (Join-Path $PSScriptRoot 'pytest.log')
exit $LASTEXITCODE
'@ | Set-Content -LiteralPath $script -Encoding UTF8
    Start-Service seclogon
    $credential = [pscredential]::new(($env:COMPUTERNAME+'\'+$userName),$secret)
    $arguments = '-NoProfile -NonInteractive -File "'+$script+'" "'+$python+'" "'+$work+'" '+$Suite
    $child = Start-Process -FilePath (Join-Path $PSHOME 'powershell.exe') -ArgumentList $arguments -Credential $credential -LoadUserProfile -WorkingDirectory $logDir -WindowStyle Hidden -PassThru
    $null = $child.Handle
    $child.WaitForExit()
    $log = Join-Path $logDir 'pytest.log'
    if (!(Test-Path -LiteralPath $log)) { throw 'Standard-profile test log was not created.' }
    Get-Content -LiteralPath $log -Tail 130
    exit $child.ExitCode
} finally {
    Remove-LocalUser -SID $account.SID
}
