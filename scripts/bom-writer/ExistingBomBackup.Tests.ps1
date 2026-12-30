Describe 'Existing BOM native checkpoint and restoration' {
    BeforeEach {
        $runs=Join-Path $env:LOCALAPPDATA 'PCMRPCompanion\Rehearsals\engineering-bom-970p\direct-writer-qualification\runs'
        $script:caseId=[guid]::NewGuid().ToString('N')
        $script:casePath=Join-Path $runs $script:caseId
        $script:backend=Join-Path $script:casePath 'backend'
        $script:data=Join-Path $script:casePath 'data'
        $script:snapshot=Join-Path $script:casePath 'snapshot'
        $script:restore=Join-Path $script:casePath 'restore'
        $script:backupCommand=Join-Path $PSScriptRoot 'Backup-ExistingBomRelease.ps1'
        $null=[IO.Directory]::CreateDirectory((Join-Path $script:backend 'bom-writer-journal'))
        $null=[IO.Directory]::CreateDirectory($script:data)
        foreach($leaf in @('BOM.DBF','BOM.FPT','BOM.CDX','BOMPROOT.IDX','RTMPLATE.DBF','RTMPLATE.CDX','RTMPLATE.IDX','PARTMAST.DBF','PARTMAST.FPT','PARTMAST.CDX')) {
            [IO.File]::WriteAllText((Join-Path $script:data $leaf),$leaf)
        }
        [IO.File]::WriteAllBytes((Join-Path $script:backend 'bom-writer-journal\writer.lock'),[byte[]]@())
    }
    AfterEach {
        $runs=Join-Path $env:LOCALAPPDATA 'PCMRPCompanion\Rehearsals\engineering-bom-970p\direct-writer-qualification\runs'
        $expected=Join-Path $runs $script:caseId
        if ($script:caseId -cnotmatch '^[0-9a-f]{32}$' -or [IO.Path]::GetFullPath($script:casePath) -cne $expected) {throw 'Unexpected cleanup scope'}
        Remove-Item -LiteralPath $expected -Recurse -Force
    }
    It 'restores the complete native cohort and matching journal' {
        $null=& $script:backupCommand -Detached -Backend $script:backend -DataPath $script:data -BackupDirectory $script:snapshot
        $proof=& $script:backupCommand -Detached -BackupDirectory $script:snapshot -RestoreToNewDirectory $script:restore
        $proof.state | Should Be 'verified_restored_copy'
        $proof.files | Should Be 11
        [IO.File]::ReadAllText((Join-Path $script:restore 'data\BOM.DBF')) | Should Be 'BOM.DBF'
    }
    It 'rejects a corrupt member without publishing even a partial restore' {
        $null=& $script:backupCommand -Detached -Backend $script:backend -DataPath $script:data -BackupDirectory $script:snapshot
        [IO.File]::AppendAllText((Join-Path $script:snapshot 'data\BOM.FPT'),'changed')
        $reason=$null
        try { & $script:backupCommand -Detached -BackupDirectory $script:snapshot -RestoreToNewDirectory $script:restore } catch { $reason=$_.Exception.Message }
        $reason | Should Match "integrity verification"
        (Test-Path -LiteralPath $script:restore) | Should Be $false
    }
    It 'rejects a writer that already holds a member and a backup inside the company' {
        $stream=[IO.File]::Open((Join-Path $script:data 'BOM.CDX'),'Open','ReadWrite','Read')
        $blocked=$false
        try { & $script:backupCommand -Detached -Backend $script:backend -DataPath $script:data -BackupDirectory $script:snapshot } catch [IO.IOException] { $blocked=$true } finally {$stream.Dispose()}
        $blocked | Should Be $true
        (Test-Path -LiteralPath $script:snapshot) | Should Be $false
        $reason=$null
        try { & $script:backupCommand -Detached -Backend $script:backend -DataPath $script:data -BackupDirectory (Join-Path $script:data 'copy') } catch { $reason=$_.Exception.Message }
        $reason | Should Match "disjoint backup"
    }
    It 'rejects unlisted or ambiguous receipt entries before attempting a restore' {
        $null=& $script:backupCommand -Detached -Backend $script:backend -DataPath $script:data -BackupDirectory $script:snapshot
        $manifest=Join-Path $script:snapshot 'bom-backup.json'
        $original=[IO.File]::ReadAllText($manifest)
        foreach ($name in @('..\..\outside','BOM.FPT','BOM.DBF:alternate')) {
            $changed=$original|ConvertFrom-Json
            $changed.files[0].name=$name
            [IO.File]::WriteAllText($manifest,($changed|ConvertTo-Json -Depth 5))
            $errorText=$null
            try { & $script:backupCommand -Detached -BackupDirectory $script:snapshot -RestoreToNewDirectory $script:restore } catch {$errorText=$_.Exception.Message}
            $errorText | Should Match 'Unexpected|Duplicate'
            (Test-Path -LiteralPath $script:restore) | Should Be $false
        }
        [IO.File]::WriteAllText($manifest,$original)
        $errorText=$null
        try { & $script:backupCommand -Detached -BackupDirectory $script:snapshot -RestoreToNewDirectory $script:restore -ExpectedReceiptSha256 ('0'*64) } catch {$errorText=$_.Exception.Message}
        $errorText | Should Match 'changed during verification'
        (Test-Path -LiteralPath $script:restore) | Should Be $false
    }
    It 'rejects an unexpected backup file and a multiply linked backup member' {
        $null=& $script:backupCommand -Detached -Backend $script:backend -DataPath $script:data -BackupDirectory $script:snapshot
        $outside=Join-Path $script:snapshot 'data\extra.dbf'
        [IO.File]::WriteAllText($outside,'extra')
        $errorText=$null
        try {& $script:backupCommand -Detached -BackupDirectory $script:snapshot -RestoreToNewDirectory $script:restore} catch {$errorText=$_.Exception.Message}
        $errorText | Should Match 'membership differs'
        [IO.File]::Delete($outside)
        $member=Join-Path $script:snapshot 'data\BOM.DBF'
        $null=New-Item -ItemType HardLink -Path (Join-Path $script:casePath 'alias.dbf') -Target $member
        $errorText=$null
        try {& $script:backupCommand -Detached -BackupDirectory $script:snapshot -RestoreToNewDirectory $script:restore} catch {$errorText=$_.Exception.Message}
        $errorText | Should Match 'one native file link'
        (Test-Path -LiteralPath $script:restore) | Should Be $false
    }
    It 'publishes only verified members and can retry after interrupted staging' {
        . (Join-Path $PSScriptRoot 'ExistingBomHost.ps1')
        $source=Join-Path $script:casePath 'source.dll'
        $target=Join-Path $script:data 'target.dll'
        $orphan=Join-Path $script:data ([guid]::NewGuid().ToString('N')+'.dll')
        [IO.File]::WriteAllText($orphan,'partial bytes from an interrupted process')
        [IO.File]::WriteAllText($source,'verified release')
        $sha=(Get-FileHash -LiteralPath $source).Hash
        $errorText=$null
        try {Install-BomVerifiedMember $source $target ('0'*64)} catch {$errorText=$_.Exception.Message}
        $errorText | Should Match 'Staged bytes differ'
        (Test-Path -LiteralPath $target) | Should Be $false
        @(Get-ChildItem (Join-Path $script:data '*.dll')).Count | Should Be 1
        Install-BomVerifiedMember $source $target $sha
        Install-BomVerifiedMember $source $target $sha
        (Get-FileHash -LiteralPath $target).Hash | Should Be $sha
        [IO.File]::ReadAllText($orphan) | Should Be 'partial bytes from an interrupted process'
        [IO.File]::WriteAllText($source,'another build')
        $errorText=$null
        try {Install-BomVerifiedMember $source $target (Get-FileHash -LiteralPath $source).Hash} catch {$errorText=$_.Exception.Message}
        $errorText | Should Match 'different release'
        (Get-FileHash -LiteralPath $target).Hash | Should Be $sha
    }
    It 'requires the protected recovery ACL for production snapshots and restored files' {
        . (Join-Path $PSScriptRoot 'ExistingBomHost.ps1')
        $script:recoveryAcl=New-Object Security.AccessControl.DirectorySecurity
        $script:recoveryAcl.SetSecurityDescriptorSddlForm('O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)')
        Mock Get-Acl {return $script:recoveryAcl}
        Assert-BomPrivateBackupItem $script:data
        foreach ($rights in @('FR','FW')) {
            $script:recoveryAcl.SetSecurityDescriptorSddlForm("O:BAG:BAD:P(A;OICI;FA;;;SY)(A;OICI;FA;;;BA)(A;OICI;$rights;;;BU)")
            $reason=$null
            try { Assert-BomPrivateBackupItem $script:data } catch { $reason=$_.Exception.Message }
            $reason | Should Match 'untrusted writer|must be private'
        }
    }
}
