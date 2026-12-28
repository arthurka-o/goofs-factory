Unicode true
RequestExecutionLevel user
Name "Goofs Factory Beta"
OutFile "${OUTPUT}"
Function .onInit
  StrCpy $INSTDIR "$LOCALAPPDATA\Programs\Goofs Factory Beta"
FunctionEnd
SetCompressor /SOLID lzma
SetCompressorDictSize 32
; Rune swaps the executable's entire parent directory. Keep the uninstaller outside it.
!ifdef EMBEDDED_RESOURCES
  !define APPDIR "$INSTDIR\app"
!else
  !define APPDIR "$INSTDIR"
!endif
!include "MUI2.nsh"

!define MUI_ICON "..\assets\icons\goofs-factory.ico"
!define MUI_UNICON "${MUI_ICON}"
!insertmacro MUI_PAGE_INSTFILES
!define MUI_FINISHPAGE_RUN "${APPDIR}\goofs-factory.exe"
!insertmacro MUI_PAGE_FINISH
!insertmacro MUI_UNPAGE_CONFIRM
!insertmacro MUI_UNPAGE_INSTFILES
!insertmacro MUI_LANGUAGE "English"

!define APPKEY "Software\Microsoft\Windows\CurrentVersion\Uninstall\GoofsFactoryBeta"

Section
  SetOutPath "${APPDIR}"
  File "${PACKAGE}\goofs-factory.exe"
!ifndef EMBEDDED_RESOURCES
  SetOutPath "$INSTDIR\resources"
  File /r "${PACKAGE}\resources\*"
  SetOutPath "$INSTDIR"
!endif
  WriteUninstaller "$INSTDIR\Uninstall.exe"
  CreateShortcut "$SMPROGRAMS\Goofs Factory Beta.lnk" "${APPDIR}\goofs-factory.exe"
  WriteRegStr HKCU "${APPKEY}" "DisplayName" "Goofs Factory Beta"
  WriteRegStr HKCU "${APPKEY}" "UninstallString" '"$INSTDIR\Uninstall.exe"'
  WriteRegStr HKCU "${APPKEY}" "DisplayIcon" "${APPDIR}\goofs-factory.exe"
  WriteRegDWORD HKCU "${APPKEY}" "NoModify" 1
  WriteRegDWORD HKCU "${APPKEY}" "NoRepair" 1
SectionEnd

Section "Uninstall"
  StrCmp $INSTDIR "$LOCALAPPDATA\Programs\Goofs Factory Beta" +2
  Abort
  Delete "$SMPROGRAMS\Goofs Factory Beta.lnk"
  Delete "${APPDIR}\goofs-factory.exe"
!ifdef EMBEDDED_RESOURCES
  RMDir "${APPDIR}"
!else
  RMDir /r "$INSTDIR\resources"
!endif
  Delete "$INSTDIR\Uninstall.exe"
  RMDir "$INSTDIR"
  DeleteRegKey HKCU "${APPKEY}"
SectionEnd
