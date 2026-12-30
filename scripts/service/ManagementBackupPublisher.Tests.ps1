param(
    [string]$FixtureDirectory,
    [ValidateSet('retry','interrupt-empty','interrupt-complete','etag-race')][string]$Step='retry'
)

$ErrorActionPreference = 'Stop'
$package = 'synthetic-test-wal-000000010000000000000001-' + ('a' * 64) + '.pmb'
if ($FixtureDirectory) {
    # Load the real transfer function without starting host enrollment or acquiring credentials.
    $tokens = $null
    $errors = $null
    $ast = [Management.Automation.Language.Parser]::ParseFile(
        (Join-Path $PSScriptRoot 'Publish-ManagementBackup.ps1'), [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw $errors[0] }
    $transfer = $ast.Find({param($n) $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -eq 'Publish-PreparedBackup'}, $true)
    if (!$transfer) { throw 'Missing publisher function' }
    . ([scriptblock]::Create($transfer.Extent.Text))

    $source = Get-Item -LiteralPath (Join-Path $FixtureDirectory $package)
    $cloud = Join-Path $FixtureDirectory 'cloud'
    $remote = Join-Path $cloud $package
    $root = 'https://fixture.invalid/api'
    $folder = 'Folder01'
    $fixtureDownloadUrl = 'https://fixture.invalid/download'
    function Get-FakeItem([string]$Path) {
        $f = Get-Item -LiteralPath $Path
        [pscustomobject]@{id='Item01'; name=$f.Name; size=$f.Length; eTag='"version1"'; file=@{}; parentReference=@{id=$folder}; '@microsoft.graph.downloadUrl'=$fixtureDownloadUrl}
    }
    function Invoke-RestMethod($Method,$Uri,$Headers,$ContentType,$Body,$InFile,$MaximumRedirection,$TimeoutSec) {
        if ($Method -eq 'Get' -and $Uri -ceq "$root/items/${folder}:/$package") {
            if ([IO.File]::Exists($remote)) { Get-FakeItem $remote }
            return
        }
        if ($Method -eq 'Patch' -and $Uri -ceq "$root/items/Item01") {
            $change = $Body | ConvertFrom-Json
            if ($Headers['If-Match'] -cne '"version1"' -or $change.PSObject.Properties.Name -cne 'name' -or
                $change.name -cnotmatch ('^incomplete-[0-9a-f]{32}-' + [regex]::Escape($package) + '$')) { throw 'Unsafe rename request' }
            if ($Step -eq 'etag-race') { throw '412 Precondition Failed' }
            $preserved = Join-Path $cloud $change.name
            [IO.File]::Move($remote, $preserved)
            return Get-FakeItem $preserved
        }
        if ($Method -eq 'Post' -and $Uri -ceq "$root/items/${folder}:/${package}:/createUploadSession") {
            if (($Body | ConvertFrom-Json).item.'@microsoft.graph.conflictBehavior' -cne 'fail') { throw 'Expected a create-only upload' }
            [IO.File]::Open($remote, 'CreateNew').Dispose()
            if ($Step -eq 'interrupt-empty') { [Environment]::Exit(67) }
            return @{uploadUrl='https://fixture.invalid/upload'}
        }
        if ($Method -eq 'Put' -and $Uri -ceq 'https://fixture.invalid/upload') {
            [IO.File]::WriteAllBytes($remote,[IO.File]::ReadAllBytes($InFile))
            if ($Step -eq 'interrupt-complete') { [Environment]::Exit(68) }
            return Get-FakeItem $remote
        }
        if ($Method -eq 'Get' -and $Uri -ceq "$root/items/Item01") { return Get-FakeItem $remote }
        throw 'Unexpected fixture request'
    }
    function Invoke-WebRequest($Uri,[switch]$UseBasicParsing,$MaximumRedirection,$OutFile,$TimeoutSec) {
        if ($Uri.AbsoluteUri -cne $fixtureDownloadUrl) { throw 'Unexpected readback endpoint' }
        [IO.File]::Copy($remote,$OutFile)
    }
    try {
        $receipt = Publish-PreparedBackup -Source $source -ExpectedSha256 (Get-FileHash $source.FullName).Hash `
            -Root $root -FolderId $folder -SharePointHost 'fixture.invalid' -Authorization @{Authorization='fixture'} | ConvertFrom-Json
    } catch {
        Write-Output $_.Exception.Message
        exit 1
    }
    if ($receipt.bytes -ne $source.Length -or $receipt.sha256 -ine (Get-FileHash -LiteralPath $source.FullName).Hash) {
        throw 'Recovery did not issue a verified receipt'
    }
    exit 0
}

# Use an explicit process handle. A hidden, redirected Windows PowerShell
# session can return from a bare native call without setting LASTEXITCODE.
function Invoke-PublisherExample([string]$Directory, [string]$Action) {
    $process = [Diagnostics.Process]::new()
    try {
        $start = $process.StartInfo
        $start.FileName = Join-Path $PSHOME 'powershell.exe'
        $start.Arguments = '-NoProfile -NonInteractive -File "{0}" -FixtureDirectory "{1}" -Step "{2}"' -f $PSCommandPath, $Directory, $Action
        $start.UseShellExecute = $false
        $start.CreateNoWindow = $true
        $start.RedirectStandardOutput = $true
        $start.RedirectStandardError = $true
        if (!$process.Start()) { throw 'The isolated publisher did not start.' }
        $output = $process.StandardOutput.ReadToEndAsync()
        $errors = $process.StandardError.ReadToEndAsync()
        if (!$process.WaitForExit(30000)) {
            $process.Kill()
            $process.WaitForExit()
            throw 'The isolated publisher timed out.'
        }
        [pscustomobject]@{
            Code = $process.ExitCode
            Message = ($output.Result + $errors.Result).Trim()
        }
    } finally {
        $process.Dispose()
    }
}

# Abruptly terminate a separate publisher process between cloud operations. Its
# next invocation must use only the local package and the surviving remote file.
$sandbox = [IO.Directory]::CreateDirectory((Join-Path ([IO.Path]::GetTempPath()) ('management-publish-' + [guid]::NewGuid().ToString('N'))))
try {
    foreach ($scenario in 'empty','complete','etag-race','corrupt','receipted') {
        $case = [IO.Directory]::CreateDirectory((Join-Path $sandbox.FullName $scenario))
        $cloudFolder = [IO.Directory]::CreateDirectory((Join-Path $case.FullName 'cloud'))
        $local = Join-Path $case.FullName $package
        $remote = Join-Path $cloudFolder.FullName $package
        [IO.File]::WriteAllBytes($local,[byte[]](1,2,3,4))
        $step = if ($scenario -eq 'complete') {'interrupt-complete'} else {'interrupt-empty'}
        $interrupt = Invoke-PublisherExample $case.FullName $step
        $expected = if ($scenario -eq 'complete') {68} else {67}
        if ($interrupt.Code -ne $expected) { throw "Fixture did not interrupt $scenario (exit $($interrupt.Code), $($interrupt.Message))" }
        if ($scenario -eq 'corrupt') { [IO.File]::WriteAllBytes($remote,[byte[]](9,9,9,9)) }
        if ($scenario -eq 'receipted') { [IO.File]::WriteAllText([IO.Path]::ChangeExtension($local,'.cloud.json'),'{}') }
        $step = if ($scenario -eq 'etag-race') {'etag-race'} else {'retry'}
        $retry = Invoke-PublisherExample $case.FullName $step
        $code = $retry.Code
        $result = $retry.Message
        $preserved = @(Get-ChildItem -LiteralPath $cloudFolder.FullName -Filter 'incomplete-*')
        if ($scenario -in 'empty','complete') {
            if ($code -ne 0 -or (Get-FileHash $remote).Hash -cne (Get-FileHash $local).Hash) { throw "Failed recovery in $scenario ($result)" }
            if ($scenario -eq 'empty' -and ($preserved.Count -ne 1 -or $preserved[0].Length -ne 0)) { throw 'Lost the incomplete file' }
            if ($scenario -eq 'complete' -and $preserved.Count) { throw 'Moved an already completed file' }
        } else {
            $expectedFailure = switch ($scenario) {
                'etag-race'  { '412 Precondition Failed' }
                'corrupt'    { 'The cloud copy failed checksum verification.' }
                'receipted'  { 'The empty backup item cannot be reconciled safely.' }
            }
            if ($code -ne 1 -or $result -cne $expectedFailure) {
                throw "Wrong failure in $scenario (exit $code, $result)"
            }
            if ($preserved.Count -or ![IO.File]::Exists($remote)) { throw "Changed a conflicting item in $scenario" }
            $expectedBytes = if ($scenario -eq 'corrupt') { '9,9,9,9' } else { '' }
            if (([IO.File]::ReadAllBytes($remote) -join ',') -cne $expectedBytes) { throw "Overwrote $scenario" }
        }
    }
    # Run the enrolled scheduler's delivery loop at the soft deadline. The
    # next source remains queued and the status records which file is next.
    $tokens = $null
    $errors = $null
    $runner = [Management.Automation.Language.Parser]::ParseFile(
        (Join-Path $PSScriptRoot 'Invoke-ManagementBackup.ps1'), [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw $errors[0] }
    $loop = $runner.Find({param($n) $n -is [Management.Automation.Language.ForEachStatementAst] -and
        $n.Variable.VariablePath.UserPath -eq 'ready' -and $n.Condition.Extent.Text -eq '$pending'}, $true)
    if (!$loop) { throw 'Missing pending backup loop' }
    $Job = 'Wal'
    $uploaded = 1
    $state = 'running'
    $nextPackage = $null
    $elapsed = @{Elapsed=[TimeSpan]::FromMinutes(4)}
    $pending = @([pscustomobject]@{Name='pending.ready.json';FullName=(Join-Path $sandbox.FullName 'absent.ready.json')})
    try {
        . ([scriptblock]::Create($loop.Extent.Text))
        throw 'Delivery continued after its budget'
    } catch {
        if ($state -cne 'deferred' -or $nextPackage -cne 'pending.ready.json' -or $uploaded -ne 1) { throw }
    }
    'Six isolated backup interruption, conflict and scheduled-budget checks passed.'
} finally {
    # Only the GUID-named test directory created above can be removed.
    $temp = [IO.Path]::GetFullPath([IO.Path]::GetTempPath()).TrimEnd('\')
    if ($sandbox.Parent.FullName -ieq $temp -and $sandbox.Name -cmatch '^management-publish-[0-9a-f]{32}$') {
        Remove-Item -LiteralPath $sandbox.FullName -Recurse -Force
    }
}
