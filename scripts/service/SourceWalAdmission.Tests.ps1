# Only disposable files in TestDrive rotate. Use the Windows missing-item error
# and actual directory enumeration so a replacement cannot be skipped.
. (Join-Path $PSScriptRoot '../probes/policy-service/HostPackage.ps1')
. (Join-Path $PSScriptRoot '../probes/policy-service/HostSecurity.ps1')
Describe 'Live WAL turnover during read-only owner admission' {
    It 'handles <case> during an installation inspection' -TestCases @(
        @{case='one ordinary retirement';leaf='000000010000000100000001';limit=1;optIn=$true;outcome='complete'}
        @{case='a replacement with unsafe access';leaf='000000010000000100000001';limit=1;optIn=$true;outcome='bad replacement'}
        @{case='a third consecutive retirement';leaf='000000010000000100000001';limit=3;optIn=$true;outcome='missing'}
        @{case='an unrelated filename';leaf='archive_status.note';limit=1;optIn=$true;outcome='missing'}
        @{case='an unrelated directory';leaf='000000010000000100000001';limit=1;optIn=$true;outcome='outside'}
        @{case='strict read-only setup admission';leaf='000000010000000100000001';limit=1;optIn=$false;outcome='missing'}
    ) {
        param($case,$leaf,$limit,$optIn,$outcome)
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $dir=if($outcome -eq 'outside'){Join-Path $root 'runtime'}else{Join-Path $root 'database/data/pg_wal'}
        $null=New-Item -ItemType Directory -Path $dir -Force
        $script:turnNext=Join-Path $dir $leaf
        [IO.File]::WriteAllText($script:turnNext,'retained first file')
        $script:turnCount=0
        $script:checkedReplacement=$false
        function Assert-PilotPath($Path) {
            if($Path -ceq $script:turnNext -and $script:turnCount -lt $limit){
                $script:turnCount++
                [IO.File]::Delete($Path)
                $script:turnNext=Join-Path $dir ('0000000100000001{0:X8}' -f (1+$script:turnCount))
                [IO.File]::WriteAllText($script:turnNext,'retained replacement')
            }
            $null=Get-Item -LiteralPath $Path -Force -ErrorAction Stop
        }
        function Get-Acl($LiteralPath) { return $LiteralPath }
        function Assert-PilotDescriptor($Acl) {
            if ($Acl -ceq $script:turnNext -and $script:turnCount) {
                $script:checkedReplacement=$true
                if ($outcome -eq 'bad replacement') { throw 'Replacement ACL differs' }
            }
        }
        $plan=@{''=@{grants=@{};inherit=$true}}
        if($outcome -eq 'complete'){
            (Assert-PilotTreeAccess $root '' $plan -CountEntries -AllowWalTurnover:$optIn) | Should Be 5
            $script:checkedReplacement | Should Be $true
        } elseif ($outcome -eq 'bad replacement') {
            { Assert-PilotTreeAccess $root '' $plan -AllowWalTurnover:$optIn } | Should Throw 'Replacement ACL differs'
            $script:checkedReplacement | Should Be $true
        } else {
            { Assert-PilotTreeAccess $root '' $plan -AllowWalTurnover:$optIn } | Should Throw 'Cannot find path'
        }
        $script:turnCount | Should Be $limit
    }
    It 'handles <case> while an archive marker is changing' -TestCases @(
        @{case='ready retiring at the native handle check';directory='database/data/pg_wal/archive_status';marker='0000000100000019000000BD.ready';result='late-rename'}
        @{case='ready becoming done';directory='database/data/pg_wal/archive_status';marker='0000000100000019000000BD.ready';result='rename'}
        @{case='done retiring';directory='database/data/pg_wal/archive_status';marker='0000000100000019000000BD.done';result='retire'}
        @{case='replacement permissions changing';directory='database/data/pg_wal/archive_status';marker='0000000100000019000000BD.ready';result='bad-acl'}
        @{case='a similarly named status file';directory='database/data/pg_wal/archive_status';marker='0000000100000019000000BD.ready.bak';result='reject'}
        @{case='a raw segment name in the marker directory';directory='database/data/pg_wal/archive_status';marker='0000000100000019000000BD';result='reject'}
        @{case='a marker outside archive_status';directory='database/data/pg_wal';marker='0000000100000019000000BD.ready';result='reject'}
        @{case='a nested lookalike directory';directory='database/data/pg_wal/other/archive_status';marker='0000000100000019000000BD.ready';result='reject'}
    ) {
        param($case,$directory,$marker,$result)
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $dir=Join-Path $root $directory
        $null=New-Item -ItemType Directory -Force -Path $dir
        $original=Join-Path $dir $marker
        $replacement=Join-Path $dir '0000000100000019000000BD.done'
        [IO.File]::WriteAllText($original,'')
        $script:turned=$false
        $script:checkedDone=$false
        function Assert-PilotPath($Path) {
            if ($Path -ceq $original -and -not $script:turned -and $result -ne 'late-rename') {
                if ($result -in @('rename','bad-acl')) { [IO.File]::Move($Path,$replacement) }
                else { [IO.File]::Delete($Path) }
                $script:turned=$true
            }
            $null=Get-Item -LiteralPath $Path -ErrorAction Stop
        }
        if ($result -eq 'late-rename') {
            # Load the real native verifier, then turn the file after path lookup.
            Assert-PilotSingleFile $original
            function Assert-PilotSingleFile($Path) {
                if ($Path -ceq $original -and -not $script:turned) {
                    [IO.File]::Move($Path,$replacement)
                    $script:turned=$true
                }
                [Pcmrp.PilotSetup.SingleFile]::Assert($Path)
            }
        }
        function Get-Acl($LiteralPath) { return $LiteralPath }
        function Assert-PilotDescriptor($Acl) {
            if ($script:turned -and $Acl -ceq $replacement) {
                $script:checkedDone=$true
                if ($result -eq 'bad-acl') { throw 'Replacement ACL differs' }
            }
        }
        $plan=@{''=@{grants=@{};inherit=$true}}
        if ($result -in @('rename','late-rename')) {
            (Assert-PilotTreeAccess $root '' $plan -CountEntries -AllowWalTurnover) | Should Be 6
            $script:checkedDone | Should Be $true
        } elseif ($result -eq 'retire') {
            (Assert-PilotTreeAccess $root '' $plan -CountEntries -AllowWalTurnover) | Should Be 5
        } elseif ($result -eq 'bad-acl') {
            { Assert-PilotTreeAccess $root '' $plan -AllowWalTurnover } | Should Throw 'Replacement ACL differs'
            $script:checkedDone | Should Be $true
        } else {
            { Assert-PilotTreeAccess $root '' $plan -AllowWalTurnover } | Should Throw 'Cannot find path'
        }
        $script:turned | Should Be $true
    }
}
