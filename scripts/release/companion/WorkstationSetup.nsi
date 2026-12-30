Unicode true
ManifestDPIAware true
RequestExecutionLevel user
Name "PCMRP Companion"
Caption "PCMRP Companion Setup"
OutFile "Setup.exe"
Icon "icon.ico"
SetCompress off
CRCCheck force
AutoCloseWindow true
ShowInstDetails nevershow
VIProductVersion "${PRODUCT_VERSION}.0"
VIAddVersionKey /LANG=1033 "ProductName" "PCMRP Companion"
VIAddVersionKey /LANG=1033 "FileDescription" "PCMRP Companion Workstation Setup"
VIAddVersionKey /LANG=1033 "CompanyName" "Utility Truck Equipment Company"
VIAddVersionKey /LANG=1033 "LegalCopyright" "Utility Truck Equipment Company"
VIAddVersionKey /LANG=1033 "FileVersion" "${PRODUCT_VERSION}"
VIAddVersionKey /LANG=1033 "ProductVersion" "${PRODUCT_VERSION}"

!include "MUI2.nsh"
!include "nsDialogs.nsh"
!include "x64.nsh"

Var Alternate
Var Account
Var AccountName
Var AccountLabel
Var AccountHelp

Page custom ShowAccountPage SaveAccount
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

Function .onInit
    ${IfNot} ${RunningX64}
        MessageBox MB_OK|MB_ICONSTOP "Companion requires 64-bit Windows." /SD IDOK
        SetErrorLevel 1
        Abort
    ${EndIf}
    StrCpy $AccountName ""
FunctionEnd

Function ShowAccountPage
    !insertmacro MUI_HEADER_TEXT "Install PCMRP Companion ${PRODUCT_VERSION}" "Connect this workstation to your company server."
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
        Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 24u "Click Install. Companion will open and ask new employees for their Companion username and temporary password. Existing employees can use their saved sign-in."
    Pop $0
    ${NSD_CreateCheckbox} 0 25u 100% 16u "Use a different Windows account for Companion"
    Pop $Alternate
    ${NSD_OnClick} $Alternate UpdateAccount
    ${NSD_CreateLabel} 10u 50u 90% 12u "Server account"
    Pop $AccountLabel
    ShowWindow $AccountLabel ${SW_HIDE}
    ReadEnvStr $1 "USERNAME"
    ${NSD_CreateText} 10u 63u 90% 14u "${SERVER_NAME}\$1"
    Pop $Account
    EnableWindow $Account 0
    ShowWindow $Account ${SW_HIDE}
    ${NSD_CreateLabel} 10u 83u 90% 32u "Select the Windows account option only if your administrator gave you a Windows server account. Windows will ask for its password after you click Install."
    Pop $AccountHelp
    ShowWindow $AccountHelp ${SW_HIDE}
    ${NSD_CreateLabel} 0 121u 100% 25u "On first use, Windows may ask you to confirm trust in the PCMRP Companion TLS server certificate."
    Pop $0
    nsDialogs::Show
FunctionEnd

Function UpdateAccount
    Pop $0
    ${NSD_GetState} $Alternate $1
    EnableWindow $Account $1
    ${If} $1 == ${BST_CHECKED}
        ShowWindow $AccountLabel ${SW_SHOW}
        ShowWindow $Account ${SW_SHOW}
        ShowWindow $AccountHelp ${SW_SHOW}
        ${NSD_SetFocus} $Account
    ${Else}
        ShowWindow $AccountLabel ${SW_HIDE}
        ShowWindow $Account ${SW_HIDE}
        ShowWindow $AccountHelp ${SW_HIDE}
    ${EndIf}
FunctionEnd

Function SaveAccount
    ${NSD_GetState} $Alternate $0
    ${If} $0 == ${BST_CHECKED}
        ${NSD_GetText} $Account $AccountName
        ${If} $AccountName == ""
            MessageBox MB_OK|MB_ICONINFORMATION "Enter your server username."
            Abort
        ${EndIf}
    ${Else}
        StrCpy $AccountName ""
    ${EndIf}
FunctionEnd

Section
    InitPluginsDir
    SetOutPath "$PLUGINSDIR"
    DetailPrint "Preparing the installation..."
    File "DesktopInstaller.exe"
    File "Setup-Companion.ps1"
    File "package.json"
    File "server.cer"
    File "signed-enrollment.json"
    File "signed-release.json"

    ; A user-supplied account is data, never part of the PowerShell command.
    StrCpy $0 $AccountName
    System::Call 'kernel32::SetEnvironmentVariableW(w "PCMRP_SETUP_ALTERNATE_ACCOUNT", w r0) i.r1'
    ${If} $1 == 0
        MessageBox MB_OK|MB_ICONSTOP "Windows could not prepare setup." /SD IDOK
        SetErrorLevel 1
        Abort
    ${EndIf}
    StrCpy $0 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
    ${IfNot} ${FileExists} "$0"
        StrCpy $0 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
    ${EndIf}
    DetailPrint "Installing and connecting Companion..."
    nsExec::ExecToStack '"$0" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\Setup-Companion.ps1"'
    Pop $0
    Pop $1
    ${If} $0 != 0
        DetailPrint "$1"
        MessageBox MB_OK|MB_ICONSTOP "PCMRP Companion Setup could not finish.$\r$\n$\r$\n$1" /SD IDOK
        SetErrorLevel 1
        Abort
    ${EndIf}
    SetErrorLevel 0
SectionEnd
