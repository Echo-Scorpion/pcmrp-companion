param(
    [Parameter(Mandatory=$true)][string]$Library,
    [Parameter(Mandatory=$true)][ValidatePattern('^[A-F0-9]{64}$')][string]$Sha256
)
# Offline verification of a reviewed candidate DLL, in a fresh Framework process.
# Constructs route envelopes only; no signing key, HTTP, installation or service.
$ErrorActionPreference='Stop'
if($PSVersionTable.PSVersion.Major -ne 5 -or $PSVersionTable.PSVersion.Minor -lt 1 -or -not [Environment]::Is64BitProcess){
    throw 'Use fresh 64-bit Windows PowerShell 5.1 for the installed Framework contract.'
}
. (Join-Path $PSScriptRoot '../probes/policy-service/HostPackage.ps1')
Assert-PilotPath $Library
if((Get-Item -LiteralPath $Library).PSIsContainer){throw 'Expected one reviewed gateway DLL'}
$contractPath=Join-Path $PSScriptRoot '../../contracts/service/openapi.json'
Assert-PilotPath ([IO.Path]::GetFullPath($contractPath))
# The offline API description now includes the complete Engineering and Documents
# surfaces. Bound the file before reading it and keep the per-request limits intact.
if((Get-Item -LiteralPath $contractPath).Length -gt 4MB){throw 'Service contract exceeds its verification bound'}
$contractBytes=[IO.File]::ReadAllBytes($contractPath)
if($contractBytes.Length -gt 4MB){throw 'Service contract exceeds its verification bound'}
$contract=([Text.UTF8Encoding]::new($false,$true).GetString($contractBytes)) | ConvertFrom-Json
if($contract.info.version -cne 'companion-v1'){throw 'Unexpected service contract version'}
$digest=[Security.Cryptography.SHA256]::Create()
try{$contractSha256=[BitConverter]::ToString($digest.ComputeHash($contractBytes)).Replace('-','')}finally{$digest.Dispose()}
if(@([AppDomain]::CurrentDomain.GetAssemblies() | Where-Object {$_.GetName().Name -ceq 'Pcmrp.BridgeProof'}).Count){
    throw 'Gateway verification requires a fresh process without a prior loaded version.'
}
$inputStream=[IO.FileStream]::new($Library,[IO.FileMode]::Open,[IO.FileAccess]::Read,[IO.FileShare]::Read)
try{
    $digest=[Security.Cryptography.SHA256]::Create()
    try{$actual=[BitConverter]::ToString($digest.ComputeHash($inputStream)).Replace('-','')}finally{$digest.Dispose()}
    if($actual -cne $Sha256){throw 'Reviewed candidate gateway bytes differ'}
    $assembly=[Reflection.Assembly]::LoadFrom($Library)
    if($assembly.GetName().Name -cne 'Pcmrp.BridgeProof'){throw 'Unexpected gateway assembly identity'}
    $type=$assembly.GetType('Pcmrp.CompanionBridge.ServiceRequest',$true)
    $constructors=@($type.GetConstructors([Reflection.BindingFlags]'Instance,NonPublic,Public') | Where-Object {$_.GetParameters().Count -eq 7})
    if($constructors.Count -ne 1){throw 'Unexpected gateway request constructor'}
    $command='f0000000-0000-0000-0000-000000000001'
    $cases=@(foreach($path in $contract.paths.PSObject.Properties){
        foreach($operation in $path.Value.PSObject.Properties){
            if($operation.Name -cnotin @('get','post')){throw 'Unsupported operation in service contract'}
            $headers=@($operation.Value.parameters | Where-Object in -CEQ 'header')
            $version=@($headers | Where-Object name -CEQ 'X-PCMRP-Contract')
            if($version.Count -ne 1 -or $version[0].required -ne $true -or $version[0].schema.const -cne $contract.info.version){
                throw 'Service contract header differs'
            }
            $commands=@($headers | Where-Object name -CEQ 'X-PCMRP-Command-Id')
            if($commands.Count -gt 1 -or ($commands.Count -eq 1 -and
                ($commands[0].required -ne $true -or $commands[0].schema.format -cne 'uuid' -or $operation.Name -cne 'post'))){
                throw 'Service command header differs'
            }
            $post=$operation.Name -ceq 'post'
            @{method=$operation.Name.ToUpperInvariant();path=$path.Name;body=$(if($post){'{}'}else{''});
                contentType=$(if($post){'application/json'}else{''});command=$(if($commands.Count){$command}else{''});accept=$true}
        }
    })
    if($cases.Count -lt 1 -or $cases.Count -gt 512){throw 'Service route inventory exceeds its verification bound'}
    $cases+=@(
        @{method='POST';path='/unreviewed';body='{}';contentType='application/json';command='';accept=$false},
        @{method='GET';path='/inventory/assemblies';body='';contentType='';command='';accept=$false},
        @{method='POST';path='/events';body='{}';contentType='application/json';command='';accept=$false},
        @{method='POST';path='/work-orders/bom';body='{}';contentType='application/json';command='';accept=$false},
        @{method='POST';path='/inventory/assemblies';body='{}';contentType='application/json';command=$command;accept=$false},
        @{method='POST';path='/Inventory/assemblies';body='{}';contentType='application/json';command='';accept=$false},
        @{method='POST';path='/inventory/assemblies?query=*';body='{}';contentType='application/json';command='';accept=$false},
        @{method='POST';path='/work-orders/bom';body='{}';contentType='application/json';command=$command.ToUpperInvariant();accept=$false}
    )
    $results=@(foreach($case in $cases){
        $arguments=@($case.method,$case.path,[Text.Encoding]::UTF8.GetBytes($case.body),$case.contentType,'companion-v1','',$case.command)
        $accepted=$false;$failure=$null
        try{$null=$constructors[0].Invoke($arguments);$accepted=$true}
        catch{$cause=$_.Exception;while($cause.InnerException){$cause=$cause.InnerException};$failure=$cause.GetType().FullName}
        $matched=($accepted -eq $case.accept) -and ($case.accept -or $failure -ceq 'System.ArgumentException')
        @{method=$case.method;path=$case.path;expectedAccepted=$case.accept;accepted=$accepted;passed=$matched;errorType=$failure}
    })
    $passed=@($results | Where-Object passed -EQ $false).Count -eq 0
    @{schema='companion-gateway-contract-1';gatewaySha256=$actual;contractSha256=$contractSha256;framework=$PSVersionTable.CLRVersion.ToString();
        routes=$results;passed=$passed;networkOrInstalledOperations=$false} | ConvertTo-Json -Depth 5
    if(-not $passed){exit 1}
}finally{$inputStream.Dispose()}
