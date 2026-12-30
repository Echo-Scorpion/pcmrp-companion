# Embedded with HostPackage/HostSecurity into the generated reviewed launcher.
# There is no operation on import; fixed controls load only after verification.
function Get-PilotHostLocations {
    $base=[Environment]::GetFolderPath('CommonApplicationData')
    return @{packages=(Join-Path $base 'PCMRPPolicyPackages');root=(Join-Path $base 'PCMRPPolicyPilot')}
}

function Invoke-PilotLauncher([string]$Mode, [string]$Address, [string]$Client, [string]$AllowedSid, [string]$ArchivePath, [hashtable]$Pins,
    [string]$Revision = '', [string]$Role = '', [string]$Enabled = '', [string]$StockroomSid = '') {
    $ErrorActionPreference='Stop'
    if ($Mode -cnotin @('Install','Start','Status','Disable','RecoverReport','ResumeInitialDatabase','FinalizeEnrollment','ReadPrincipal','ChangePrincipal','ExportBackup')) { throw 'Unknown pilot launcher operation.' }
    if ($Mode -cne 'Install' -and $StockroomSid) { throw 'Stockroom selection belongs only to initial installation.' }
    Assert-PilotAdministrator
    Assert-PilotPackagePins $Pins
    if ($Mode -cin @('Install','Start','RecoverReport','ResumeInitialDatabase','FinalizeEnrollment','ReadPrincipal','ChangePrincipal','ExportBackup')) { Assert-PilotAssignedAddress $Address }
    $locations=Get-PilotHostLocations
    $stage=Join-Path $locations.packages $Pins.archiveSha256
    if ($Mode -cin @('Install','ResumeInitialDatabase','FinalizeEnrollment','Disable') -and -not (Test-Path -LiteralPath $stage)) {
        # A correction may first need to contain an existing failed install.
        # Stage its exact reviewed controls without replacing any prior stage.
        # Already staged containment remains available if host addressing changed.
        if ($Mode -ceq 'Disable') { Assert-PilotAssignedAddress $Address }
        $null=New-PilotStage $ArchivePath $locations.packages $Pins
    }
    $full=$Mode -cin @('Install','Start','RecoverReport','ResumeInitialDatabase','FinalizeEnrollment','ReadPrincipal','ChangePrincipal','ExportBackup')
    $content=Read-PilotStage $locations.packages $Pins $full
    $lock=$null
    try {
        if ($Mode -cne 'Status') { $lock=Open-PilotOperationLock $locations.packages }
        # These paths are pinned ordinary files in administrator-protected
        # staging, never controls executed from the supplied archive directory.
        foreach ($name in @('HostSecurity.ps1','HostRuntime.ps1','HostIis.ps1','Set-UpPilotHost.ps1')) {
            . (Join-Path $content $name)
        }
        return Invoke-PilotHostOperation $locations.root $content $Pins.controls['payload-manifest.json'] $Mode $Address $Client $AllowedSid $Revision $Role $Enabled $StockroomSid
    } finally { if ($null -ne $lock) { $lock.Dispose() } }
}
