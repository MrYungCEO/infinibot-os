; InfiniBot NSIS custom installer hooks.
;
; electron-builder polls for a clean WM_CLOSE on the running app; our app
; hides to the tray instead of quitting, so the polite shutdown never
; completes and the "InfiniBot can not be closed / Retry" dialog spams.
;
; electron-builder embeds the same hook macros into BOTH installer.nsh and
; uninstaller.nsh. That means we can't `Call KillInfiniBot` from inside the
; macro body — the uninstaller script can only Call `un.`-prefixed functions
; and that resolution happens at NSIS compile time. The safest pattern is to
; inline the taskkill commands directly inside each macro, so the same body
; works in both contexts.
;
; nsExec::Exec leaves the process exit code on the NSIS stack; Pop $0 throws
; it away because we don't care if the process existed.

!macro KillInfiniBotInline
  nsExec::Exec 'taskkill /F /T /IM "InfiniBot.exe"'
  Pop $0
  nsExec::Exec 'taskkill /F /T /IM "infinibot.exe"'
  Pop $0
  nsExec::Exec 'taskkill /F /T /IM "infinibot-gateway.exe"'
  Pop $0
  ; Helpers shipped inside the app folder (terminal PTY hosts, esbuild) outlive
  ; the main process and keep files locked, so the old uninstaller fails with
  ; "Failed to uninstall old application files ...: 2". Kill them by name, then
  ; anything else still running from the install folder.
  nsExec::Exec 'taskkill /F /T /IM "OpenConsole.exe"'
  Pop $0
  nsExec::Exec 'taskkill /F /T /IM "winpty-agent.exe"'
  Pop $0
  nsExec::Exec 'taskkill /F /T /IM "esbuild.exe"'
  Pop $0
  ${If} $INSTDIR != ""
    nsExec::Exec `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = '$INSTDIR'.TrimEnd('\') + '\'; Get-Process | Where-Object { $$_.Path -and $$_.Path.StartsWith($$d, [System.StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue"`
    Pop $0
  ${EndIf}
  Sleep 300
  nsExec::Exec 'taskkill /F /T /IM "InfiniBot.exe"'
  Pop $0
  nsExec::Exec 'taskkill /F /T /IM "infinibot.exe"'
  Pop $0
  ; Give Windows a moment to release file handles before files are removed.
  Sleep 700
!macroend

; ── electron-builder hook macros ─────────────────────────────────────────
; customInit fires inside .onInit before any UI renders.
!macro customInit
  ; An in-app update is started BY the app, so this installer is its child and
  ; "taskkill /T" on a still-closing InfiniBot.exe would take the installer down
  ; with it: the app just vanishes and stays on the old version. Let the app
  ; finish quitting first (up to 20 s); what is left then is killed WITHOUT /T.
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--updated" $R1
  ${IfNot} ${Errors}
    nsExec::Exec `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$e = (Get-Date).AddSeconds(20); while ((Get-Date) -lt $$e -and (Get-Process InfiniBot -ErrorAction SilentlyContinue)) { Start-Sleep -Milliseconds 300 }"`
    Pop $0
    nsExec::Exec 'taskkill /F /IM "InfiniBot.exe"'
    Pop $0
    Sleep 300
  ${EndIf}
  ClearErrors
  !insertmacro KillInfiniBotInline
  ; In-app updates: electron-updater starts this installer with --updated.
  ; Builds up to 2026.11.33 ran it NON-silent, so every update showed the
  ; assisted wizard (Choose Installation Options -> Next -> Finish) and, as an
  ; assisted installer only relaunches the app in silent mode, the app stayed
  ; closed afterwards. Force silent here so even those old installs update
  ; in place and come back up (--force-run is honoured once silent). The
  ; install mode/folder were already resolved from the registry by
  ; initMultiUser, so the existing per-user/per-machine location is kept.
  ${GetParameters} $R0
  ClearErrors
  ${GetOptions} $R0 "--updated" $R1
  ${IfNot} ${Errors}
    SetSilent silent
  ${EndIf}
  ClearErrors
