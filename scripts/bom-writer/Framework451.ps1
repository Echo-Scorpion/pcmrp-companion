# The production pc/MRP data host runs .NET Framework 4.5.1. Never compile
# against the release laptop's newer framework implementation assemblies.
function Get-BomFramework451Arguments([string[]]$Assemblies) {
    if (-not $Assemblies -or @($Assemblies | Where-Object { $_ -notmatch '^[A-Za-z0-9.]+$' }).Count) {
        throw 'Expected named .NET Framework reference assemblies.'
    }
    $relative = 'Reference Assemblies\Microsoft\Framework\.NETFramework\v4.5.1'
    $refs = Join-Path ${env:ProgramFiles(x86)} $relative
    if (-not (Test-Path -LiteralPath (Join-Path $refs 'mscorlib.dll') -PathType Leaf)) {
        $cache = if ($env:NUGET_PACKAGES) { $env:NUGET_PACKAGES } else { Join-Path $env:USERPROFILE '.nuget\packages' }
        $package = Join-Path $cache 'microsoft.netframework.referenceassemblies.net451\1.0.3'
        $archive = Join-Path $package 'microsoft.netframework.referenceassemblies.net451.1.0.3.nupkg'
        if (-not (Test-Path -LiteralPath $archive -PathType Leaf)) {
            $workspace = Join-Path $env:LOCALAPPDATA 'PCMRPCompanion\BuildCache\Framework451'
            [IO.Directory]::CreateDirectory($workspace) | Out-Null
            $project = Join-Path $workspace 'References.csproj'
            $xml = '<Project Sdk="Microsoft.NET.Sdk"><PropertyGroup><TargetFramework>net451</TargetFramework></PropertyGroup><ItemGroup><PackageReference Include="Microsoft.NETFramework.ReferenceAssemblies.net451" Version="1.0.3" PrivateAssets="all"/></ItemGroup></Project>'
            [IO.File]::WriteAllText($project, $xml)
            $output = & dotnet restore $project --source 'https://api.nuget.org/v3/index.json' --packages $cache --verbosity quiet 2>&1
            if ($LASTEXITCODE -ne 0) { throw "Could not restore the 4.5.1 reference assemblies. $output" }
        }
        if ((Get-FileHash -LiteralPath $archive -Algorithm SHA256).Hash -cne '770B33DFA64DC430C9D9BA4E1438B920DEE905F7EA60791147D70689F68692D3') {
            throw 'Unexpected .NET Framework 4.5.1 reference package.'
        }
        $refs = Join-Path $package 'build\.NETFramework\v4.5.1'
    }
    '/noconfig'
    '/nostdlib+'
    foreach ($name in $Assemblies) {
        $assembly = Join-Path $refs ($name+'.dll')
        if (-not (Test-Path -LiteralPath $assembly -PathType Leaf)) { throw "Missing .NET Framework 4.5.1 reference $name." }
        '/r:'+$assembly
    }
}
