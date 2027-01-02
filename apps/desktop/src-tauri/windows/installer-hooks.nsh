; Lakar NSIS installer hooks (tauri.conf.json -> bundle.windows.nsis.installerHooks; Tauri v2 hook macros:
; NSIS_HOOK_PREINSTALL / NSIS_HOOK_PREUNINSTALL, inserted at the start of Section Install / Section Uninstall).
;
; Problem: an upgrade fails with "Error opening file for writing: ...\lakar-node.exe" because lakar-node.exe is still
; running (the lakard daemon in the tray or orphaned, and stdio MCP servers started by agent harnesses from an old config).
; The Tauri template only stops the main executable (CheckIfAppIsRunning through Restart Manager).
;
; Solution: before files are copied/removed, stop lakar.exe and every lakar-node.exe whose ExecutablePath is
; inside $INSTDIR (not other Node processes, not Lakar copies in other directories), then wait until the
; executables are unlocked (stop-lakar.ps1, 15 second limit; anything still locked is renamed to *.old).
; The "Lakar is running" confirmation still appears once: the hook asks it itself with the template text, so the
; template's CheckIfAppIsRunning after the hook finds nothing and does not ask again.

; __FILEDIR__ must be read at the top level (when this file is included), not inside a macro.
!define LAKAR_HOOKS_DIR "${__FILEDIR__}"

; Stop Lakar processes in DIRS (separated by '|'). Asks first when the main app is running and the installer is
; interactive; Cancel -> Abort (same behavior as the template).
!macro LAKAR_STOP_PROCESSES DIRS
  Push $0
  Push $1
  InitPluginsDir
  File "/oname=$PLUGINSDIR\lakar-stop.ps1" "${LAKAR_HOOKS_DIR}\stop-lakar.ps1"
  System::Call 'Kernel32::SetEnvironmentVariable(t "LAKAR_STOP_DIRS", t "${DIRS}") i'
  System::Call 'Kernel32::SetEnvironmentVariable(t "LAKAR_STOP_NAMES", t "${MAINBINARYNAME}.exe|lakar-node.exe") i'
  System::Call 'Kernel32::SetEnvironmentVariable(t "LAKAR_STOP_MAIN", t "${MAINBINARYNAME}.exe") i'
  StrCpy $1 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\lakar-stop.ps1"'

  nsExec::Exec '$1 -Mode check'
  Pop $0
  ${If} $0 = 2
  ${AndIfNot} ${Silent}
  ${AndIf} $PassiveMode <> 1
    nsis_tauri_utils::StrReplace "$(appRunningOkKill)" "{{product_name}}" "${PRODUCTNAME}"
    Pop $0
    MessageBox MB_OKCANCEL|MB_ICONINFORMATION "$0" /SD IDOK IDOK +2
    Abort
  ${EndIf}

  DetailPrint "Stopping running Lakar processes..."
  nsExec::ExecToLog '$1 -Mode stop'
  Pop $0
  DetailPrint "Lakar process check finished ($0)."
  Pop $1
  Pop $0
!macroend

!macro NSIS_HOOK_PREINSTALL
  !insertmacro LAKAR_STOP_PROCESSES "$INSTDIR"
!macroend

; After all new files are written: clean up the *.old files left by the stop-lakar.ps1 rename in this upgrade (the lock
; was released by the stopped processes; retries for ~20 s because handles can be released slowly). This used to happen
; only on the next install, but the upgrade smoke test treats leftover *.old files as a failure.
!macro NSIS_HOOK_POSTINSTALL
  nsExec::ExecToLog '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "$deadline=(Get-Date).AddSeconds(20); do { $left = Get-ChildItem -LiteralPath ''$INSTDIR'' -Filter ''*.old'' -File -ErrorAction SilentlyContinue; foreach ($f in $left) { try { Remove-Item -LiteralPath $f.FullName -Force -ErrorAction Stop } catch {} }; if ((Get-ChildItem -LiteralPath ''$INSTDIR'' -Filter ''*.old'' -File -ErrorAction SilentlyContinue).Count -eq 0) { break }; Start-Sleep -Milliseconds 500 } while ((Get-Date) -lt $deadline)"'
!macroend

!macro NSIS_HOOK_PREUNINSTALL
  ; Uninstall also runs as the "uninstall before installing" step during an upgrade: the MCP Node copy in
  ; app-data (%LOCALAPPDATA%\<bundle id>\mcp) is stopped only when app-data is really going to be deleted.
  Push $2
  StrCpy $2 "$INSTDIR"
  ${If} $DeleteAppDataCheckboxState = 1
  ${AndIf} $UpdateMode <> 1
    ReadEnvStr $2 LOCALAPPDATA
    StrCpy $2 "$INSTDIR|$2\${BUNDLEID}\mcp"
  ${EndIf}
  !insertmacro LAKAR_STOP_PROCESSES "$2"
  Pop $2
!macroend
