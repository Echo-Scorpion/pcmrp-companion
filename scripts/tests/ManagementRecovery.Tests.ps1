#requires -Version 5.1
# Offline examples. Parse only the queue functions and conditions. Only the
# simulated worker below can "capture" anything. It writes to Pester TestDrive.
$ErrorActionPreference = 'Stop'
function Read-BackupExampleAst([string]$File) {
    $tokens = $null
    $errors = $null
    $path = Join-Path $PSScriptRoot ('..\service\' + $File)
    $tree = [Management.Automation.Language.Parser]::ParseFile($path, [ref]$tokens, [ref]$errors)
    if ($errors.Count) { throw $errors[0] }
    return $tree
}

$queueAst = Read-BackupExampleAst 'Invoke-ManagementBackup.ps1'
$publisherAst = Read-BackupExampleAst 'Publish-ManagementBackup.ps1'
foreach ($name in 'Get-PendingBackupReceipts','Test-RecentBackupCapture','Test-NightlyBaseCaptured') {
    $matchesFound = @($queueAst.FindAll({param($node)
        $node -is [Management.Automation.Language.FunctionDefinitionAst] -and $node.Name -ceq $name
    }, $true))
    if ($matchesFound.Count -ne 1) { throw "Expected one $name" }
    . ([scriptblock]::Create($matchesFound[0].Extent.Text))
}

function Get-CaptureStep([string]$Condition, [switch]$ConditionOnly) {
    $nodes = @($queueAst.FindAll({param($node)
        $node -is [Management.Automation.Language.IfStatementAst] -and
            $node.Clauses[0].Item1.Extent.Text.Contains($Condition)
    }, $true))
    if ($nodes.Count -ne 1) { throw "Expected one decision for $Condition" }
    $step = if ($ConditionOnly) { $nodes[0].Clauses[0].Item1 } else { $nodes[0] }
    foreach ($cmd in $step.FindAll({param($n) $n -is [Management.Automation.Language.CommandAst]}, $true)) {
        if ($cmd.GetCommandName() -cnotin @(
            'Get-PendingBackupReceipts','Test-NightlyBaseCaptured','Test-RecentBackupCapture',
            'Invoke-BackupWorker','Where-Object','Select-Object','Get-Content','ConvertFrom-Json'
        )) { throw 'Unexpected queue command' }
    }
    return [scriptblock]::Create($step.Extent.Text)
}

function Add-TestReceipt([string]$Key,[datetimeoffset]$Created,[string]$System='cluster-a') {
    $path = Join-Path $work.FullName ($Key + '.ready.json')
    $metadata = @{
        createdUtc=$Created.ToUniversalTime().ToString('o')
        kind=$Key.Split('-')[1]
        systemIdentifier=$System
    }
    [IO.File]::WriteAllText($path,($metadata | ConvertTo-Json))
    [IO.File]::SetLastWriteTimeUtc($path,$Created.UtcDateTime)
}

Describe 'Delivery and retry decisions on synthetic backup receipts' {
    BeforeEach {
        # Windows Pester 3 shares the drive between cases within this block.
        $work = [IO.Directory]::CreateDirectory((Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))))
        $configuration = @{namespace='mine';system_identifier='cluster-a'}
        $kinds = @('app','wal')
        $now = [datetimeoffset]::UtcNow
    }

    It 'checks only outstanding uploads for every subset of completed receipts' {
        $check = Get-CaptureStep 'AddMinutes(-15)' -ConditionOnly
        $pending = @()
        $keys = 'mine-app-old','mine-wal-old','mine-app-new'
        Add-TestReceipt 'other-wal-late' $now.AddHours(-3)
        Add-TestReceipt 'mine-base-late' $now.AddHours(-2)
        Add-TestReceipt $keys[0] $now.AddMinutes(-31)
        Add-TestReceipt $keys[1] $now.AddMinutes(-21)
        Add-TestReceipt $keys[2] $now.AddMinutes(-1)
        $pending = @(Get-PendingBackupReceipts $work $configuration.namespace $kinds)
        $pending.Count | Should Be 3
        foreach ($mask in 0..7) {
            foreach ($i in 0..2) {
                $receipt = Join-Path $work.FullName ($keys[$i] + '.cloud.json')
                if ($mask -band (1 -shl $i)) { [IO.File]::WriteAllText($receipt,'{}') }
                else { [IO.File]::Delete($receipt) }
            }
            [bool](& $check) | Should Be (($mask -band 3) -ne 3)
        }
    }

    It 'keeps an ordered queue across captures and retries even when timestamps tie' {
        $job='Wal'
        $decide = Get-CaptureStep 'Test-RecentBackupCapture'
        $calls = [Collections.Generic.List[string]]::new()
        function Invoke-BackupWorker([string]$Command) { $calls.Add($Command) }
        Add-TestReceipt 'mine-wal-first' $now.AddHours(-2)
        Add-TestReceipt 'mine-app-tie' $now.AddHours(-1)
        Add-TestReceipt 'mine-wal-tie' $now.AddHours(-1)
        Add-TestReceipt 'other-app-new' $now
        Add-TestReceipt 'mine-app-new' $now
        $pending = @(Get-PendingBackupReceipts $work $configuration.namespace $kinds)
        . $decide
        $calls.Count | Should Be 0
        ($pending.Name -join ',') | Should BeExactly 'mine-wal-first.ready.json,mine-app-tie.ready.json,mine-wal-tie.ready.json,mine-app-new.ready.json'
        Add-TestReceipt 'mine-app-new' $now.AddMinutes(-9)
        . $decide
        ($calls -join ',') | Should BeExactly 'capture-application,seal-wal'
        $pending.Count | Should Be 4
        Test-RecentBackupCapture $work 'mine' $now.AddMinutes(-9).UtcDateTime | Should Be $true
        Test-RecentBackupCapture $work 'mine' $now.AddMinutes(-9).UtcDateTime.AddSeconds(1) | Should Be $false
    }

    It 'captures each local night exactly once while yesterday is still uploading' {
        $job='Base'
        $kinds=@('base')
        $capture = Get-CaptureStep "'Base' -and !(Test-NightlyBaseCaptured"
        $startedUtc = [datetimeoffset]::new([datetime]::new(2026,7,13,23,59,58,[DateTimeKind]::Local))
        $baseCaptureFailed=$false
        $calls=[Collections.Generic.List[string]]::new()
        function Invoke-BackupWorker([string]$Command) {
            if ($Command -cne 'capture-base') { throw 'Unexpected worker operation' }
            $calls.Add($Command)
            Add-TestReceipt ('mine-base-night'+$calls.Count) $startedUtc
        }
        Add-TestReceipt 'mine-base-old' $startedUtc.AddDays(-1)
        Add-TestReceipt 'mine-base-other' $startedUtc 'cluster-b'
        $pending = @(Get-PendingBackupReceipts $work $configuration.namespace $kinds)
        . $capture
        . $capture
        $calls.Count | Should Be 1
        $startedUtc = $startedUtc.AddSeconds(4)
        . $capture
        . $capture
        $calls.Count | Should Be 2
        $baseCaptureFailed | Should Be $false
        $pending.Count | Should Be 4
        $pending[0].Name | Should BeExactly 'mine-base-old.ready.json'
        $pending[-1].Name | Should BeExactly 'mine-base-night2.ready.json'
    }
}

