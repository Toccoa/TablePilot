Unicode true
RequestExecutionLevel user
!include "MUI2.nsh"
!include "x64.nsh"
!define APP "TablePilot"
!define UNKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\TablePilot"
Name "TablePilot ${VERSION}"
OutFile "../../build/TablePilot-${VERSION}-Windows-x64-Setup.exe"
InstallDir "$LOCALAPPDATA\Programs\TablePilot"
SetCompressor /SOLID lzma
AllowSkipFiles off
VIProductVersion "${VERSION}.0"
VIAddVersionKey "ProductName" "TablePilot"
VIAddVersionKey "FileDescription" "TablePilot Desktop Setup"
VIAddVersionKey "FileVersion" "${VERSION}"
VIAddVersionKey "LegalCopyright" "TablePilot"
!define MUI_ICON "../../build/windows/TablePilot.ico"
!define MUI_UNICON "../../build/windows/TablePilot.ico"
!define MUI_ABORTWARNING
!define MUI_WELCOMEPAGE_TITLE "安装 TablePilot ${VERSION}"
!define MUI_WELCOMEPAGE_TEXT "安装到当前用户的本地程序目录，并添加开始菜单快捷方式。请先关闭正在运行的 TablePilot，处理所有未提交的事务。$\r$\n$\r$\n运行需要 Microsoft Edge WebView2 Runtime。安装程序不会联网下载组件，也不会更改数据库文件。"
!insertmacro MUI_PAGE_WELCOME
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\TablePilot.exe"
!define MUI_FINISHPAGE_RUN_NOTCHECKED
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "SimpChinese"

Function .onInit
 ${IfNot} ${RunningX64}
  MessageBox MB_ICONSTOP "需要支持 x64 的 Windows 系统。"
  Abort
 ${EndIf}
FunctionEnd
Section
 SetShellVarContext current
 SetOutPath "$INSTDIR"
 IfFileExists "$INSTDIR\TablePilot.exe" 0 installReady
 ClearErrors
 FileOpen $0 "$INSTDIR\TablePilot.exe" a
 IfErrors locked
 FileClose $0
 Goto installReady
 locked:
 MessageBox MB_ICONSTOP "当前程序正在运行，或无法写入安装目录。请保存工作并退出 TablePilot 后重试。" /SD IDOK
 SetErrorLevel 2
 Abort
 installReady:
 SetOverwrite on
 File "../../build/windows/TablePilot.exe"
 File "../../LICENSE"
 File "../../THIRD-PARTY-NOTICES.txt"
 WriteUninstaller "$INSTDIR\Uninstall.exe"
 CreateShortcut "$SMPROGRAMS\TablePilot.lnk" "$INSTDIR\TablePilot.exe"
 WriteRegStr HKCU "${UNKEY}" "DisplayName" "TablePilot"
 WriteRegStr HKCU "${UNKEY}" "DisplayVersion" "${VERSION}"
 WriteRegStr HKCU "${UNKEY}" "DisplayIcon" "$INSTDIR\TablePilot.exe"
 WriteRegStr HKCU "${UNKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
 WriteRegDWORD HKCU "${UNKEY}" "NoModify" 1
 WriteRegDWORD HKCU "${UNKEY}" "NoRepair" 1
SectionEnd
Section "Uninstall"
 SetShellVarContext current
 Delete "$INSTDIR\TablePilot.exe"
 IfErrors 0 +3
 MessageBox MB_ICONSTOP "无法移除程序，请关闭 TablePilot 后重试。" /SD IDOK
 Abort
 Delete "$SMPROGRAMS\TablePilot.lnk"
 Delete "$INSTDIR\LICENSE"
 Delete "$INSTDIR\THIRD-PARTY-NOTICES.txt"
 DeleteRegKey HKCU "${UNKEY}"
 Delete "$INSTDIR\Uninstall.exe"
 RMDir "$INSTDIR"
SectionEnd
