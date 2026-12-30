foreach ($name in @('HostPackage','HostSecurity','HostRuntime')) { . (Join-Path $PSScriptRoot ('../probes/policy-service/'+$name+'.ps1')) }
foreach ($name in @('HostRuntime','HostInstallation','HostSource','HostRefresh','HostSourceRetention','HostAcquisition','HostSourceCycle','HostSourceObservation')) { . (Join-Path $PSScriptRoot ($name+'.ps1')) }

function Write-TestObservationTable($Path,[string[]]$Names) {
    $header=[byte[]]::new(32);$header[0]=48
    [BitConverter]::GetBytes([uint16](33+32*$Names.Count)).CopyTo($header,8)
    $stream=[IO.File]::Create($Path)
    try {
        $stream.Write($header,0,32)
        foreach ($name in $Names) {
            $field=[byte[]]::new(32);[Text.Encoding]::ASCII.GetBytes($name).CopyTo($field,0)
            $field[11]=78;$field[16]=9;$field[17]=2;$stream.Write($field,0,32)
        }
        $stream.WriteByte(13)
    } finally { $stream.Dispose() }
}

Describe 'Resuming native working-copy retention after a reviewed source' {
    It 'releases the two native predecessors only through the proven two-successor removal boundary' {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $owner=@{root=$root;ids=@{app=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}}
        $older=[guid]::NewGuid().ToString('N');$script:obsPrior=[guid]::NewGuid().ToString('N')
        $review=[guid]::NewGuid().ToString('N');$newer=@([guid]::NewGuid().ToString('N'),[guid]::NewGuid().ToString('N'))
        $captures=Join-Path $root 'reader/captures'
        $journal=Join-Path $root ('admin/source-cycles/'+$script:obsPrior)
        $null=New-Item -ItemType Directory -Path $journal -Force
        Write-PilotNewJson (Join-Path $journal 'intent.json') @{requestId=$script:obsPrior;previousRequest=$older;instanceId=$owner.ids.app;sourceInstanceId=$owner.ids.source}
        [IO.File]::Copy((Join-Path $journal 'intent.json'),(Join-Path $journal 'finished-claim.json'))
        Write-PilotNewJson (Join-Path $journal 'complete.json') @{done=$true}
        foreach ($id in @($older,$script:obsPrior)) {
            $acq=Join-Path $root ('admin/source-acquisitions/'+$id)
            $null=New-Item -ItemType Directory -Path $acq -Force
            Write-PilotNewJson (Join-Path $acq 'prepared.json') @{done=$true}
            $null=New-Item -ItemType Directory -Path (Join-Path $captures $id) -Force
        }
        Mock Read-CompanionStagedSource {@{previousNativeRequest=$script:obsPrior}}
        Mock Read-CompanionPublishedSource {@{staged=@{captureId=$Request}}}
        Mock Remove-CompanionOlderWorkingCopy {}
        Mock Read-CompanionWorkingRemoval {}
        Retire-CompanionPreHandoffCopies $owner $review $newer @{captures=$captures}
        Assert-MockCalled Remove-CompanionOlderWorkingCopy -Exactly 2 -Scope It -ParameterFilter {$Request -in @($older,$script:obsPrior) -and ($NewerRequests -join ',') -ceq ($newer -join ',')}
        Assert-MockCalled Read-CompanionWorkingRemoval -Exactly 2 -Scope It
    }
}

