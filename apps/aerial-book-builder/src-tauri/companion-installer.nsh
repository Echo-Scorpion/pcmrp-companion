!ifdef COMPANION_SIGNED_UPDATES
!macro CompanionUpdateTask mode
  StrCpy $R8 "$WINDIR\Sysnative\WindowsPowerShell\v1.0\powershell.exe"
  ${IfNot} ${FileExists} "$R8"
    StrCpy $R8 "$SYSDIR\WindowsPowerShell\v1.0\powershell.exe"
  ${EndIf}
  nsExec::ExecToStack '"$R8" -NoLogo -NoProfile -NonInteractive -WindowStyle Hidden -ExecutionPolicy RemoteSigned -File "$INSTDIR\CompanionUpdate.ps1" -Mode ${mode}'
  Pop $R8
  Pop $R9
  ${If} $R8 != 0
    CreateDirectory "$LOCALAPPDATA\PCMRPCompanion\Updates"
    FileOpen $R7 "$LOCALAPPDATA\PCMRPCompanion\Updates\installer-task-error.txt" w
    FileWrite $R7 "${mode} returned $R8. $R9"
    FileClose $R7
    SetErrorLevel 1
    Abort "Windows could not configure automatic Companion updates."
  ${EndIf}
!macroend

!macro NSIS_HOOK_POSTINSTALL
  ${If} $UpdateMode = 1
    !insertmacro CompanionUpdateTask RegisterUpdate
  ${Else}
    !insertmacro CompanionUpdateTask Register
  ${EndIf}
!macroend
!endif

!macro NSIS_HOOK_PREUNINSTALL
  ; Tauri's stock uninstaller can otherwise remove the enrolled profile and device journal.
  ${If} $DeleteAppDataCheckboxState = 1
    MessageBox MB_OK|MB_ICONSTOP "Clear Delete app data to uninstall and retain Companion's enrollment and device journal." /SD IDOK
    Abort
  ${EndIf}
  !ifdef COMPANION_SIGNED_UPDATES
    ${If} $UpdateMode <> 1
      !insertmacro CompanionUpdateTask Remove
    ${EndIf}
  !endif
!macroend
