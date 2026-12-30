# Caller holds the gateway administrative lock and has stopped both services.
# This installs only the protected checklist inputs and activates their read binding.
function Install-CompanionBookChecklists($Owner, [string]$Source, [string]$RendererSha256) {
    $ErrorActionPreference='Stop'
    $root=$Owner.root
    $app=$Owner.state.identities.app
    if($RendererSha256 -cnotmatch '\A[A-F0-9]{64}\z'){throw 'Invalid reviewed renderer identity.'}
    Assert-PilotPath $Source
    Assert-PilotStagePermissions $Source
    $manifestPath=Join-Path $Source 'manifest.json'
    $approved='E7194615169CB2CC5666E5F692151D9F7542267E511AE1453AF6DC0824ED4E8C'
    Assert-PilotUpdateFile $manifestPath $approved
    $manifest=Read-PilotJson $manifestPath
    if($manifest.schema -cne 'pcmrp-approved-book-checklist-source-1' -or $manifest.files.Count -ne 8){
        throw 'Approved Book template inventory differs.'
    }
    $renderer=Join-Path $Source 'renderer-admission.json'
    Assert-PilotUpdateFile $renderer $RendererSha256
    if((Get-Item -LiteralPath $renderer).Length -gt 2097152){throw 'Renderer admission exceeds its size bound.'}
    $folder=Join-Path $root 'book-checklists'
    $workspace=Join-Path $root 'runtime/book-render'
    if((Join-Path $workspace (('x'*32)+'/profile')).Length -gt 120){throw 'Renderer profile path is too long.'}
    $files=@(@{path='manifest.json';sha256=$approved},@{path='renderer-admission.json';sha256=$RendererSha256})
    foreach($row in $manifest.files){
        $parts=$row.relativePath.Split('/')
        if($parts.Count -ne 2 -or $parts[0] -cne 'Production Checklists' -or $row.sha256 -cnotmatch '\A[a-f0-9]{64}\z'){
            throw 'Book template identity differs.'
        }
        Assert-PilotPathPart $parts[1]
        $relative='templates/'+$row.relativePath
        $hash=$row.sha256.ToUpperInvariant()
        Assert-PilotUpdateFile (Join-Path $Source $relative) $hash
        $files+=@{path=$relative;sha256=$hash}
    }
    $binding=Join-Path $root 'backend/book-checklist.json'
    $admin=Join-Path $root 'admin'
    $stage=$null
    if(Test-Path -LiteralPath $binding){
        Assert-PilotSingleFile $binding
        $prior=Read-PilotJson $binding
        Assert-CompanionFields $prior @('schema','instance_id','renderer_sha256')
        if($prior.schema -cne 'companion-book-checklist-1' -or $prior.instance_id -cne $Owner.ids.app -or
            $prior.renderer_sha256 -cne $RendererSha256.ToLowerInvariant() -or
            -not(Test-Path -LiteralPath $folder) -or -not(Test-Path -LiteralPath $workspace)){
            throw 'Existing Book binding differs or is incomplete.'
        }
        Assert-PilotTreeAccess $root 'backend/book-checklist.json' $Owner.plan
    }
    if(-not(Test-Path -LiteralPath $folder)){
        $stage=Join-Path $admin ('book-stage-'+[guid]::NewGuid().ToString('N'))
        New-PilotDirectory $stage (New-PilotDescriptor $true)
        $candidate=Join-Path $stage 'book-checklists'
        foreach($item in $files){
            Copy-CompanionReportReleaseMember (Join-Path $Source $item.path) (Join-Path $candidate $item.path) $item.sha256
        }
        Assert-PilotStagePermissions $stage
        Assert-CompanionBookChecklistTree $candidate $files
        if([IO.Path]::GetFullPath($folder) -cne $folder -or [IO.Path]::GetDirectoryName($folder) -cne $root -or
            [IO.Path]::GetFullPath($candidate) -cne $candidate -or [IO.Path]::GetDirectoryName($candidate) -cne $stage){
            throw 'Book checklist placement escaped its protected paths.'
        }
        [IO.Directory]::Move($candidate,$folder)
    }
    Assert-CompanionBookChecklistTree $folder $files
    if(-not(Test-Path -LiteralPath $binding)){
        Set-PilotTreeAccess $root 'book-checklists' $Owner.plan
    }
    Assert-PilotTreeAccess $root 'book-checklists' $Owner.plan
    if(-not(Test-Path -LiteralPath $workspace)){
        New-PilotDirectory $workspace (New-PilotDescriptor $true @{$app='Modify'} $true)
    }
    Assert-PilotTreeAccess $root 'runtime/book-render' $Owner.plan
    if(-not(Test-Path -LiteralPath $binding)){
        if(-not $stage){
            $stage=Join-Path $admin ('book-stage-'+[guid]::NewGuid().ToString('N'))
            New-PilotDirectory $stage (New-PilotDescriptor $true)
        }
        $input=Join-Path $stage 'binding.json'
        Write-PilotNewJson $input @{
            schema='companion-book-checklist-1';instance_id=$Owner.ids.app;renderer_sha256=$RendererSha256.ToLowerInvariant()
        }
        # Set the final reader ACL before publishing the binding. The protected
        # staging directory prevents access to the candidate until placement.
        $access=Get-PilotPathAccess 'backend/book-checklist.json' $Owner.plan
        Set-Acl -LiteralPath $input -AclObject (New-PilotDescriptor $false $access.grants $access.inherit)
        Assert-PilotDescriptor (Get-Acl -LiteralPath $input) $false $access.grants $access.inherit
        [IO.File]::Move($input,$binding)
    }
    Assert-PilotTreeAccess $root 'backend/book-checklist.json' $Owner.plan
    Assert-CompanionBookChecklistTree $folder $files
    return @{operationSucceeded=$true;templates=8;manifestSha256=$approved;rendererSha256=$RendererSha256;
        bindingSha256=(Get-FileHash -LiteralPath $binding).Hash;instanceId=$Owner.ids.app}
}

function Assert-CompanionBookChecklistTree([string]$Path,$Files) {
    Assert-PilotPath $Path
    $remaining=[Collections.Generic.Dictionary[string,string]]::new([StringComparer]::Ordinal)
    foreach($row in $Files){$remaining.Add($row.path,$row.sha256)}
    $directories=[Collections.Generic.HashSet[string]]::new([StringComparer]::Ordinal)
    foreach($name in @('templates','templates/Production Checklists')){$null=$directories.Add($name)}
    $pending=[Collections.Generic.Stack[string]]::new();$pending.Push($Path)
    while($pending.Count){
        foreach($child in @(Get-ChildItem -LiteralPath $pending.Pop() -Force)){
            Assert-PilotPath $child.FullName
            $name=$child.FullName.Substring($Path.Length+1).Replace('\','/')
            if($child.PSIsContainer){
                if(-not $directories.Remove($name)){throw 'Unexpected Book template directory.'}
                $pending.Push($child.FullName)
            }else{
                if(-not $remaining.ContainsKey($name)){throw 'Unexpected Book template file.'}
                Assert-PilotUpdateFile $child.FullName $remaining[$name]
                $null=$remaining.Remove($name)
            }
        }
    }
    if($remaining.Count -or $directories.Count){throw 'Incomplete Book template tree.'}
}
