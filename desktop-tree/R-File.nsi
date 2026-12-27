Unicode true
RequestExecutionLevel user
SetCompressor /SOLID zlib
Name "R-file"
InstallDir "$LOCALAPPDATA\Programs\RCloneTree"
OutFile "${OutputFile}"
Icon "..\backend\desktop\icons\icon.ico"
UninstallIcon "..\backend\desktop\icons\icon.ico"
VIProductVersion "0.3.10.0"
VIAddVersionKey /LANG=1033 "ProductName" "R-file"
VIAddVersionKey /LANG=1033 "FileDescription" "R-file Windows Setup"
VIAddVersionKey /LANG=1033 "FileVersion" "0.3.10"
VIAddVersionKey /LANG=1033 "LegalCopyright" "R-file contributors"

!include "MUI2.nsh"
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

Section "R-file"
  SetOutPath "$INSTDIR"
  SetOverwrite on
  File /r /x localsend "${Payload}\*"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  Delete "$INSTDIR\Go-cai-R-file.vbs"
  CreateShortCut "$SMPROGRAMS\R-file.lnk" "$INSTDIR\RCloneTree.exe"
  CreateShortCut "$DESKTOP\R-file.lnk" "$INSTDIR\RCloneTree.exe"
  WriteRegStr HKCU "${InstallKey}" "DisplayName" "R-file"
  WriteRegStr HKCU "${InstallKey}" "DisplayVersion" "0.3.10"
  WriteRegStr HKCU "${InstallKey}" "InstallLocation" "$INSTDIR"
  WriteRegStr HKCU "${InstallKey}" "DisplayIcon" "$INSTDIR\RCloneTree.exe,0"
  WriteRegStr HKCU "${InstallKey}" "UninstallString" '$\"$INSTDIR\Uninstall.exe$\"'
  WriteRegDWORD HKCU "${InstallKey}" "NoModify" 1
  WriteRegDWORD HKCU "${InstallKey}" "NoRepair" 1
  ; Windows Compact applies to NTFS. Other file systems can keep the extracted files.
  nsExec::Exec '"$SYSDIR\compact.exe" /C /S:"$INSTDIR" /I /Q /EXE:LZX'
  Pop $0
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
