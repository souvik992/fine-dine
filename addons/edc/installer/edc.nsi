; Installer for the Payment machines add-on. Built by scripts/installer.mjs (makensis from electron-builder's cache).
; Installs the signed package next to DinePOS's data on the main PC (the PC whose DinePOS runs the outlet server):
;   %ProgramData%\DinePOS\addons\edc\   (DinePOS checks the signature and every file before loading it)
; Defines passed in: VERSION, SRC (built package folder), OUTFILE, and ICON when DinePOS has one.
Unicode true
SetCompressor /SOLID lzma
RequestExecutionLevel admin

!include "MUI2.nsh"
!include "LogicLib.nsh"
!include "x64.nsh"

!define NAME "DinePOS - Payment machines"
!define REGKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\DinePOS-PaymentMachines"

Name "${NAME}"
OutFile "${OUTFILE}"
; the folder is set in .onInit: C:\ProgramData is $APPDATA once the shell context is "all users"
BrandingText "DinePOS"
!ifdef ICON
  !define MUI_ICON "${ICON}"
  !define MUI_UNICON "${ICON}"
!endif
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "Payment machines for DinePOS"
!define MUI_WELCOMEPAGE_TEXT "This connects DinePOS to card machines (EDC):$\r$\n$\r$\n- Paytm and Pine Labs, over the internet or by cable$\r$\n- in Settle, Card or UPI goes to the machine; the bill is settled only when it approves$\r$\n- a daily match of machine payments and bills$\r$\n- Settings > Payment machines: add your machine$\r$\n$\r$\nNeeds DinePOS 0.1.20 or newer. Run it on the main PC (where DinePOS runs the outlet server). Your bills and data are not changed."
!define MUI_FINISHPAGE_TITLE "Payment machines is installed"
!define MUI_FINISHPAGE_TEXT "Then add your machine in Settings > Payment machines and press Test.$\r$\n$\r$\nIf you did not restart the server just now, it starts the next time the DinePOS server starts (tray icon by the clock > Restart the server)."
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "${NAME}"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "ProductVersion" "${VERSION}"
VIAddVersionKey "FileDescription" "${NAME} installer"
VIAddVersionKey "LegalCopyright" "Copyright (c) 2026"

Function .onInit
  SetShellVarContext all
  StrCpy $INSTDIR "$APPDATA\DinePOS\addons\edc"
  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}
  ; DinePOS (per-machine install) must be on this PC
  ${IfNot} ${FileExists} "$PROGRAMFILES64\DinePOS\DinePOS.exe"
    MessageBox MB_ICONSTOP|MB_OK "Install DinePOS on this PC first (the main PC that runs the outlet server), then run this installer again." /SD IDOK
    Abort
  ${EndIf}
FunctionEnd

Function un.onInit
  SetShellVarContext all
  StrCpy $INSTDIR "$APPDATA\DinePOS\addons\edc"
  ; the same registry view as the installer (.onInit), or DeleteRegKey misses the entry and Windows keeps listing it
  ${If} ${RunningX64}
    SetRegView 64
  ${EndIf}
FunctionEnd

Section "Payment machines"
  SetOutPath "$INSTDIR"
  ; remove the old signature first and write the new one last: DinePOS never sees a half-copied package as valid
  Delete "$INSTDIR\manifest.json"
  File "${SRC}\backend.cjs"
  SetOutPath "$INSTDIR\ui"
  File "${SRC}\ui\ui.js"
  File "${SRC}\ui\ui.css"
  SetOutPath "$INSTDIR"
  File "${SRC}\manifest.json"
  WriteUninstaller "$INSTDIR\uninstall.exe"
  WriteRegStr HKLM "${REGKEY}" "DisplayName" "${NAME}"
  WriteRegStr HKLM "${REGKEY}" "DisplayVersion" "${VERSION}"
  WriteRegStr HKLM "${REGKEY}" "Publisher" "DinePOS"
  WriteRegStr HKLM "${REGKEY}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKLM "${REGKEY}" "UninstallString" '"$INSTDIR\uninstall.exe"'
  WriteRegStr HKLM "${REGKEY}" "QuietUninstallString" '"$INSTDIR\uninstall.exe" /S'
  WriteRegDWORD HKLM "${REGKEY}" "NoModify" 1
  WriteRegDWORD HKLM "${REGKEY}" "NoRepair" 1
  Call RestartServer
SectionEnd

; The server reads add-ons only when it starts, and it runs on in the tray when the DinePOS windows close, so a fresh
; install is invisible until the server restarts. Stop the bundled server node.exe (matched by its exact path, never
; another node): the DinePOS Server tray restarts it within a second. SQLite runs in WAL with synchronous=FULL, so a
; stop never loses a committed bill; a command cut off mid-way rolls back and the terminal retries it.
Function RestartServer
  StrCpy $0 "$PROGRAMFILES64\DinePOS\resources\server\node.exe"
  MessageBox MB_ICONQUESTION|MB_YESNO "Restart the DinePOS server now so Payment machines starts?$\r$\n$\r$\nTerminals pause for a few seconds. Choose No during service and restart it later from the DinePOS tray icon." /SD IDYES IDNO done
  nsExec::ExecToLog `powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -Command "Get-Process -Name node -ErrorAction SilentlyContinue | Where-Object { $$_.Path -eq '$0' } | Stop-Process -Force"`
  Pop $1
  DetailPrint "DinePOS server restart requested."
  done:
FunctionEnd

Section "Uninstall"
  ; signature first, so DinePOS stops loading it at the next start; its machines and history stay in the DinePOS data
  Delete "$INSTDIR\manifest.json"
  Delete "$INSTDIR\backend.cjs"
  Delete "$INSTDIR\ui\ui.js"
  Delete "$INSTDIR\ui\ui.css"
  RMDir "$INSTDIR\ui"
  Delete "$INSTDIR\uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKLM "${REGKEY}"
SectionEnd
