; DinePOS installer additions (electron-builder NSIS `include`).
;
; "Install as master" (docs/01): this PC is the main computer. P2-17: DinePOS itself runs the outlet server there (the
; bundled node.exe + server.mjs as its own process, production settings, data in %ProgramData%\DinePOS) and keeps it
; running by the clock when its windows close; there is one DinePOS shortcut, no separate server shortcut. "Start with
; Windows" puts DinePOS --tray in the all-users Startup folder, so the server starts when someone signs in. Billing
; terminals install the same package with "master" unticked and find the main PC on the network.
;
; Unattended: DinePOS-Setup.exe /S /MASTER=1 /AUTOSTART=1 (or 0). An upgrade keeps the previous choices.
; Uninstalling stops a running server and removes shortcuts and the firewall rule but NEVER deletes
; %ProgramData%\DinePOS (bills).

!include nsDialogs.nsh
!include LogicLib.nsh
!include FileFunc.nsh

!define DINEPOS_SERVER_DIR "$INSTDIR\resources\server"
; before P2-17 the server had its own shortcuts: removed on upgrade
!define DINEPOS_SERVER_LNK "DinePOS Server.lnk"
!define DINEPOS_STARTUP_LNK "DinePOS.lnk"
!define DINEPOS_FIREWALL_RULE "DinePOS Server"
!define DINEPOS_REG_KEY "Software\DinePOS"
; Stops the server started from this installation only (build/server/stop-server.ps1 matches its node.exe path).
!define DINEPOS_STOP_SERVER 'powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "${DINEPOS_SERVER_DIR}\stop-server.ps1"'

