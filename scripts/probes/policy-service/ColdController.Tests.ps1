# Use a fresh Windows PowerShell process: Pester/Get-Service can otherwise
# preload System.ServiceProcess and hide the installer's missing dependency.
Describe 'Cold Windows PowerShell service controller' {
    It 'constructs the controller before any service-management cmdlet runs' {
        $runtime=(Join-Path $PSScriptRoot 'HostRuntime.ps1').Replace("'","''")
        $source=@'
$ErrorActionPreference='Stop'
$ProgressPreference='SilentlyContinue'
if ($PSVersionTable.PSVersion.Major -ne 5) { throw 'Expected Windows PowerShell 5.1.' }
if ($null -ne ('System.ServiceProcess.ServiceController' -as [type])) { throw 'Test process already loaded the service controller.' }
. '__RUNTIME__'
$controller=New-PilotServiceController 'PCMRP-Inert-Constructor-Test'
try {
    if ($controller.GetType().FullName -cne 'System.ServiceProcess.ServiceController') { throw 'Wrong controller type.' }
    'cold-controller-passed'
} finally { $controller.Dispose() }
'@
        $encoded=[Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($source.Replace('__RUNTIME__',$runtime)))
        $result=& (Join-Path $env:WINDIR 'System32/WindowsPowerShell/v1.0/powershell.exe') -NoProfile -NonInteractive -EncodedCommand $encoded 2>&1
        $LASTEXITCODE | Should Be 0
        ($result -join "`n") | Should Be 'cold-controller-passed'
    }
}