!macroend

; customCheckAppRunning REPLACES electron-builder's default polite-shutdown
; poll. When this macro is defined, the default loop is skipped — exactly
; what we want for a tray app that ignores WM_CLOSE.
!macro customCheckAppRunning
  !insertmacro KillInfiniBotInline
!macroend

;── Old-version uninstall fallback ──────────────────────────────────────
; On update electron-builder runs the PREVIOUS version's uninstaller (up to 5
; tries). If that old uninstaller exits non-zero (": 2" — locked or long-path
; files, a per-machine/per-user mismatch, or an old uninstaller without our
; process kills) the stock handler shows "Failed to uninstall old application
; files ... : 2" and QUITS, so the update can never be installed. These hooks
; replace that handler: stop everything running from the old folder, delete the
; old program folder ourselves (long-path safe), and continue the install.
; Only the program folder is removed — user data in %APPDATA% is never touched,
; and only when it really is an InfiniBot install (InfiniBot.exe present).
!ifndef BUILD_UNINSTALLER
!macro InfiniBotForceRemoveOld ROOT_KEY
  ${if} $R0 != 0
    DetailPrint "Old InfiniBot uninstaller returned $R0 - removing the old program files directly."
    !insertmacro KillInfiniBotInline
    ReadRegStr $R6 ${ROOT_KEY} "${INSTALL_REGISTRY_KEY}" InstallLocation
    ${if} $R6 == ""
      StrCpy $R6 "$INSTDIR"
    ${endif}
    ${if} ${FileExists} "$R6\InfiniBot.exe"
      nsExec::Exec `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$$d = '$R6'.TrimEnd('\') + '\'; Get-Process | Where-Object { $$_.Path -and $$_.Path.StartsWith($$d, [System.StringComparison]::OrdinalIgnoreCase) } | Stop-Process -Force -ErrorAction SilentlyContinue"`
      Pop $0
      Sleep 700
      nsExec::Exec `cmd.exe /c rd /s /q "\\?\$R6"`
      Pop $0
      RMDir /r "$R6"
      DetailPrint "Old program folder removed (exit $0)."
    ${endif}
  ${endif}
  ClearErrors
  StrCpy $R0 0
!macroend

!macro customUnInstallCheck
  !insertmacro InfiniBotForceRemoveOld SHELL_CONTEXT
!macroend

!macro customUnInstallCheckCurrentUser
  !insertmacro InfiniBotForceRemoveOld HKEY_CURRENT_USER
!macroend
!endif ; BUILD_UNINSTALLER

; customInstall fires inside the install Section after files are extracted.
; We seed components.json so the app's components installer knows nothing is
; pre-selected on first launch.
!macro customInstall
  CreateDirectory "$APPDATA\InfiniBot"
  ; Seed only on first install: updates must not reset the user's choices.
  IfFileExists "$APPDATA\InfiniBot\components.json" ib_components_done 0
  FileOpen $0 "$APPDATA\InfiniBot\components.json" w
  FileWrite $0 '{$\n'
  FileWrite $0 '  "_note": "Component selection. true = requested; the app downloads on first use. Edit via Settings > Components.",$\n'
  FileWrite $0 '  "selected": {$\n'
  FileWrite $0 '    "local-llm": false,$\n'
  FileWrite $0 '    "video": false,$\n'
  FileWrite $0 '    "browser": false,$\n'
  FileWrite $0 '    "image": false,$\n'
  FileWrite $0 '    "federation": false$\n'
  FileWrite $0 '  }$\n'
  FileWrite $0 '}$\n'
  FileClose $0
  ib_components_done:
!macroend

; ── Uninstaller hooks. ──────────────────────────────────────────────────
!macro customUnInit
  !insertmacro KillInfiniBotInline
!macroend

!macro customUnInstall
  !insertmacro KillInfiniBotInline
!macroend
