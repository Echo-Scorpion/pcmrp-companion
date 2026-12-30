# Real tiny raw-file inventories/copies/deletion in a dedicated TestDrive root.
# Only administrator permissions and create-directory ACLs are substituted.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostRuntime','HostInstallation','HostSourceRetention')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }
$script:retentionOriginalCopy=(Get-Command Copy-CompanionPinnedInput).ScriptBlock

Describe 'Companion original capture preservation' {
    BeforeEach {
        $parent=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $root=Join-Path $parent 'Companion'; $reader=Join-Path $parent 'PCMRPSourceReader'
        $capture=[guid]::NewGuid().ToString('N'); $otherCapture=[guid]::NewGuid().ToString('N')
        $working=Join-Path $reader ('captures/'+$capture)
        $history=Join-Path $root ('admin/source-history/'+$capture)
        foreach ($path in @((Join-Path $root 'admin'),(Join-Path $root 'backend'),$working)) { $null=New-Item -ItemType Directory -Path $path -Force }
        $owner=@{root=$root;ids=@{app=[guid]::NewGuid().ToString('D');database=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}}
        foreach ($pair in @(@('admin/service.id','app'),@('admin/cluster.id','database'),@('admin/source-instance.id','source'),@('backend/instance.id','app'),@('backend/source-instance.id','source'))) {
            [IO.File]::WriteAllText((Join-Path $root $pair[0]),$owner.ids[$pair[1]])
        }
        $files=@(foreach ($name in @('PARTMAST.DBF','BOM.DBF','SALES.DBF','PURCHASE.DBF','BOM.FPT')) {
            $path=Join-Path $working $name; [IO.File]::WriteAllText($path,('synthetic '+$name))
            @{name=$name;bytes=(Get-Item -LiteralPath $path).Length;sha256=(Get-FileHash -LiteralPath $path).Hash;lastWriteUtcTicks=639270019445714197L}
        })
        $receipt=@{schema='pcmrp-source-capture-2';instanceId=$owner.ids.source;captureId=$capture;files=$files}
        function Save-RetentionFixture {
            [IO.File]::WriteAllText((Join-Path $working 'complete.json'),($receipt | ConvertTo-Json -Depth 5 -Compress))
            $script:retentionHash=(Get-FileHash -LiteralPath (Join-Path $working 'complete.json')).Hash.ToLowerInvariant()
            [IO.File]::WriteAllText((Join-Path $root 'admin/source-retention.json'),(@{schema='companion-source-retention-1';
                instanceId=$owner.ids.app;sourceInstanceId=$owner.ids.source;keepSuccessfulWorkingCopies=2;
                migrationCaptures=@(@{captureId=$capture;receiptSha256=$script:retentionHash},@{captureId=$otherCapture;receiptSha256=('f'*64)})} | ConvertTo-Json -Depth 5 -Compress))
        }
        Save-RetentionFixture
        $script:retentionCopyFails=$false; $script:retentionRemovalFails=$false; $script:retentionPermissionFails=$false
        Mock Assert-PilotDescriptor {}
        Mock New-PilotDirectory { if (Test-Path -LiteralPath $Path) { throw 'Existing retained work' }; $null=New-Item -ItemType Directory -Path $Path }
        Mock Assert-PilotTreeAccess { if ($script:retentionPermissionFails) { throw 'Archive permissions differ' } }
        Mock Copy-CompanionPinnedInput {
            if ($script:retentionCopyFails -and $Target.EndsWith('BOM.DBF')) { throw 'Interrupted archive copy' }
            & $script:retentionOriginalCopy $Source $Target $Bytes $Sha256
        }
        Mock Remove-Item {
            if ($script:retentionRemovalFails -and $LiteralPath.EndsWith('BOM.DBF')) { throw 'Interrupted removal' }
            [IO.File]::Delete($LiteralPath)
        }
    }
    It 'preserves complete original bytes before removing only the selected working duplicate' {
        $other=Join-Path $reader ('captures/'+$otherCapture); $null=New-Item -ItemType Directory -Path $other
        [IO.File]::WriteAllText((Join-Path $other 'unrelated'),'retained')
        $value=Archive-CompanionMigrationCapture $owner $capture $script:retentionHash
        $value.archiveVerified | Should Be $true; $value.workingCopyRemoved | Should Be $true
        Test-Path -LiteralPath $working | Should Be $false
        [IO.File]::ReadAllText((Join-Path $other 'unrelated')) | Should Be 'retained'
        $archive=Join-Path $history 'capture'
        (Read-CompanionWorkingCapture $archive $owner.ids.source $capture $script:retentionHash).files.Count | Should Be 6
        (Read-PilotRuntimeJson (Join-Path $history 'complete.json')).archiveVerified | Should Be $true
        { Archive-CompanionMigrationCapture $owner $capture $script:retentionHash } | Should Throw
    }
    It 'admits native routing comments under the current capture schema and rejects guessed memo files' {
        $path=Join-Path $working 'RTMPLATE.DBF'
        [IO.File]::WriteAllText($path,'synthetic routing comments')
        $receipt.files+=@{name='RTMPLATE.DBF';bytes=(Get-Item $path).Length;sha256=(Get-FileHash $path).Hash;lastWriteUtcTicks=639270019445714197L}
        Save-RetentionFixture
        $result=Read-CompanionWorkingCapture $working $owner.ids.source $capture $script:retentionHash
        @($result.files | Where-Object name -ceq 'RTMPLATE.DBF').Count | Should Be 1
        $receipt.schema='pcmrp-source-capture-1'
        Save-RetentionFixture
        { Read-CompanionWorkingCapture $working $owner.ids.source $capture $script:retentionHash } | Should Throw
        $receipt.schema='pcmrp-source-capture-2'
        $receipt.files[-1].name='RTMPLATE.FPT'
        Save-RetentionFixture
        { Read-CompanionWorkingCapture $working $owner.ids.source $capture $script:retentionHash } | Should Throw
    }
    It 'supports the preserved original capture schema without purchase data' {
        Microsoft.PowerShell.Management\Remove-Item -LiteralPath (Join-Path $working 'PURCHASE.DBF')
        $receipt.schema='pcmrp-source-capture-1'; $receipt.files=@($files | Where-Object name -ne 'PURCHASE.DBF'); Save-RetentionFixture
        (Archive-CompanionMigrationCapture $owner $capture $script:retentionHash).archiveVerified | Should Be $true
    }
    It 'refuses unselected captures and changed receipt pins without changing files' {
        { Archive-CompanionMigrationCapture $owner $capture ('e'*64) } | Should Throw 'not selected'
        { Archive-CompanionMigrationCapture $owner ([guid]::NewGuid().ToString('N')) $script:retentionHash } | Should Throw 'not selected'
        Test-Path -LiteralPath $history | Should Be $false
        Assert-MockCalled Remove-Item -Exactly 0 -Scope It
    }
    It 'refuses changed <kind> before an archive is claimed' -TestCases @(@{kind='extra'},@{kind='bytes'},@{kind='link'},@{kind='directory'}) {
        param($kind)
        if ($kind -eq 'extra') { [IO.File]::WriteAllText((Join-Path $working 'unexpected'),'new') }
        if ($kind -eq 'bytes') { [IO.File]::AppendAllText((Join-Path $working 'BOM.DBF'),'new') }
        if ($kind -eq 'link') { $null=New-Item -ItemType HardLink -Path (Join-Path $parent 'linked.dbf') -Target (Join-Path $working 'BOM.DBF') }
        if ($kind -eq 'directory') { $null=New-Item -ItemType Directory -Path (Join-Path $working 'nested') }
        { Archive-CompanionMigrationCapture $owner $capture $script:retentionHash } | Should Throw
        Test-Path -LiteralPath $history | Should Be $false
        Assert-MockCalled Remove-Item -Exactly 0 -Scope It
    }
    It 'rejects unsafe manifest names and oversized bounds' -TestCases @(@{kind='path'},@{kind='duplicate'},@{kind='oversized'},@{kind='wrongSource'}) {
        param($kind)
        if ($kind -eq 'path') { $receipt.files[0].name='../outside.DBF' }
        if ($kind -eq 'duplicate') { $receipt.files[1].name=$receipt.files[0].name }
        if ($kind -eq 'oversized') { $receipt.files[0].bytes=268435457L }
        if ($kind -eq 'wrongSource') { $receipt.instanceId=[guid]::NewGuid().ToString('D') }
        Save-RetentionFixture
        { Archive-CompanionMigrationCapture $owner $capture $script:retentionHash } | Should Throw
        Assert-MockCalled Remove-Item -Exactly 0 -Scope It
    }
    It 'retains an interrupted archive without removing source bytes or adopting it' {
        $script:retentionCopyFails=$true
        { Archive-CompanionMigrationCapture $owner $capture $script:retentionHash } | Should Throw 'Interrupted archive copy'
        Test-Path -LiteralPath (Join-Path $working 'PARTMAST.DBF') | Should Be $true
        Test-Path -LiteralPath (Join-Path $history 'archived.json') | Should Be $false
        Assert-MockCalled Remove-Item -Exactly 0 -Scope It
        $script:retentionCopyFails=$false
        { Archive-CompanionMigrationCapture $owner $capture $script:retentionHash } | Should Throw 'retained work'
    }
    It 'refuses removal when copied archive permissions are unverified' {
        $script:retentionPermissionFails=$true
        { Archive-CompanionMigrationCapture $owner $capture $script:retentionHash } | Should Throw 'permissions differ'
        Assert-MockCalled Remove-Item -Exactly 0 -Scope It
        Test-Path -LiteralPath (Join-Path $history 'archived.json') | Should Be $false
    }
    It 'preserves the complete verified archive if removal is interrupted' {
        $script:retentionRemovalFails=$true
        { Archive-CompanionMigrationCapture $owner $capture $script:retentionHash } | Should Throw 'Interrupted removal'
        (Read-CompanionWorkingCapture (Join-Path $history 'capture') $owner.ids.source $capture $script:retentionHash).files.Count | Should Be 6
        Test-Path -LiteralPath (Join-Path $history 'archived.json') | Should Be $true
        Test-Path -LiteralPath (Join-Path $history 'complete.json') | Should Be $false
    }
}
