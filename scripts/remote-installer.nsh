; Setup of the Work Remote app (scripts/remote-installer.cjs): the controller side of Work Remote on its
; own, for a second PC. Per-user only, with its own app ID, install folder, data folder, Start entry, PATH
; entry and uninstall entry, so it sits beside the full Work System (scripts/installer.nsh) without
; sharing or changing any of theirs. It registers no file types, no browser and no default app.
; Do not close apps forcibly: a session may be running.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

!macro requireRemoteClosed
  ${nsProcess::FindProcess} "Work Remote.exe" $0
  ${nsProcess::Unload}
  ${If} $0 != 603
    MessageBox MB_OK|MB_ICONEXCLAMATION "Quit Work Remote (also from its tray icon), then try again." /SD IDOK
    SetErrorLevel 1
    Quit
  ${EndIf}
!macroend

; This installation's own EasyTier, if a Work Remote that crashed left it running: it would keep its
; files locked. Never another folder's copy (the full Work System has its own).
!macro stopOwnEasyTier
  ${If} ${FileExists} "$INSTDIR\work-remote-uninstall.ps1"
    nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\work-remote-uninstall.ps1" -InstallDir "$INSTDIR" -StopEasyTierOnly'
    Pop $0
  ${EndIf}
!macroend

!macro customCheckAppRunning
  !insertmacro requireRemoteClosed
  !insertmacro stopOwnEasyTier
!macroend

; `work-remote` and `work-r` in a terminal: this folder on the user's PATH, under a marker of its own
; (remote-path.ps1), apart from the full Work System's.
!macro updateRemotePath action
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\work-remote-path.ps1" -Action ${action} -InstallDir "$INSTDIR"'
  Pop $0
  ${If} $0 != "0"
    MessageBox MB_OK|MB_ICONEXCLAMATION "Could not update the user PATH. The Work Remote Start menu shortcut does not depend on PATH." /SD IDOK
  ${EndIf}
!macroend

!macro customInstall
  SetShellVarContext current
  SetOutPath "$INSTDIR"
  CreateShortCut "$SMPROGRAMS\Work Remote.lnk" "$INSTDIR\Work Remote.exe" "" "$INSTDIR\Work Remote.exe" 0
  WinShell::SetLnkAUMI "$SMPROGRAMS\Work Remote.lnk" "local.mdfx03.work-remote"
  System::Call 'shell32::SHChangeNotify(i 0x08000000, i 0, p 0, p 0)'
  !insertmacro updateRemotePath Install
!macroend

!macro customUnInstall
  SetShellVarContext current
  !insertmacro requireRemoteClosed
  Delete "$SMPROGRAMS\Work Remote.lnk"
  ; Not for an upgrade: the new version carries on with the same data.
  ${ifNot} ${isUpdated}
    ; Its data goes too if asked here, or with --delete-app-data; a silent uninstall keeps it.
    StrCpy $1 ""
    ${GetParameters} $2
    ClearErrors
    ${GetOptions} $2 "--delete-app-data" $3
    ${IfNot} ${Errors}
      StrCpy $1 "-RemoveData"
    ${Else}
      MessageBox MB_YESNO|MB_ICONQUESTION|MB_DEFBUTTON2 "Also delete Work Remote's data?$\r$\n$\r$\nThis removes the logins it saved (the history board) and its Work network. The full Work System's data is not touched. Choose No to keep it for a later install." /SD IDNO IDNO +2
      StrCpy $1 "-RemoveData"
    ${EndIf}
    StrCpy $3 "ask"
    ${If} ${Silent}
      StrCpy $3 "skip"
    ${EndIf}
    ${If} ${FileExists} "$INSTDIR\work-remote-uninstall.ps1"
      nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$INSTDIR\work-remote-uninstall.ps1" -InstallDir "$INSTDIR" -Firewall $3 $1'
      Pop $0
      ${If} $0 != "0"
        MessageBox MB_OK|MB_ICONEXCLAMATION "Some of Work Remote's files or settings could not be removed. The list in this window says which." /SD IDOK
      ${EndIf}
    ${EndIf}
  ${endIf}
  !insertmacro updateRemotePath Uninstall
!macroend