Describe 'Retry after an incomplete upload using a simulated document library' {
    It 'preserves an empty upload before retry and trusts only a verified readback' {
        $found = @($publisherAst.FindAll({param($n)
            $n -is [Management.Automation.Language.FunctionDefinitionAst] -and $n.Name -ceq 'Publish-PreparedBackup'
        },$true))
        $found.Count | Should Be 1
        foreach ($call in $found[0].Body.FindAll({param($n) $n -is [Management.Automation.Language.CommandAst]},$true)) {
            @('Invoke-RestMethod','Invoke-WebRequest','Test-Path','Join-Path','ConvertTo-Json',
              'New-Object','Remove-Item','Get-FileHash') -ccontains $call.GetCommandName() | Should Be $true
        }
        $send = $found[0].Body.GetScriptBlock()
        $source = Join-Path $TestDrive 'synthetic-fixture.pmb'
        [IO.File]::WriteAllBytes($source,[byte[]](1,2,3,4))
        $package = Get-Item -LiteralPath $source
        $hash = (Get-FileHash -LiteralPath $source).Hash
        $changes = [Collections.Generic.List[string]]::new()

        function New-TestUpload([string]$Leaf,[int]$Size) {
            [pscustomobject]@{
                name=$Leaf; size=$Size; id='File1'; parentReference=@{id='Library1'}
                file=@{}; eTag='"example"'; '@microsoft.graph.downloadUrl'='https://fixture.invalid/check'
            }
        }
        function Invoke-RestMethod($Method,$Uri,$Headers,$TimeoutSec,$ContentType,$Body,$MaximumRedirection,$InFile) {
            $changes.Add($Method)
            switch ($Method) {
                'Get' {
                    if ($changes.Count -eq 1 -and $scenario -ne 'complete') {
                        return New-TestUpload $package.Name 0
                    }
                    return New-TestUpload $package.Name 4
                }
                'Patch' {
                    $leaf = ($Body | ConvertFrom-Json).name
                    if ($leaf -cnotmatch '^incomplete-[0-9a-f]{32}-synthetic-fixture\.pmb$' -or
                        $Headers['If-Match'] -cne '"example"') { throw 'Wrong preservation request' }
                    if ($scenario -eq 'new-version') { throw 'Version changed' }
                    return New-TestUpload $leaf 0
                }
                'Post' {
                    if (($Body | ConvertFrom-Json).item.'@microsoft.graph.conflictBehavior' -cne 'fail') {
                        throw 'Expected a new upload'
                    }
                    return @{uploadUrl='https://fixture.invalid/session'}
                }
                'Put' {
                    if ((Get-FileHash -LiteralPath $InFile).Hash -cne $hash -or $Headers['Content-Range'] -cne 'bytes 0-3/4') {
                        throw 'Wrong upload'
                    }
                    return New-TestUpload $package.Name 4
                }
                default { throw 'Unexpected simulated request' }
            }
        }
        function Invoke-WebRequest($Uri,[switch]$UseBasicParsing,$MaximumRedirection,$OutFile,$TimeoutSec) {
            $changes.Add('Check')
            if ($scenario -eq 'bad-download') { [IO.File]::WriteAllBytes($OutFile,[byte[]](9,9,9,9)) }
            else { [IO.File]::Copy($package.FullName,$OutFile) }
        }
        $sendExample = {
            & $send -Source $package -ExpectedSha256 $hash -Root 'https://fixture.invalid' -FolderId 'Library1' -SharePointHost 'fixture.invalid' -Authorization @{}
        }
        foreach ($scenario in 'empty','complete','new-version','bad-download','prior-receipt') {
            $changes.Clear()
            switch ($scenario) {
                'new-version' {
                    { & $sendExample } | Should Throw 'Version changed'
                    ($changes -join ',') | Should BeExactly 'Get,Patch'
                }
                'prior-receipt' {
                    [IO.File]::WriteAllText([IO.Path]::ChangeExtension($source,'.cloud.json'),'{}')
                    { & $sendExample } | Should Throw 'cannot be reconciled safely'
                    ($changes -join ',') | Should BeExactly 'Get'
                }
                'bad-download' {
                    { & $sendExample } | Should Throw 'checksum verification'
                    ($changes -join ',') | Should BeExactly 'Get,Patch,Post,Put,Get,Check'
                }
                default {
                    $receipt = & $sendExample | ConvertFrom-Json
                    $receipt.sha256 | Should BeExactly $hash
                    $receipt.bytes | Should Be 4
                    $expected = if ($scenario -eq 'empty') { 'Get,Patch,Post,Put,Get,Check' } else { 'Get,Get,Check' }
                    ($changes -join ',') | Should BeExactly $expected
                }
            }
            (Get-FileHash -LiteralPath $source).Hash | Should BeExactly $hash
            @(Get-ChildItem -LiteralPath $TestDrive -Force | Where-Object { $_.Name -like '*.fragment' -or $_.Name -like '.download-*' }).Count | Should Be 0
        }
    }
}