Describe 'Scheduled unchanged observations and source column continuity' {
    BeforeEach {
        $root=Join-Path $TestDrive ([guid]::NewGuid().ToString('N'))
        $owner=@{root=$root;ids=@{app=[guid]::NewGuid().ToString('D');source=[guid]::NewGuid().ToString('D')}}
        $request=[guid]::NewGuid().ToString('N');$capture=[guid]::NewGuid().ToString('N')
        $generation='a'*64;$hash='b'*64
        $priorId=[guid]::NewGuid().ToString('N')
        $before=@{sha256=$hash;state=@{cursor='14';lastRequest=$priorId}}
        $script:obsState=$before
        $cycle=Join-Path $root ('admin/source-cycles/'+$request)
        $acq=Join-Path $root ('admin/source-acquisitions/'+$request)
        $captures=Join-Path $root 'reader/captures';$working=Join-Path $captures $capture
        $oldFolder=Join-Path $root 'previous/source'
        $served=Join-Path $root ('generations/'+$priorId+'/source')
        foreach ($dir in @($cycle,$acq,$working,$oldFolder,$served)) {$null=New-Item -ItemType Directory -Path $dir -Force}
        $prior=@(foreach ($name in @('PARTMAST.DBF','BOM.DBF','BOM.FPT','SALES.DBF','INVOICE.DBF','PURCHASE.DBF','PARTMAST.FPT')) {
            $older=Join-Path $oldFolder $name;$newer=Join-Path $working $name
            if ($name.EndsWith('.DBF')) {Write-TestObservationTable $older @('PARTNO','MINQTY')} else {[IO.File]::WriteAllText($older,'synthetic memo')}
            [IO.File]::Copy($older,$newer)
            if ($name -in @('BOM.DBF','BOM.FPT')) { [IO.File]::Copy($older,(Join-Path $served $name)) }
            @{name=$name;bytes=(Get-Item $older).Length;sha256=(Get-FileHash $older).Hash;lastWriteUtcTicks=(Get-Item $older).LastWriteTimeUtc.Ticks}
        })
        $native=@{source=(Split-Path $oldFolder);prepared=@{generationId=$generation};sealed=@{metadata=@{
            partMasterProjection='partmast-native-revision-v3';receipt=@{files=$prior;storedByteIdentityVerified=$true;receiptSha256=('f'*64)}}}}
        $data=@{schema='pcmrp-source-capture-2';files=@($prior|ForEach-Object {$_.Clone()});capturedAtUtc='2026-11-18T18:00:00Z';
            sourceWriteAccessRequested=$false;twoReadPassesMatched=$true;captureId=$capture;instanceId=$owner.ids.source}
        $receipt=Join-Path $working 'complete.json'
        $intent=Join-Path $cycle 'intent.json'
        Write-PilotNewJson $intent @{requestId=$request;previousStateSha256=$hash}
        $claim=Join-Path $root 'admin/source-cycle.pending.json';[IO.File]::Copy($intent,$claim)
        foreach ($file in @('intent.json','reader-stopped.json','acquired.json')) {Write-PilotNewJson (Join-Path $acq $file) @{synthetic=$true}}
        $script:obsReader=@{captures=$captures;status=@{enabled=$false;running=0}}
        $script:obsCapture=$capture;$script:obsReceipt=$receipt
        Mock Read-CompanionSourceReader {$script:obsReader}
        Mock Open-CompanionReaderLock {[IO.MemoryStream]::new()}
        Mock Read-CompanionSourceCycleState {$script:obsState}
        Mock Read-CompanionSourceAcquisition {@{captureId=$script:obsCapture;receiptSha256=(Get-FileHash $script:obsReceipt).Hash.ToLowerInvariant()}}
    }
    It 'updates the check time without touching the published generation and reclaims only this identical copy' {
        Write-PilotNewJson $receipt $data
        (Compare-CompanionScheduledCapture $owner $request $native $generation $before).status | Should Be 'unchanged'
        foreach ($path in @($acq,$cycle,$claim,$working)) {Test-Path -LiteralPath $path | Should Be $false}
        Test-Path -LiteralPath (Join-Path $oldFolder 'PARTMAST.DBF') | Should Be $true
        $saved=Read-PilotRuntimeJson (Join-Path $root 'admin/source-last-checked.json')
        $saved.capturedAtUtc | Should Be $data.capturedAtUtc
        $saved.cursor | Should Be '14'
        $saved.outcome | Should Be 'unchanged'
        Write-CompanionSourceCheck $owner ([guid]::NewGuid().ToString('N')) 'published' ('c'*64) $data.capturedAtUtc '15'
        (Read-PilotRuntimeJson (Join-Path $root 'admin/source-last-checked.json')).cursor | Should Be '15'
    }
    It 'requires a complete current observation before proceeding: <case>' -TestCases @(
        @{case='reviewed-active'},@{case='older-projection'},@{case='revision-not-decoded'},@{case='old-serving-layout'},@{case='corrupt-served-memo'},@{case='changed-bytes'},@{case='additional-column'},@{case='missing-memo'},@{case='missing-minimum'},@{case='unverified'},@{case='extra-work'}
    ) {
        param($case)
        $active=$generation
        if ($case -eq 'reviewed-active') {$active='d'*64}
        if ($case -eq 'older-projection') {$native.sealed.metadata.Remove('partMasterProjection')}
        if ($case -eq 'revision-not-decoded') {$native.sealed.metadata.partMasterProjection='partmast-stock-targets-v2'}
        if ($case -eq 'missing-memo') {$data.files=@($data.files | Where-Object name -cne 'PARTMAST.FPT')}
        if ($case -eq 'unverified') {$data.twoReadPassesMatched=$false}
        if ($case -eq 'old-serving-layout') { [IO.Directory]::Move($served,($served+'-withdrawn')) }
        if ($case -eq 'corrupt-served-memo') { [IO.File]::AppendAllText((Join-Path $served 'BOM.FPT'),'changed') }
        if ($case -eq 'extra-work') {[IO.File]::WriteAllText((Join-Path $cycle 'unexpected'),'retain')}
        if ($case -in @('changed-bytes','additional-column','missing-minimum')) {
            $part=Join-Path $working 'PARTMAST.DBF'
            if ($case -eq 'missing-minimum') {Write-TestObservationTable $part @('PARTNO')}
            elseif ($case -eq 'additional-column') {Write-TestObservationTable $part @('PARTNO','MINQTY','ADDED')}
            else {[IO.File]::AppendAllText($part,'changed row')}
            $entry=@($data.files|Where-Object name -ceq 'PARTMAST.DBF')[0]
            $entry.bytes=(Get-Item $part).Length;$entry.sha256=(Get-FileHash $part).Hash
        }
        Write-PilotNewJson $receipt $data
        if ($case -in @('reviewed-active','older-projection','revision-not-decoded','old-serving-layout','changed-bytes','additional-column')) {
            (Compare-CompanionScheduledCapture $owner $request $native $active $before).status | Should Be 'changed'
        } else { {Compare-CompanionScheduledCapture $owner $request $native $active $before} | Should Throw }
        foreach ($path in @($acq,$cycle,$claim,$working)) {Test-Path -LiteralPath $path | Should Be $true}
    }
}
