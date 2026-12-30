# Read the deployed Book renderer through the bounded remote inspection transport.
# The approved host baseline is supplied in memory by check_installed_book_renderer.py.
function Test-InstalledBookRenderer($Expected) {
    $ErrorActionPreference = 'Stop'
    if ([Environment]::MachineName -ine $Expected.host -or -not [Environment]::Is64BitProcess) {
        throw 'The host or registry view differs from the approved installation.'
    }
    function Get-OrdinaryFile([string]$Path, [long]$Maximum) {
        $file = Get-Item -LiteralPath $Path -Force -ErrorAction Stop
        if ($file -isnot [IO.FileInfo] -or $file.Length -lt 1 -or $file.Length -gt $Maximum) {
            throw 'An expected regular file is missing or exceeds its read limit.'
        }
        for ($item = $file; $null -ne $item; $item = $(if ($item -is [IO.FileInfo]) { $item.Directory } else { $item.Parent })) {
            if ($item.Attributes -band [IO.FileAttributes]::ReparsePoint) { throw 'Unexpected linked file or directory.' }
        }
        return $file
    }
    function Get-VerifiedFile([string]$Path, [string]$Hash, [long]$Maximum) {
        $file = Get-OrdinaryFile $Path $Maximum
        if ($Hash -cnotmatch '^[a-fA-F0-9]{64}$' -or (Get-FileHash -LiteralPath $file.FullName -Algorithm SHA256).Hash -ine $Hash) {
            throw ('Reviewed file changed: ' + $file.Name)
        }
        return $file
    }
    $root = Join-Path $env:ProgramData 'PCMRPCompanionService'
    $binding = Get-OrdinaryFile (Join-Path $root 'backend/book-checklist.json') 4096
    $boot = [IO.File]::ReadAllText($binding.FullName) | ConvertFrom-Json
    if ($boot.schema -cne 'companion-book-checklist-1' -or $boot.instance_id -cne $Expected.instance -or
        $boot.renderer_sha256 -cne $Expected.rendererSha256) { throw 'Book boot binding differs.' }
    $resources = Join-Path $root 'book-checklists'
    $admission = Get-VerifiedFile (Join-Path $resources 'renderer-admission.json') $Expected.rendererSha256 2MB
    $config = [IO.File]::ReadAllText($admission.FullName) | ConvertFrom-Json
    if ($config.build -cne $Expected.build -or $config.installationOptionsVerified -ne $true -or
        $config.root -ine (Join-Path $env:ProgramFiles 'LibreOffice')) { throw 'Renderer vendor identity differs.' }
    $required = @('program/soffice.com','program/soffice.exe','program/soffice.bin',
                  'program/version.ini','program/bootstrap.ini','program/fundamental.ini','share/registry/main.xcd')
    foreach ($name in $required) {
        $null = Get-VerifiedFile (Join-Path $config.root $name) $config.files.$name 32MB
    }
    if ([IO.File]::Exists((Join-Path $config.root 'program/fundamental.override.ini'))) { throw 'Unexpected renderer override.' }
    $manifest = Get-VerifiedFile (Join-Path $resources 'manifest.json') $Expected.templateSha256 1MB
    $templates = [IO.File]::ReadAllText($manifest.FullName) | ConvertFrom-Json
    if ($templates.schema -cne 'pcmrp-approved-book-checklist-source-1' -or @($templates.files).Count -ne 8) {
        throw 'Approved checklist inventory differs.'
    }
    foreach ($row in $templates.files) {
        if ($row.relativePath -cnotmatch '^Production Checklists/[^/:\\]+$' -or $row.relativePath -match '\.\.') {
            throw 'Unexpected checklist path.'
        }
        $template = Get-VerifiedFile (Join-Path (Join-Path $resources 'templates') $row.relativePath) $row.sha256 16MB
        if ($template.Length -ne $row.bytes) { throw 'Checklist length differs.' }
    }
    $msi = New-Object -ComObject WindowsInstaller.Installer
    try {
        if ($msi.ProductState($Expected.productCode) -ne 5) { throw 'The reviewed Windows Installer product is absent.' }
        foreach ($feature in $Expected.featureStates.PSObject.Properties) {
            if ($msi.FeatureState($Expected.productCode, $feature.Name) -ne $feature.Value) {
                throw ('Windows Installer feature state differs: ' + $feature.Name)
            }
        }
    } finally { $null = [Runtime.InteropServices.Marshal]::FinalReleaseComObject($msi) }

    foreach ($view in @('Registry32','Registry64')) {
        $hive = [Microsoft.Win32.RegistryKey]::OpenBaseKey([Microsoft.Win32.RegistryHive]::LocalMachine, $view)
        try {
            foreach ($entry in $Expected.officeDefaults.PSObject.Properties) {
                $key = $hive.OpenSubKey(('SOFTWARE\Classes\' + $entry.Name), $false)
                try {
                    if (-not $key -or $key.GetValue('') -cne $entry.Value) { throw ('Office association differs: ' + $entry.Name) }
                } finally { if ($key) { $key.Dispose() } }
            }
            foreach ($name in @('LOSPSupport.OpenDocuments','CLSID\{F1924D0C-9B35-4A46-BCDE-CFEF2CE67A17}',
                'TypeLib\{580411ED-80EC-4834-BA1F-2EB07A49C80B}',
                'Interface\{7B678CDE-D71C-4954-ACC7-A92A96BF70DB}','Interface\{470D72F8-C6E2-40D1-B844-4FF73DB69EC5}',
                'Interface\{4D144CA3-2336-4E15-A7D1-A4B151D07CC7}')) {
                $key = $hive.OpenSubKey(('SOFTWARE\Classes\' + $name), $false)
                if ($key) { $key.Dispose(); throw 'A removed vendor SharePoint registration is present.' }
            }
        } finally { $hive.Dispose() }
    }
    $service = Get-CimInstance Win32_Service -Filter "Name='PCMRPCompanion'" -OperationTimeoutSec 5
    if ($service.State -cne 'Running' -or $service.StartName -ine 'NT SERVICE\PCMRPCompanion' -or $service.ProcessId -lt 1) {
        throw 'Existing Companion service state differs.'
    }
    $process = Get-CimInstance Win32_Process -Filter ('ProcessId=' + [int]$service.ProcessId) -OperationTimeoutSec 5
    $owner = Invoke-CimMethod -InputObject $process -MethodName GetOwnerSid -OperationTimeoutSec 5
    if ($owner.ReturnValue -ne 0 -or $owner.Sid -cne $Expected.serviceSid -or $process.SessionId -ne 0) {
        throw 'Running Companion service identity or session differs.'
    }
    [ordered]@{
        schema='existing-book-renderer-1'; verified=$true; checkedUtc=[datetime]::UtcNow.ToString('o')
        rendererSha256=$Expected.rendererSha256; vendorFiles=$required.Count; templates=@($templates.files).Count
        featureStates=@($Expected.featureStates.PSObject.Properties).Count
        officeDefaults=2 * @($Expected.officeDefaults.PSObject.Properties).Count; vendorRegistrationChecks=12
        serviceIdentityMatched=$true; session=0
    } | ConvertTo-Json -Compress
}
