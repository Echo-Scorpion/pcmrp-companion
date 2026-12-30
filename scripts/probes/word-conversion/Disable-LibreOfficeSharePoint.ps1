param(
    [Parameter(Mandatory=$true)][string]$EvidenceDirectory,
    [ValidateSet('Inspect','Disable','InspectRemainingClass','FinishRemainingClass')][string]$Mode = 'Inspect',
    [string]$ExpectedStateSha256
)

# Only the approved trial's vendor-owned COM registration. No MSI feature,
# Microsoft alias, file association, document, service or file is removed.
$ErrorActionPreference = 'Stop'
$program = Join-Path $env:ProgramFiles 'LibreOffice\program'
$classId = '{F1924D0C-9B35-4A46-BCDE-CFEF2CE67A17}'
$typeId = '{580411ED-80EC-4834-BA1F-2EB07A49C80B}'
$interfaces = @('{7B678CDE-D71C-4954-ACC7-A92A96BF70DB}', '{470D72F8-C6E2-40D1-B844-4FF73DB69EC5}', '{4D144CA3-2336-4E15-A7D1-A4B151D07CC7}')
$views = @([Microsoft.Win32.RegistryView]::Registry32, [Microsoft.Win32.RegistryView]::Registry64)
$owned = @(('CLSID\' + $classId), ('TypeLib\' + $typeId))
foreach ($suffix in @('', '.1', '.2', '.3', '.4', '.5')) { $owned += 'LOSPSupport.OpenDocuments' + $suffix }
foreach ($interface in $interfaces) { $owned += 'Interface\' + $interface }

function Read-Tree($root, [string]$path) {
    $key = $root.OpenSubKey($path)
    if ($null -eq $key) { return $null }
    try {
        $value = [ordered]@{values=[ordered]@{}; children=[ordered]@{}}
        foreach ($name in ($key.GetValueNames() | Sort-Object)) {
            $value.values[$name] = [ordered]@{kind=$key.GetValueKind($name).ToString(); value=$key.GetValue($name, $null, [Microsoft.Win32.RegistryValueOptions]::DoNotExpandEnvironmentNames)}
        }
        foreach ($name in ($key.GetSubKeyNames() | Sort-Object)) { $value.children[$name] = Read-Tree $root ($path + '\' + $name) }
        return $value
    } finally { $key.Dispose() }
}

function Read-State {
    $state = [ordered]@{inspectionSid=[Security.Principal.WindowsIdentity]::GetCurrent().User.Value}
    foreach ($view in $views) {
        $root = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, $view)
        try {
            $entry = [ordered]@{owned=[ordered]@{}; microsoft=[ordered]@{}; userOwned=[ordered]@{}; userMicrosoft=[ordered]@{}}
            foreach ($name in $owned) { $entry.owned[$name] = Read-Tree $root ('SOFTWARE\Classes\' + $name) }
            foreach ($suffix in @('', '.1', '.2', '.3', '.4', '.5')) {
                $name = 'SharePoint.OpenDocuments' + $suffix
                $entry.microsoft[$name] = Read-Tree $root ('SOFTWARE\Classes\' + $name)
            }
            $state[$view.ToString()] = $entry
        } finally { $root.Dispose() }
        $userRoot = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::CurrentUser, $view)
        try {
            foreach ($name in $owned) { $entry.userOwned[$name] = Read-Tree $userRoot ('SOFTWARE\Classes\' + $name) }
            foreach ($suffix in @('', '.1', '.2', '.3', '.4', '.5')) {
                $name = 'SharePoint.OpenDocuments' + $suffix
                $entry.userMicrosoft[$name] = Read-Tree $userRoot ('SOFTWARE\Classes\' + $name)
            }
        } finally { $userRoot.Dispose() }
    }
    return $state
}

function Save-Evidence([string]$name, $value) {
    $path = Join-Path $EvidenceDirectory $name
    $stream = [System.IO.File]::Open($path, [System.IO.FileMode]::CreateNew, [System.IO.FileAccess]::Write)
    $writer = [System.IO.StreamWriter]::new($stream, [System.Text.UTF8Encoding]::new($false))
    try { $writer.Write(($value | ConvertTo-Json -Depth 30)) } finally { $writer.Dispose() }
}

if (-not [System.IO.Path]::IsPathRooted($EvidenceDirectory) -or -not (Test-Path -LiteralPath $EvidenceDirectory -PathType Container)) {
    throw 'Use an existing absolute directory for create-only evidence.'
}
$before = Read-State
Save-Evidence ('sharepoint-' + $Mode.ToLowerInvariant() + '-before.json') $before
foreach ($view in $views) {
    foreach ($key in $owned) {
        if ($null -ne $before[$view.ToString()].userOwned[$key]) { throw 'Personal registry overlay found; no unregister is permitted.' }
    }
    $entry = $before[$view.ToString()].owned
    $expectedDll = Join-Path $program $(if ($view -eq [Microsoft.Win32.RegistryView]::Registry32) { 'spsupp_x86.dll' } else { 'spsupp_x64.dll' })
    $class = $entry['CLSID\' + $classId]
    if ($null -ne $class -and $class.children.InprocServer32.values[''].value -ne $expectedDll) { throw 'The target class no longer belongs to this trial installation.' }
    foreach ($suffix in @('', '.1', '.2', '.3', '.4', '.5')) {
        $progId = $entry['LOSPSupport.OpenDocuments' + $suffix]
        if ($null -eq $progId) { continue }
        if ($suffix -eq '') {
            if ($progId.children.CurVer.values[''].value -ne 'LOSPSupport.OpenDocuments.5') { throw 'Unexpected vendor CurVer mapping.' }
        } elseif ($progId.children.CLSID.values[''].value -ne $classId) { throw 'A target ProgID no longer belongs to this vendor class.' }
    }
    foreach ($interface in $interfaces) {
        $item = $entry['Interface\' + $interface]
        if ($null -ne $item -and $item.children.TypeLib.values[''].value -ne $typeId) { throw 'A target interface belongs to a different type library.' }
    }
    $library = $entry['TypeLib\' + $typeId]
    if ($null -ne $library) {
        if (@($library.children.Keys).Count -ne 1 -or -not $library.children.Contains('0.1')) { throw 'Unexpected vendor type-library versions; nothing changed.' }
        $locale = $library.children['0.1'].children['0']
        foreach ($platform in @('win32','win64')) {
            $leaf = $locale.children[$platform]
            $file = Join-Path $program $(if ($platform -eq 'win32') { 'spsupp_x86.dll' } else { 'spsupp_x64.dll' })
            if ($null -ne $leaf -and $leaf.values[''].value -ne $file) { throw 'Unexpected type-library owner; nothing changed.' }
        }
    }
}

$beforePath = Join-Path $EvidenceDirectory ('sharepoint-' + $Mode.ToLowerInvariant() + '-before.json')
$beforeDigest = (Get-FileHash -LiteralPath $beforePath -Algorithm SHA256).Hash
if ($Mode -in @('InspectRemainingClass','FinishRemainingClass')) {
    # This is exactly the one residue observed after vendor unregistration.
    # Refuse any other key, value, child, registry view or personal overlay.
    $expectedClass = [ordered]@{
        values=[ordered]@{''=[ordered]@{kind='String';value='LOSPSupport OpenDocuments Class'}}
        children=[ordered]@{
            InprocServer32=[ordered]@{values=[ordered]@{''=[ordered]@{kind='String';value=(Join-Path $program 'spsupp_x64.dll')};ThreadingModel=[ordered]@{kind='String';value='Apartment'}};children=[ordered]@{}}
            ProgID=[ordered]@{values=[ordered]@{''=[ordered]@{kind='String';value='LOSPSupport.OpenDocuments'}};children=[ordered]@{}}
            Programmable=[ordered]@{values=[ordered]@{};children=[ordered]@{}}
            TypeLib=[ordered]@{values=[ordered]@{''=[ordered]@{kind='String';value=$typeId}};children=[ordered]@{}}
        }
    }
    foreach ($view in $views) {
        foreach ($key in $owned) {
            $actual = $before[$view.ToString()].owned[$key]
            if ($view -eq [Microsoft.Win32.RegistryView]::Registry64 -and $key -eq ('CLSID\' + $classId)) {
                if (($actual | ConvertTo-Json -Depth 30 -Compress) -cne ($expectedClass | ConvertTo-Json -Depth 30 -Compress)) { throw 'The remaining class does not match its exact reviewed leaves.' }
            } elseif ($null -ne $actual) { throw 'More than the one reviewed class remains; nothing changed.' }
        }
    }
}
if ($Mode -in @('Inspect','InspectRemainingClass')) { [pscustomobject]@{readOnly=$true; ownershipChecksPassed=$true; stateSha256=$beforeDigest} | ConvertTo-Json; return }
if ($ExpectedStateSha256 -notmatch '^[0-9A-Fa-f]{64}$' -or $beforeDigest -ne $ExpectedStateSha256) { throw 'Registration inventory changed since its review; nothing changed.' }
$identity = [Security.Principal.WindowsIdentity]::GetCurrent()
$principal = [Security.Principal.WindowsPrincipal]::new($identity)
if (-not $principal.IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)) { throw 'The approved machine registration correction requires Windows administrator approval.' }
if (-not [Environment]::Is64BitProcess) { throw 'Use the reviewed 64-bit PowerShell process.' }

$outcomes = @()
if ($Mode -eq 'Disable') { foreach ($architecture in @('x86','x64')) {
    $dll = Join-Path $program ('spsupp_' + $architecture + '.dll')
    $expectedHash = if ($architecture -eq 'x86') { '97AE3C32B33134B9436DB23D9524DB61442019ADF3C27750AA82FA42A62A3F1D' } else { 'EA25926285A2CC65982452846D6BDF60BE69562DAF16C3FCCA0825C2343C613A' }
    if ((Get-FileHash -LiteralPath $dll -Algorithm SHA256).Hash -ne $expectedHash) { throw 'Vendor DLL bytes changed.' }
    $signature = Get-AuthenticodeSignature -LiteralPath $dll
    if ($signature.Status.ToString() -ne 'Valid' -or $signature.SignerCertificate.Thumbprint -ne '6480532A562B36D1BFFFC5B5EACF7C31E74E9B28') { throw 'Vendor DLL signature does not match the reviewed installer.' }
}
foreach ($architecture in @('x86','x64')) {
    $dll = Join-Path $program ('spsupp_' + $architecture + '.dll')
    $systemDirectory = if ($architecture -eq 'x86') { 'SysWOW64' } else { 'System32' }
    $unregister = Join-Path $env:windir ($systemDirectory + '\regsvr32.exe')
    # Deliberately no /i:Substitute_OWSSUPP: Microsoft aliases are out of scope.
    $process = Start-Process -FilePath $unregister -ArgumentList @('/s','/u',('"' + $dll + '"')) -PassThru -WindowStyle Hidden
    if (-not $process.WaitForExit(30000)) { throw 'Vendor unregister did not finish within 30 seconds; inspect before retry.' }
    $outcomes += [ordered]@{architecture=$architecture; exitCode=$process.ExitCode}
    Save-Evidence ('sharepoint-after-' + $architecture + '.json') (Read-State)
} } else {
    # Do not recursively delete a registry tree. Recheck every exact leaf,
    # remove it using DeleteSubKey (which refuses child keys), then the empty
    # parent. No type library, interface or Microsoft alias is touched here.
    $machine = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, [Microsoft.Win32.RegistryView]::Registry64)
    $classPath = 'SOFTWARE\Classes\CLSID\' + $classId
    try {
        $current = Read-Tree $machine $classPath
        if (($current | ConvertTo-Json -Depth 30 -Compress) -cne ($expectedClass | ConvertTo-Json -Depth 30 -Compress)) { throw 'Class changed before cleanup.' }
        foreach ($child in $expectedClass.children.Keys) {
            $currentLeaf = Read-Tree $machine ($classPath + '\' + $child)
            if (($currentLeaf | ConvertTo-Json -Depth 30 -Compress) -cne ($expectedClass.children[$child] | ConvertTo-Json -Depth 30 -Compress)) { throw 'Class leaf changed before cleanup.' }
            $machine.DeleteSubKey(($classPath + '\' + $child), $true)
        }
        $current = Read-Tree $machine $classPath
        if ($current.children.Count -ne 0 -or ($current.values | ConvertTo-Json -Depth 8 -Compress) -cne ($expectedClass.values | ConvertTo-Json -Depth 8 -Compress)) { throw 'Class parent changed before cleanup.' }
        $machine.DeleteSubKey($classPath, $true)
    } finally { $machine.Dispose() }
    Save-Evidence 'sharepoint-after-remaining-class.json' (Read-State)
}
$after = Read-State
$microsoftUnchanged = $true
$registrationsAbsent = $true
foreach ($view in $views) {
    $name = $view.ToString()
    foreach ($scope in @('microsoft','userMicrosoft')) {
        if (($before[$name][$scope] | ConvertTo-Json -Depth 30 -Compress) -ne ($after[$name][$scope] | ConvertTo-Json -Depth 30 -Compress)) { $microsoftUnchanged = $false }
    }
    foreach ($key in $owned) {
        if ($null -ne $after[$name].owned[$key] -or $null -ne $after[$name].userOwned[$key]) { $registrationsAbsent = $false }
    }
}
$result = [ordered]@{observedAtUtc=[DateTime]::UtcNow.ToString('o'); vendorResults=$outcomes; microsoftAliasesUnchanged=$microsoftUnchanged; ownedRegistrationsAbsent=$registrationsAbsent; filesAndMsiFeatureRetained=$true}
Save-Evidence ('sharepoint-' + $Mode.ToLowerInvariant() + '-result.json') $result
$result | ConvertTo-Json -Depth 5
if (-not $microsoftUnchanged -or -not $registrationsAbsent) { throw 'Correction is incomplete; retained evidence requires inspection. Do not repeat blindly.' }
