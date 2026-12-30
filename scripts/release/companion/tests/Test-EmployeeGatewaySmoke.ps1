#requires -Version 5.1
#requires -RunAsAdministrator
$ErrorActionPreference='Stop'
. (Join-Path $PSScriptRoot 'EmployeeFixtureNetwork.ps1')
$address=Get-EmployeeFixtureAddress
$folder=Join-Path $env:RUNNER_TEMP 'signed-workstation-fixture'
if (Test-Path -LiteralPath $folder) { throw 'This check requires its own disposable runner.' }
$null=New-Item -ItemType Directory -Path $folder
$leaf=$null
try {
    $leaf=New-SelfSignedCertificate -Subject 'CN=PCMRP Companion TLS' -CertStoreLocation Cert:\LocalMachine\My -KeyExportPolicy NonExportable -NotAfter (Get-Date).AddDays(1) -TextExtension @('2.5.29.37={text}1.3.6.1.5.5.7.3.1',('2.5.29.17={text}IPAddress='+$address))
    $public=Join-Path $folder 'public.cer'
    [IO.File]::WriteAllBytes($public,$leaf.RawData)
    $fixture=@{instance=[guid]::NewGuid().ToString();address=$address;certificateSha256=(Get-FileHash -LiteralPath $public).Hash;tlsThumbprint=$leaf.Thumbprint}
    [IO.File]::WriteAllText((Join-Path $folder 'fixture.json'),($fixture | ConvertTo-Json))
    & (Join-Path $PSScriptRoot 'Invoke-EmployeeGatewayFixture.ps1') -RunTest {
        param($employees)
        if (!$employees.username -or !$employees.temporaryPassword) { throw 'Fixture did not provide an employee.' }
        # Write explicit UTF-8 bytes to the child. Windows PowerShell native piping
        # depends on the host console's output encoding and code page.
        $start=[Diagnostics.ProcessStartInfo]::new()
        $start.FileName=Join-Path $env:pythonLocation 'python.exe'
        $start.Arguments='"'+(Join-Path $PSScriptRoot 'employee_gateway_smoke.py')+'" "'+$folder+'"'
        $start.UseShellExecute=$false; $start.CreateNoWindow=$true; $start.RedirectStandardInput=$true
        $process=[Diagnostics.Process]::Start($start)
        try {
            $bytes=[Text.Encoding]::UTF8.GetBytes((ConvertTo-Json -InputObject $employees -Depth 3 -Compress))
            try { $process.StandardInput.BaseStream.Write($bytes,0,$bytes.Length) }
            finally { $process.StandardInput.Close(); [Array]::Clear($bytes,0,$bytes.Length) }
            if (!$process.WaitForExit(180000)) { $process.Kill(); throw 'Employee gateway smoke timed out.' }
            if ($process.ExitCode) { throw 'Employee gateway smoke did not pass.' }
        } finally { $process.Dispose() }
    }
} finally {
    if ($leaf) { Remove-Item -LiteralPath ('Cert:\LocalMachine\My\'+$leaf.Thumbprint) -DeleteKey }
    foreach ($file in @('fixture.json','public.cer')) {
        $path=Join-Path $folder $file
        if (Test-Path -LiteralPath $path) { Remove-Item -LiteralPath $path }
    }
    Remove-Item -LiteralPath $folder
}
