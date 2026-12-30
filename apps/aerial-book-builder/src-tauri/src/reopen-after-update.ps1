# Runs in the original caller's Windows sign-in context after the short-lived app exits.
$ErrorActionPreference='Stop'
$exe=[IO.Path]::GetFullPath($env:PCMRP_COMPANION_REOPEN)
if ([IO.Path]::GetFileName($exe) -cne 'PCMRP-Companion.exe') { exit 1 }
$cache=Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'PCMRPCompanion\Updates'
$deadline=[DateTime]::UtcNow.AddMinutes(15)
while ([DateTime]::UtcNow -lt $deadline) {
    Start-Sleep -Milliseconds 400
    try { $session=[IO.File]::Open((Join-Path $cache 'activity.lock'),'OpenOrCreate','ReadWrite','ReadWrite') }
    catch [IO.IOException] {
        if (($_.Exception.GetBaseException().HResult -band 65535) -notin @(32,33)) { throw }
        continue
    }
    try {
        $installed=Get-ItemProperty -LiteralPath 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\PCMRP Companion' -ErrorAction SilentlyContinue
        if (-not $installed -or (Join-Path $installed.InstallLocation.Trim('"') 'PCMRP-Companion.exe') -ine $exe -or -not [IO.File]::Exists($exe)) { exit 1 }
        $launch=@{FilePath=$exe; WorkingDirectory=[IO.Path]::GetDirectoryName($exe); PassThru=$true}
        if ($env:PCMRP_COMPANION_REOPEN_PRACTICE -ceq '1') { $launch.ArgumentList=@('--utem-practice') }
        $p=Start-Process @launch
        try { $null=$p.WaitForInputIdle(10000) } catch [InvalidOperationException] { }
        exit 0
    } finally { $session.Dispose() }
}
exit 1
