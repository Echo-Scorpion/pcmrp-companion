# The stock current-user NSIS installer derives its install folder, shortcuts, and
# Uninstall key from productName. Tauri derives its profile from identifier.
[CmdletBinding()]
param(
    [Parameter(Mandatory)]$Production,
    [Parameter(Mandatory)]$Companion
)
if ($Production.productName -ieq $Companion.productName -or
    $Production.identifier -ieq $Companion.identifier -or
    $Production.mainBinaryName -ieq $Companion.mainBinaryName) {
    throw 'Aerial Book Builder and Companion must have separate Windows installation, executable, and profile identities.'
}
if ($Companion.productName -cne 'PCMRP Companion' -or
    $Companion.mainBinaryName -cne 'PCMRP-Companion' -or
    $Companion.identifier -cne 'com.compass.pcmrp-companion-preview') {
    throw 'The Companion configuration must retain its installed product name, executable, and enrolled profile.'
}
if ($Companion.bundle.windows.nsis.installMode -cne 'currentUser') {
    throw 'Companion must use its per-user Windows installation.'
}
