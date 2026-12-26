Option Explicit
Dim sh,fs,src,dst,rc,desktopLink,startLink,uninstallKey,uninstaller
Set sh=CreateObject("WScript.Shell")
Set fs=CreateObject("Scripting.FileSystemObject")
src=fs.BuildPath(fs.GetParentFolderName(WScript.ScriptFullName),"RCloneTree")
dst=sh.ExpandEnvironmentStrings("%LOCALAPPDATA%\Programs\RCloneTree")
uninstaller=dst & "\Go-cai-R-file.vbs"
uninstallKey="HKCU\Software\Microsoft\Windows\CurrentVersion\Uninstall\R-File\"
desktopLink=sh.SpecialFolders("Desktop") & "\R-file.lnk"
startLink=sh.SpecialFolders("Programs") & "\R-file.lnk"

If WScript.Arguments.Named.Exists("uninstall") Then
 UninstallRFile
 WScript.Quit
End If

If WScript.Arguments.Named.Exists("register-only") Then
 If Not fs.FileExists(dst & "\RCloneTree.exe") Then WScript.Quit 1
Else
 If Not fs.FileExists(src & "\RCloneTree.exe") Then
  MsgBox "Extract the whole folder first.",16
  WScript.Quit 1
 End If
 rc=sh.Run("robocopy.exe """ & src & """ """ & dst & """ /E /R:1 /W:1 /COPY:DAT /XJ",0,True)
 If rc>=8 Then
  MsgBox "Close R-file and retry.",16
  WScript.Quit 1
 End If
 If fs.GetDrive(fs.GetDriveName(dst)).FileSystem="NTFS" Then
  sh.Run """%SystemRoot%\System32\compact.exe"" /C /S:""" & dst & """ /I /Q /EXE:LZX",0,True
 End If
End If
fs.CopyFile WScript.ScriptFullName,uninstaller,True
SaveShortcut desktopLink
SaveShortcut startLink
RemoveOwnedShortcut sh.SpecialFolders("Desktop") & "\RClone Manager Tree.lnk"
sh.RegWrite uninstallKey & "DisplayName","R-file","REG_SZ"
sh.RegWrite uninstallKey & "DisplayVersion","0.3.8","REG_SZ"
sh.RegWrite uninstallKey & "InstallLocation",dst,"REG_SZ"
sh.RegWrite uninstallKey & "DisplayIcon",dst & "\RCloneTree.exe,0","REG_SZ"
sh.RegWrite uninstallKey & "UninstallString","""" & sh.ExpandEnvironmentStrings("%SystemRoot%\System32\wscript.exe") & """ """ & uninstaller & """ /uninstall","REG_SZ"
sh.RegWrite uninstallKey & "NoModify",1,"REG_DWORD"
sh.RegWrite uninstallKey & "NoRepair",1,"REG_DWORD"
If WScript.Arguments.Count=0 Then MsgBox "Installed. Open R-file from Start or Desktop.",64

Sub SaveShortcut(linkPath)
 Dim link
 Set link=sh.CreateShortcut(linkPath)
 link.TargetPath=dst & "\RCloneTree.exe"
 link.Arguments=""
 link.WorkingDirectory=dst
 link.IconLocation=dst & "\RCloneTree.exe,0"
 link.Save
End Sub

Sub RemoveOwnedShortcut(linkPath)
 If fs.FileExists(linkPath) Then
  If LCase(sh.CreateShortcut(linkPath).TargetPath)=LCase(dst & "\RCloneTree.exe") Then
   fs.DeleteFile linkPath
  End If
 End If
End Sub

Function ContainsReparsePoint(folder)
 Dim child
 ContainsReparsePoint=True
 If (folder.Attributes And 1024)<>0 Then Exit Function
 For Each child In folder.SubFolders
  If ContainsReparsePoint(child) Then Exit Function
 Next
 ContainsReparsePoint=False
End Function

Sub UninstallRFile()
 Dim process,procPath,removed,ancestor
 If LCase(WScript.ScriptFullName)<>LCase(uninstaller) Or Not fs.FileExists(dst & "\RCloneTree.exe") Then WScript.Quit 1
 If MsgBox("Remove R-file? Your settings and synchronized files will be kept.",36,"R-file")<>6 Then WScript.Quit
 For Each process In GetObject("winmgmts:\\.\root\cimv2").ExecQuery("SELECT ExecutablePath FROM Win32_Process")
  If Not IsNull(process.ExecutablePath) Then
   procPath=LCase(process.ExecutablePath)
   If Left(procPath,Len(dst)+1)=LCase(dst & "\") Then
    MsgBox "Close R-file and the bundled LocalSend or Syncthing processes before uninstalling.",48,"R-file"
    WScript.Quit 1
   End If
  End If
 Next
 Set ancestor=fs.GetFolder(dst)
 Do Until ancestor.IsRootFolder
  If (ancestor.Attributes And 1024)<>0 Then WScript.Quit 1
  Set ancestor=ancestor.ParentFolder
 Loop
 If ContainsReparsePoint(fs.GetFolder(dst)) Then WScript.Quit 1
 On Error Resume Next
 fs.DeleteFolder dst,True
 removed=(Err.Number=0)
 On Error GoTo 0
 If Not removed Then
  MsgBox "R-file could not be removed. Close it and try again.",48,"R-file"
  WScript.Quit 1
 End If
 RemoveOwnedShortcut desktopLink
 RemoveOwnedShortcut startLink
 sh.RegDelete uninstallKey
End Sub
