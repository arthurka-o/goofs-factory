Unicode true
RequestExecutionLevel user
Name "Goofs Factory Beta"
OutFile "${OUTPUT}"
Function .onInit
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Goofs Factory Beta"
FunctionEnd
SetCompressor /SOLID lzma
SetCompressorDictSize 32
!include "MUI2.nsh"

!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "$INSTDIR\goofs-factory.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!define APPKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\GoofsFactoryBeta"

Section
  SetOutPath "$INSTDIR"
  File "${PACKAGE}/goofs-factory.exe"
  SetOutPath "$INSTDIR\resources"
  File /r "${PACKAGE}/resources/*"
  SetOutPath "$INSTDIR"
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Goofs Factory Beta.lnk" "$INSTDIR\goofs-factory.exe"
  WriteRegStr HKCU "${APPKEY}" "DisplayName" "Goofs Factory Beta"
  WriteRegStr HKCU "${APPKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${APPKEY}" "DisplayIcon" "$INSTDIR\goofs-factory.exe"
  WriteRegDWORD HKCU "${APPKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${APPKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\Goofs Factory Beta" +2
  Abort
  Delete "$SMPROGRAMS\Goofs Factory Beta.lnk"
  Delete "$INSTDIR\goofs-factory.exe"
  RMDir /r "$INSTDIR\resources"
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${APPKEY}"
SectionEnd