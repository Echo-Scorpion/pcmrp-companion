#requires -Version 5.1
# Only the detached runner supplies these exact file names, one fresh process per script.
$ProgressPreference = 'SilentlyContinue'
$module = Join-Path ([Environment]::GetFolderPath('ProgramFiles')) 'WindowsPowerShell\Modules\Pester\3.4.0\Pester.psd1'
Import-Module -Name $module -Force -ErrorAction Stop
$version = (Get-Module -Name Pester).Version.ToString()
if ($version -cne '3.4.0') { throw 'This check requires Windows Pester 3.4.0' }
$source = $env:COMPANION_TEST_SCRIPT
if ($source -cnotmatch '^scripts/(?:service|tests|release/companion(?:/tests)?|probes/[a-z0-9-]+|probes/policy-service/update)/[A-Za-z0-9-]+\.Tests\.ps1\z') {
    throw 'Expected an isolated script under the checkout'
}
$manifest = Join-Path $PSScriptRoot 'detached-pester.txt'
$entries = @(Get-Content -LiteralPath $manifest -Encoding Ascii -ErrorAction Stop |
    Where-Object { ($_ -split '\|', 2)[0] -ceq $source })
if ($entries.Count -ne 1) { throw 'Expected one reviewed test entry' }
$fullPath = (Resolve-Path -LiteralPath (Join-Path $PWD $source) -ErrorAction Stop).ProviderPath
# Leave Pester's default handling intact. Some cases deliberately capture native
# failure output, then assert both the exact exit code and the unchanged file.
$run = Pester\Invoke-Pester -Script $fullPath -PassThru -Quiet
if (!$run -or !$run.TotalCount) { throw 'Missing Windows test results' }
$cases = @(
    foreach ($case in $run.TestResult) {
        # Pester 3 can set Passed on a skipped or pending test. Preserve Result as well.
        @{
            name = $case.Name
            result = [string]$case.Result
            passed = $case.Passed
            parameterized = -not [string]::IsNullOrEmpty($case.ParameterizedSuiteName)
        }
    }
)
$json = ConvertTo-Json -Depth 5 -Compress -InputObject @{
    script = $source
    version = $version
    total = $run.TotalCount
    passed = $run.PassedCount
    cases = $cases
}
# Keep logs, exceptions, credentials and parameters out of the evidence.
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
[Console]::WriteLine('COMPANION_RESULTS ' + $json)
