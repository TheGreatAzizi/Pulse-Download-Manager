; Pulse custom NSIS hooks.
;
; app.setLoginItemSettings() creates a per-user Run entry named "Pulse".
; Remove it during a real uninstall, but keep it when this uninstaller is the
; temporary step used by an in-place update.

!macro customUnInstall
  ${ifNot} ${isUpdated}
    DeleteRegValue HKCU "Software\Microsoft\Windows\CurrentVersion\Run" "Pulse"
  ${endIf}
!macroend
