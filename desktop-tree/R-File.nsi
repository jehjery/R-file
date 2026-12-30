Unicode true
RequestExecutionLevel user
SetCompressor /SOLID lzma
Name "R-file"
InstallDir "$LOCALAPPDATA\Programs\RCloneTree"
OutFile "${OutputFile}"
Icon "..\backend\desktop\icons\icon.ico"
UninstallIcon "..\backend\desktop\icons\icon.ico"
VIProductVersion "0.3.44.0"
VIAddVersionKey /LANG=1033 "ProductName" "R-file"
VIAddVersionKey /LANG=1033 "FileDescription" "R-file Windows Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "0.3.44"
VIAddVersionKey /LANG=1033 "LegalCopyright" "R-file contributors"

!include "MUI2.nsh"
!include "FileFunc.nsh"
!include "x64.nsh"
!define InstallKey "Software\Microsoft\Windows\CurrentVersion\Uninstall\R-File"
!define MUI_ABORTWARNING
!define MUI_FINISHPAGE_RUN "$INSTDIR\RCloneTree.exe"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "Vietnamese"
!insertmacro MUI_LANGUAGE "English"

Function .onInit
  SetShellVarContext current
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\RCloneTree"
  ${IfNot} ${RunningX64}
    MessageBox MB_ICONSTOP "R-file requires Windows x64."
    Abort
  ${EndIf}
FunctionEnd

LangString Closing ${LANG_VIETNAMESE} "Đang đóng R-file và chờ các tiến trình đồng bộ dừng…"
LangString Closing ${LANG_ENGLISH} "Closing R-file and waiting for sync to stop…"
LangString Busy ${LANG_VIETNAMESE} "Chưa thể cập nhật R-file. Hãy kiểm tra các tác vụ đang chạy, đóng R-file rồi thử lại. Bộ cài chưa thay đổi bản đang dùng."
LangString Busy ${LANG_ENGLISH} "Cannot update R-file yet. Check running tasks, close R-file and retry. The installed version has not been changed."

Section "R-file"
  IfFileExists "$INSTDIR\RCloneTree.exe" 0 ready
  InitPluginsDir
  File /oname=$PLUGINSDIR\close-for-update.ps1 "close-for-update.ps1"
  retryClose:
    DetailPrint "$(Closing)"
    ; A 32-bit PowerShell cannot read the executable paths of 64-bit processes.
    ${DisableX64FSRedirection}
    nsExec::Exec /TIMEOUT=45000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy RemoteSigned -File "$PLUGINSDIR\close-for-update.ps1" -InstallDir "$INSTDIR"'
    Pop $0
    ${EnableX64FSRedirection}
    StrCmp $0 "0" ready
    MessageBox MB_RETRYCANCEL|MB_ICONEXCLAMATION "$(Busy)" /SD IDCANCEL IDRETRY retryClose
    SetErrorLevel 2
    Abort
  ready:
  ClearErrors
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r /x localsend /x web "${Payload}\*"
  SetOutPath "$INSTDIR\resources\app\web"
  File /r "${Web}\*"
  IfErrors 0 +3
  SetErrorLevel 2
  Abort
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  Delete "$INSTDIR\Go-cai-R-file.vbs"
  CreateShortCut "$SMPROGRAMS\R-file.lnk" "$INSTDIR\RCloneTree.exe"
  CreateShortCut "$DESKTOP\R-file.lnk" "$INSTDIR\RCloneTree.exe"
  WriteRegStr HKCU "${InstallKey}" "DisplayName" "R-file"
  WriteRegStr HKCU "${InstallKey}" "DisplayVersion" "0.3.44"
  WriteRegStr HKCU "${InstallKey}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${InstallKey}" "DisplayIcon" "$INSTDIR\RCloneTree.exe,0"
  WriteRegStr HKCU "${InstallKey}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${InstallKey}" "NoModify" 1
  WriteRegDWORD HKCU "${InstallKey}" "NoRepair" 1
  ; Windows Compact applies to NTFS. Other file systems can keep the extracted files.
  nsExec::Exec '"$SYSDIR\compact.exe" /C /S:"$INSTDIR" /I /Q /EXE:LZX'
  Pop $0
  ${GetParameters} $0
  ClearErrors
  ${GetOptions} $0 "/RFILEUPDATE" $1
  ${IfNot} ${Errors}
    ${If} $EXEPATH == "$APPDATA\RClone Manager Tree\updates\R-file-Setup.exe"
      ReadRegStr $1 HKCU "${InstallKey}" "DisplayVersion"
      ClearErrors
      FileOpen $2 "$EXEPATH.version" w
      ${IfNot} ${Errors}
        FileWrite $2 "$1"
        FileClose $2
      ${EndIf}
    ${EndIf}
    ExecShell "open" "$INSTDIR\RCloneTree.exe"
  ${EndIf}
SectionEnd

Function un.onInit
  SetShellVarContext current
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\RCloneTree" +2
  Abort
FunctionEnd

Section "Uninstall"
  ; Delete only files owned by R-file. AppData and synchronized data stay intact.
  !include "${UninstallFiles}"
  Delete "$SMPROGRAMS\R-file.lnk"
  Delete "$DESKTOP\R-file.lnk"
  DeleteRegKey HKCU "${InstallKey}"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
SectionEnd