!ifndef BUILD_UNINSTALLER
  Var DinePosMaster
  Var DinePosAutostart
  Var DinePosMasterCheckbox
  Var DinePosAutostartCheckbox

  !macro customInit
    ; Defaults: the previous choices on upgrade, otherwise master + start with Windows.
    StrCpy $DinePosMaster "1"
    StrCpy $DinePosAutostart "1"
    ReadRegStr $0 HKLM "${DINEPOS_REG_KEY}" "Master"
    ${If} $0 == "0"
      StrCpy $DinePosMaster "0"
    ${EndIf}
    ReadRegStr $0 HKLM "${DINEPOS_REG_KEY}" "Autostart"
    ${If} $0 == "0"
      StrCpy $DinePosAutostart "0"
    ${EndIf}
    ${GetParameters} $1
    ClearErrors
    ${GetOptions} $1 "/MASTER=" $2
    ${IfNot} ${Errors}
      ${If} $2 == "1"
        StrCpy $DinePosMaster "1"
      ${Else}
        StrCpy $DinePosMaster "0"
      ${EndIf}
    ${EndIf}
    ClearErrors
    ${GetOptions} $1 "/AUTOSTART=" $2
    ${IfNot} ${Errors}
      ${If} $2 == "1"
        StrCpy $DinePosAutostart "1"
      ${Else}
        StrCpy $DinePosAutostart "0"
      ${EndIf}
    ${EndIf}
  !macroend

  !macro customPageAfterChangeDir
    Page custom DinePosMasterPage DinePosMasterPageLeave
  !macroend

  Function DinePosMasterPage
    nsDialogs::Create 1018
    Pop $0
    ${If} $0 == error
      Abort
    ${EndIf}
    ${NSD_CreateLabel} 0 0 100% 30u "One PC in the restaurant is the master. It keeps the bills database and every billing terminal, captain phone and kitchen screen connects to it."
    Pop $0
    ${NSD_CreateCheckbox} 0 38u 100% 14u "Install as master: this PC runs the DinePOS server"
    Pop $DinePosMasterCheckbox
    ${If} $DinePosMaster == "1"
      ${NSD_Check} $DinePosMasterCheckbox
    ${EndIf}
    ${NSD_CreateCheckbox} 12u 56u -12u 14u "Start the DinePOS server when Windows starts (someone signs in)"
    Pop $DinePosAutostartCheckbox
    ${If} $DinePosAutostart == "1"
      ${NSD_Check} $DinePosAutostartCheckbox
    ${EndIf}
    ${NSD_CreateLabel} 0 78u 100% 48u "DinePOS runs the server itself and keeps it running by the clock when you close DinePOS. Data is stored in %ProgramData%\DinePOS. Port 7420 (TCP and UDP) is opened on private networks only. Untick 'master' on other billing terminals: DinePOS there finds this PC on the network."
    Pop $0
    nsDialogs::Show
  FunctionEnd

  Function DinePosMasterPageLeave
    ${NSD_GetState} $DinePosMasterCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $DinePosMaster "1"
    ${Else}
      StrCpy $DinePosMaster "0"
    ${EndIf}
    ${NSD_GetState} $DinePosAutostartCheckbox $0
    ${If} $0 == ${BST_CHECKED}
      StrCpy $DinePosAutostart "1"
    ${Else}
      StrCpy $DinePosAutostart "0"
    ${EndIf}
  FunctionEnd

  !macro customInstall
    SetShellVarContext all
    ${If} $DinePosMaster == "1"
      DetailPrint "Setting up this PC as the DinePOS master…"
      CreateDirectory "$APPDATA\DinePOS"
      CreateDirectory "$APPDATA\DinePOS\logs"
      ; The server runs as whoever is signed in: every local user may write the data folder (S-1-5-32-545 = Users).
      nsExec::ExecToLog 'icacls "$APPDATA\DinePOS" /grant *S-1-5-32-545:(OI)(CI)M /T /Q'
      Pop $0
      ; P2-17: one DinePOS shortcut (electron-builder's). The old separate server shortcuts go.
      Delete "$SMPROGRAMS\${DINEPOS_SERVER_LNK}"
      Delete "$DESKTOP\${DINEPOS_SERVER_LNK}"
      Delete "$SMSTARTUP\${DINEPOS_SERVER_LNK}"
      ; At Windows start: DinePOS --tray runs the server by the clock, no window (opening DinePOS shows one).
      ${If} $DinePosAutostart == "1"
        CreateShortCut "$SMSTARTUP\${DINEPOS_STARTUP_LNK}" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "--tray" "$INSTDIR\${APP_EXECUTABLE_FILENAME}" 0 SW_SHOWMINIMIZED "" "DinePOS: run the outlet server"
      ${Else}
        Delete "$SMSTARTUP\${DINEPOS_STARTUP_LNK}"
      ${EndIf}
      nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${DINEPOS_FIREWALL_RULE}"'
      Pop $0
      nsExec::ExecToLog 'netsh advfirewall firewall add rule name="${DINEPOS_FIREWALL_RULE}" dir=in action=allow protocol=TCP localport=7420 profile=private,domain'
      Pop $0
      ; P2-15: kitchen screens find the server by UDP on the same port number (same rule name, so uninstall removes both)
      nsExec::ExecToLog 'netsh advfirewall firewall add rule name="${DINEPOS_FIREWALL_RULE}" dir=in action=allow protocol=UDP localport=7420 profile=private,domain'
      Pop $0
      WriteRegStr HKLM "${DINEPOS_REG_KEY}" "Master" "1"
      WriteRegStr HKLM "${DINEPOS_REG_KEY}" "Autostart" "$DinePosAutostart"
      ; Start the server now as the signed-in user (not as the elevated installer), so terminals find it at once.
      ${StdUtils.ExecShellAsUser} $0 "$INSTDIR\${APP_EXECUTABLE_FILENAME}" "open" "--tray"
    ${Else}
      Delete "$SMPROGRAMS\${DINEPOS_SERVER_LNK}"
      Delete "$DESKTOP\${DINEPOS_SERVER_LNK}"
      Delete "$SMSTARTUP\${DINEPOS_SERVER_LNK}"
      Delete "$SMSTARTUP\${DINEPOS_STARTUP_LNK}"
      WriteRegStr HKLM "${DINEPOS_REG_KEY}" "Master" "0"
    ${EndIf}
  !macroend
!endif

!macro customUnInstall
  ; Files cannot be replaced or removed while the server runs from them.
  nsExec::ExecToLog ${DINEPOS_STOP_SERVER}
  Pop $0
  SetShellVarContext all
  ${IfNot} ${isUpdated}
    Delete "$SMPROGRAMS\${DINEPOS_SERVER_LNK}"
    Delete "$DESKTOP\${DINEPOS_SERVER_LNK}"
    Delete "$SMSTARTUP\${DINEPOS_SERVER_LNK}"
    Delete "$SMSTARTUP\${DINEPOS_STARTUP_LNK}"
    nsExec::ExecToLog 'netsh advfirewall firewall delete rule name="${DINEPOS_FIREWALL_RULE}"'
    Pop $0
  ${EndIf}
  ; %ProgramData%\DinePOS (database, backups, logs) is intentionally kept.
!macroend
