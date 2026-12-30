# Actual reduced-token process creation and Job cleanup; synthetic files only.
$ErrorActionPreference='Stop'
$administrator=([Security.Principal.WindowsPrincipal]::new([Security.Principal.WindowsIdentity]::GetCurrent())).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
if ($administrator) {
    foreach ($script in @('../policy-service/HostPackage.ps1','../policy-service/HostSecurity.ps1')) {
        . (Join-Path $PSScriptRoot $script)
    }
    $sid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value
    $suiteRoot=Join-Path $env:TEMP ('source-restricted-'+[Guid]::NewGuid().ToString('N'))
    New-PilotDirectory $suiteRoot (New-PilotDescriptor $true @{$sid='Modify'})
    $sources=@('SourceCapture.cs','Program.cs','RestrictedReader.cs','ReaderDesktop.cs','CaptureFixture.cs') | ForEach-Object { Join-Path $PSScriptRoot $_ }
    $sources+=Join-Path $PSScriptRoot '../service-bridge/service/OwnedWorker.cs'
    & "$env:windir\Microsoft.NET\Framework64\v4.0.30319\csc.exe" /nologo /target:exe /platform:x64 /reference:System.Web.Extensions.dll /main:CaptureFixture ('/out:'+(Join-Path $suiteRoot 'Fixture.exe')) $sources
    if ($LASTEXITCODE -ne 0) { throw 'Synthetic fixture compilation failed.' }
}

Describe 'Actual reduced reader worker' {
    BeforeEach {
        if ($administrator) {
            $root=Join-Path $suiteRoot ([Guid]::NewGuid().ToString('N'))
            New-PilotDirectory $root (New-PilotDescriptor $true @{$sid='Modify'})
            $protected=Join-Path $root 'admin-only.txt'
            [IO.File]::WriteAllText($protected,'synthetic')
            Set-Acl -LiteralPath $protected -AclObject (New-PilotDescriptor $false)
        }
    }
    It 'starts without a console, drops administrator access and preserves the user' -Skip:(-not $administrator) {
        & (Join-Path $suiteRoot 'Fixture.exe') restricted-context $root
        $LASTEXITCODE | Should Be 0
        $context=Get-Content -LiteralPath (Join-Path $root 'context.json') -Raw | ConvertFrom-Json
        $context.sid | Should Be $sid
        $context.elevated | Should Be $false
        $context.protectedReadDenied | Should Be $true
        $context.sessionId | Should Be ([Diagnostics.Process]::GetCurrentProcess().SessionId)
    }
    It 'forcibly ends an unresponsive reduced worker and verifies an empty Job' -Skip:(-not $administrator) {
        & (Join-Path $suiteRoot 'Fixture.exe') restricted-forced $root
        $LASTEXITCODE | Should Be 0
        Test-Path -LiteralPath (Join-Path $root 'context.json') | Should Be $true
    }
    It 'ends the reduced worker when its owning process is killed' -Skip:(-not $administrator) {
        $parent=$null; $child=$null
        try {
            $parent=Start-Process -FilePath (Join-Path $suiteRoot 'Fixture.exe') -ArgumentList ('restricted-crash "'+$root+'"') -WindowStyle Hidden -PassThru
            $deadline=[DateTime]::UtcNow.AddSeconds(15)
            while (-not (Test-Path -LiteralPath (Join-Path $root 'parent.ready')) -and [DateTime]::UtcNow -lt $deadline -and -not $parent.HasExited) { Start-Sleep -Milliseconds 20 }
            Test-Path -LiteralPath (Join-Path $root 'parent.ready') | Should Be $true
            $context=Get-Content -LiteralPath (Join-Path $root 'context.json') -Raw | ConvertFrom-Json
            $child=[Diagnostics.Process]::GetProcessById($context.processId)
            $null=$child.Handle # Retain the exact observed process, not a later PID lookup.
            $child.HasExited | Should Be $false
            $parent.Kill()
            $parent.WaitForExit(5000) | Should Be $true
            $child.WaitForExit(5000) | Should Be $true
        } finally {
            if ($null -ne $parent) {
                if (-not $parent.HasExited) { $parent.Kill(); $null=$parent.WaitForExit(5000) }
                $parent.Dispose()
            }
            if ($null -ne $child) { $child.Dispose() }
        }
    }
}
