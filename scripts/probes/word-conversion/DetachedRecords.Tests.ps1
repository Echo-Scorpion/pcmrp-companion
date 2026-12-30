#requires -Version 5.1
# Read just the diagnostic formatter and the read-only comparison. Do not dot
# source either tool or open any registry, desktop, Office or service object.
$ErrorActionPreference='Stop'

function Get-ProofRecordTree([string]$Name) {
    $tokens=$null
    $errors=$null
    $node=[Management.Automation.Language.Parser]::ParseFile((Join-Path $PSScriptRoot $Name), [ref]$tokens, [ref]$errors)
    if ($errors) { throw $errors[0] }
    return $node.EndBlock.Statements
}

Describe 'Word proof diagnostic records' {
    It 'keeps the nested native error and bounds the number and length of diagnostic messages' {
        $formatter=@(Get-ProofRecordTree 'Start-WordProofIsolation.ps1' | Where-Object {
            $_ -is [Management.Automation.Language.FunctionDefinitionAst] -and $_.Name -ceq 'Write-WordProofFailure'
        })
        $formatter.Count | Should Be 1
        $commands=@($formatter[0].FindAll({param($n) $n -is [Management.Automation.Language.CommandAst]},$true))
        foreach ($call in $commands) {
            @('ConvertTo-Json','Set-Content','Write-Warning') -ccontains $call.GetCommandName() | Should Be $true
        }
        $write=$formatter[0].Body.GetScriptBlock()
        $path=Join-Path (Get-Item TestDrive:\).FullName 'diagnosis.json'
        $inner=[ComponentModel.Win32Exception]::new(2,'Fixture launch')
        $outer=[Exception]::new(('x'*550),$inner)
        & $write -Exception $outer -Nonce 'trial' -FailureFile $path 3>$null
        $record=Get-Content -Raw -LiteralPath $path | ConvertFrom-Json
        $record.nonce | Should BeExactly 'trial'
        $record.status | Should BeExactly 'setup-failed'
        $record.errors.Count | Should Be 2
        $record.errors[0].message.Length | Should Be 512
        $record.errors[1].message | Should BeExactly 'Fixture launch'
        $record.errors[1].nativeErrorCode | Should Be 2
        foreach ($n in 1,30,31,32,40) {
            $errors=[Exception[]](1..$n | ForEach-Object { [Exception]::new("Step $_") })
            $aggregate=[AggregateException]::new('Group',$errors)
            & $write -Exception $aggregate -Nonce 'size' -FailureFile $path
            $record=Get-Content -Raw -LiteralPath $path | ConvertFrom-Json
            $record.errors.Count | Should Be ([Math]::Min(32,($n+1)))
            $record.errors[-1].message | Should BeExactly ('Step '+[Math]::Min(31,$n))
        }
    }
}

Describe 'Comparison of a reviewed residual Office class' {
    It 'accepts only the precise in-memory class and rejects changed leaves and other registry views' {
        $blocks=@(Get-ProofRecordTree 'Disable-LibreOfficeSharePoint.ps1' | Where-Object {
            $_ -is [Management.Automation.Language.IfStatementAst] -and
              $_.Clauses[0].Item1.Extent.Text -ceq ('$Mode -in @(''InspectRemainingClass'',''FinishRemainingClass'')')
        })
        $blocks.Count | Should Be 1
        $body=$blocks[0].Clauses[0].Item2
        $body.Statements.Count | Should Be 2
        $body.Statements[0].Left.Extent.Text | Should BeExactly '$expectedClass'
        $body.Statements[1].Variable.VariablePath.UserPath | Should BeExactly 'view'
        foreach ($call in @($body.FindAll({param($n) $n -is [Management.Automation.Language.CommandAst]},$true))) {
            @('ConvertTo-Json','Join-Path') -ccontains $call.GetCommandName() | Should Be $true
        }
        $body.FindAll({param($n) $n -is [Management.Automation.Language.InvokeMemberExpressionAst] -and $n.Member.Value -ne 'ToString'}, $true).Count | Should Be 0
        $inspect=[scriptblock]::Create(($body.Statements.Extent.Text -join [Environment]::NewLine))
        $program=(Get-Item TestDrive:\).FullName
        $classId='local-class'
        $typeId='local-type'
        $key='CLSID\'+$classId
        $views=@([Microsoft.Win32.RegistryView]::Registry32,[Microsoft.Win32.RegistryView]::Registry64)
        $owned=@($key,('TypeLib\'+$typeId))
        $before=@{Registry32=@{owned=@{}};Registry64=@{owned=@{}}}
        function New-SyntheticRecordValue([string]$s) { [ordered]@{kind='String';value=$s} }
        function New-SyntheticRecordLeaf([string]$s) { [ordered]@{values=[ordered]@{''=(New-SyntheticRecordValue $s)};children=[ordered]@{}} }
        $sample=New-SyntheticRecordLeaf 'LOSPSupport OpenDocuments Class'
        $binary=New-SyntheticRecordLeaf (Join-Path $program 'spsupp_x64.dll')
        $binary.values.ThreadingModel=New-SyntheticRecordValue 'Apartment'
        $sample.children.InprocServer32=$binary
        $sample.children.ProgID=New-SyntheticRecordLeaf 'LOSPSupport.OpenDocuments'
        $sample.children.Programmable=[ordered]@{values=[ordered]@{};children=[ordered]@{}}
        $sample.children.TypeLib=New-SyntheticRecordLeaf $typeId
        $before.Registry64.owned[$key]=$sample
        & $inspect
        $sample.children.ProgID.values[''].value='Changed'
        { & $inspect } | Should Throw
        $sample.children.ProgID.values[''].value='LOSPSupport.OpenDocuments'
        $before.Registry32.owned[$key]=$sample
        { & $inspect } | Should Throw
        $before.Registry32.owned[$key]=$null
        $before.Registry64.owned[$owned[1]]=$sample
        { & $inspect } | Should Throw
        $before.Registry64.owned[$owned[1]]=$null
        & $inspect
    }
}
