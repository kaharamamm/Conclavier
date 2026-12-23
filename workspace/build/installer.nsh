; Conclavier's uninstaller (H8, D321): it also removes the copy of the
; installer that the installer keeps for an updater Conclavier does not use
; (128 MB, left behind in the first real uninstall). The person's workspace
; is never removed (deleteAppDataOnUninstall: false).
!macro customUnInstall
  RMDir /r "$LOCALAPPDATA\conclavier-workspace-updater"
!macroend
