# Only isolated temporary files are compressed. The service and its archives are never used.
foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
. (Join-Path $PSScriptRoot 'HostSourceCycle.ps1')
Describe 'Changed-generation capacity and lossless snapshot storage' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $request=[guid]::NewGuid().ToString('N')
        $dirs=@((Join-Path $root ('admin/operations/'+$request+'/generation')),(Join-Path $root ('generations/'+$request)))
        $snapshots=@(foreach($dir in $dirs) {
            $null=New-Item -ItemType Directory -Path $dir -Force
            $file=Join-Path $dir 'snapshot.db'
            [IO.File]::WriteAllBytes($file,[byte[]]::new(196608))
            $file
        })
        $hash=(Get-FileHash -LiteralPath $snapshots[0]).Hash.ToLowerInvariant()
        $proof=@{schema='companion-source-staged-1';setupRequest=$request;storageKey=$request;snapshotSha256=$hash;published=$false}
        $owner=@{root=$root}
    }
    It 'counts each published snapshot once and reserves space for both future copies' {
        $result=Get-CompanionSourceCapacity $root
        $result.publishedSnapshotCount | Should Be 1
        $result.publishedLogicalBytes | Should Be 196608
        $result.snapshotBytesPerDayAt48Changes | Should Be (196608*2*48)
        $result.reserveBytes | Should Be (6GB+512MB)
        $result.snapshotOnlyDaysToReserve | Should Not BeNullOrEmpty
    }
    It 'forecasts the retained native pair once per publication' {
        $source=Join-Path $dirs[1] 'source'
        $null=New-Item -ItemType Directory -Path $source
        [IO.File]::WriteAllBytes((Join-Path $source 'BOM.DBF'),[byte[]]::new(25))
        [IO.File]::WriteAllBytes((Join-Path $source 'BOM.FPT'),[byte[]]::new(15))
        $result=Get-CompanionSourceCapacity $root
        $result.publishedBomSourceBytes | Should Be 40
        $result.retainedBytesPerDayAt48Changes | Should Be ((196608*2+40)*48)
    }
    It 'can continue after the first copy was compressed without changing either original' {
        $drive=[IO.DriveInfo]::new([IO.Path]::GetPathRoot($root))
        if($drive.DriveFormat -cne 'NTFS'){ Set-TestInconclusive 'Requires NTFS';return }
        $before=@($snapshots | ForEach-Object {(Get-Acl -LiteralPath $_).Sddl})
        $null=& (Join-Path ([Environment]::GetFolderPath('System')) 'compact.exe') /C /Q $snapshots[0]
        (Compress-CompanionUnpublishedSnapshots $owner $request $proof) | Should Be 'both-compressed'
        for($i=0;$i -lt $snapshots.Count;$i++) {
            (Get-FileHash -LiteralPath $snapshots[$i]).Hash | Should Be $hash.ToUpperInvariant()
            (Get-Acl -LiteralPath $snapshots[$i]).Sddl | Should Be $before[$i]
            [bool]([IO.File]::GetAttributes($snapshots[$i]) -band [IO.FileAttributes]::Compressed) | Should Be $true
        }
    }
    It 'rejects a different sealed copy before attempting either compression' {
        [IO.File]::AppendAllText($snapshots[1],'changed')
        { Compress-CompanionUnpublishedSnapshots $owner $request $proof } | Should Throw 'differs before compression'
        [bool]([IO.File]::GetAttributes($snapshots[0]) -band [IO.FileAttributes]::Compressed) | Should Be $false
    }
    It 'preserves an existing publication' {
        $null=New-Item -ItemType Directory -Path (Join-Path $root ('admin/source-refresh/'+$request)) -Force
        { Compress-CompanionUnpublishedSnapshots $owner $request $proof } | Should Throw 'already submitted'
    }
}
