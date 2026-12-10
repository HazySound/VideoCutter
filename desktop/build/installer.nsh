; Additions to electron-builder's installer (see node_modules/app-builder-lib/templates/nsis).
; The installer asks where to install and whether to put a shortcut on the desktop.
; An update (started by the app, "--updated") asks nothing: it shows its progress,
; then starts the new version by itself.

; Always for this Windows user: no "who is this for" page, and updates never need administrator rights.
!macro customInstallMode
  StrCpy $isForceCurrentInstall "1"
!macroend

; The page after "where to install": a desktop shortcut, yes or no.
!macro customPageAfterChangeDir
  !include nsDialogs.nsh
  Var /GLOBAL DesktopShortcutBox
  Var /GLOBAL DesktopShortcutWanted

  Function shortcutPageShow
    ${if} ${isUpdated}
      Abort
    ${endif}
    !insertmacro MUI_HEADER_TEXT "바로가기" "바탕화면에 바로가기를 만들지 고릅니다."
    nsDialogs::Create 1018
    Pop $0
    ${NSD_CreateCheckbox} 0 0 100% 12u "바탕화면에 바로가기 만들기"
    Pop $DesktopShortcutBox
    ; ticked to begin with; coming back to this page keeps what was chosen
    ${if} $DesktopShortcutWanted != ${BST_UNCHECKED}
      ${NSD_Check} $DesktopShortcutBox
    ${endif}
    nsDialogs::Show
  FunctionEnd

  Function shortcutPageLeave
    ${NSD_GetState} $DesktopShortcutBox $DesktopShortcutWanted
  FunctionEnd

  Page custom shortcutPageShow shortcutPageLeave
!macroend

!macro customInstall
  !ifndef BUILD_UNINSTALLER
    ; the installer has just made the desktop shortcut: take it away again if it wasn't wanted
    ${ifNot} ${isUpdated}
    ${andIf} $DesktopShortcutWanted == ${BST_UNCHECKED}
      WinShell::UninstShortcut "$newDesktopLink"
      Delete "$newDesktopLink"
      System::Call 'Shell32::SHChangeNotify(i 0x8000000, i 0, i 0, i 0)'
    ${endIf}

    ; an update: no "finished" page to click through — start the new version and leave
    ${if} ${isUpdated}
    ${andIfNot} ${Silent}
      HideWindow
      ${StdUtils.ExecShellAsUser} $0 "$launchLink" "open" "--updated"
      SetErrorLevel 0
      Quit
    ${endIf}
  !endif
!macroend
