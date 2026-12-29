; LycheeCut installer additions; called by the pinned Tauri template in installer.nsi.
!include nsDialogs.nsh
!include LogicLib.nsh

!define LYCHEECUT_INSTALLER_DIR "${__FILEDIR__}"

Var LycheeCutNodeReady
Var LycheeCutNodeMode
Var LycheeCutNodeSource
Var LycheeCutNodeDialog
Var LycheeCutNodeAutomatic
Var LycheeCutNodeManual
Var LycheeCutNodePathField
Var LycheeCutNodeBrowse
Var LycheeCutNodeStatus
Var LycheeCutNodeCommand
Var LycheeCutNodeResult
Var LycheeCutNodeOutput
Var LycheeCutExistingDir
Var LycheeCutConfigRoot
Var LycheeCutWorkspaceRoot
Var LycheeCutCacheRoot
Var LycheeCutConfigDialog
Var LycheeCutConfigField
Var LycheeCutWorkspaceField
Var LycheeCutCacheField
Var LycheeCutConfigBrowse
Var LycheeCutWorkspaceBrowse
Var LycheeCutCacheBrowse
Var LycheeCutMcpEnabled
Var LycheeCutMcpEdit
Var LycheeCutMcpScript
Var LycheeCutMcpHistory

Function LycheeCutInitUpgrade
  ; Reuse only a LycheeCut installation registered to the current user.
  ; Do not run any uninstall command taken from a user-writable registry key.
  ReadRegStr $0 HKCU "${UNINSTKEY}" "DisplayName"
  ReadRegStr $1 HKCU "${UNINSTKEY}" "Publisher"
  ${If} $0 == "${PRODUCTNAME}"
  ${AndIf} $1 == "${MANUFACTURER}"
    ReadRegStr $LycheeCutExistingDir HKCU "${MANUPRODUCTKEY}" ""
    ${If} $LycheeCutExistingDir != ""
      StrCpy $INSTDIR $LycheeCutExistingDir
    ${EndIf}
    ReadRegStr $0 HKCU "${UNINSTKEY}" "DisplayVersion"
    ${If} $0 != ""
      nsis_tauri_utils::SemverCompare "${VERSION}" $0
      Pop $1
      ${If} $1 = -1
        IfSilent +2 0
          MessageBox MB_ICONSTOP "已安装更新版本，请使用相同或更新版本的安装包。"
        SetErrorLevel 1
        Abort
      ${EndIf}
    ${EndIf}
  ${EndIf}
FunctionEnd

Function LycheeCutDirectoryPage
  Call SkipIfPassive
  ${If} $LycheeCutExistingDir != ""
    StrCpy $INSTDIR $LycheeCutExistingDir
    Abort
  ${EndIf}
FunctionEnd


Function LycheeCutPathsPage
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "选择工程与 MCP 权限" "安装时设置数据位置，首次启动可继续调整工作目录。"
  nsDialogs::Create 1018
  Pop $LycheeCutConfigDialog
  ${If} $LycheeCutConfigDialog == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 18u "工程目录保存工程文件和素材副本，缓存目录可放在高速磁盘。"
  Pop $0
  ${NSD_CreateLabel} 0 22u 24% 13u "工程目录"
  Pop $0
  ${NSD_CreateDirRequest} 27% 20u 58% 13u "$LycheeCutWorkspaceRoot"
  Pop $LycheeCutWorkspaceField
  ${NSD_CreateBrowseButton} 87% 20u 13% 13u "浏览…"
  Pop $LycheeCutWorkspaceBrowse
  ${NSD_OnClick} $LycheeCutWorkspaceBrowse LycheeCutBrowseWorkspace
  ${NSD_CreateLabel} 0 43u 24% 13u "缓存目录"
  Pop $0
  ${NSD_CreateDirRequest} 27% 41u 58% 13u "$LycheeCutCacheRoot"
  Pop $LycheeCutCacheField
  ${NSD_CreateBrowseButton} 87% 41u 13% 13u "浏览…"
  Pop $LycheeCutCacheBrowse
  ${NSD_OnClick} $LycheeCutCacheBrowse LycheeCutBrowseCache
  ${NSD_CreateLabel} 0 64u 24% 13u "配置目录"
  Pop $0
  ${NSD_CreateDirRequest} 27% 62u 58% 13u "$LycheeCutConfigRoot"
  Pop $LycheeCutConfigField
  ${NSD_CreateBrowseButton} 87% 62u 13% 13u "浏览…"
  Pop $LycheeCutConfigBrowse
  ${NSD_OnClick} $LycheeCutConfigBrowse LycheeCutBrowseConfig
  ${NSD_CreateLabel} 0 85u 100% 20u "配置目录保存工程索引、模型配置和 MCP 安装偏好。路径只写入本应用的安装设置。"
  Pop $0
  ${NSD_CreateCheckBox} 0 111u 100% 13u "启用本机 MCP 连接"
  Pop $LycheeCutMcpEnabled
  ${NSD_Check} $LycheeCutMcpEnabled
  ${NSD_CreateCheckBox} 0 130u 100% 13u "允许 Agent 读取和写入工程"
  Pop $LycheeCutMcpEdit
  ${NSD_Check} $LycheeCutMcpEdit
  ${NSD_CreateCheckBox} 0 149u 100% 13u "允许读取字幕正文和历史操作回执"
  Pop $LycheeCutMcpScript
  ${NSD_Check} $LycheeCutMcpScript
  ${NSD_CreateCheckBox} 0 168u 100% 13u "允许核对历史导出和操作状态"
  Pop $LycheeCutMcpHistory
  ${NSD_Check} $LycheeCutMcpHistory
  nsDialogs::Show
FunctionEnd

Function LycheeCutBrowseWorkspace
  Pop $0
  nsDialogs::SelectFolderDialog "选择工程目录" "$LycheeCutWorkspaceRoot"
  Pop $0
  ${If} $0 != error
    StrCpy $LycheeCutWorkspaceRoot $0
    ${NSD_SetText} $LycheeCutWorkspaceField "$0"
  ${EndIf}
FunctionEnd

Function LycheeCutBrowseCache
  Pop $0
  nsDialogs::SelectFolderDialog "选择缓存目录" "$LycheeCutCacheRoot"
  Pop $0
  ${If} $0 != error
    StrCpy $LycheeCutCacheRoot $0
    ${NSD_SetText} $LycheeCutCacheField "$0"
  ${EndIf}
FunctionEnd

Function LycheeCutBrowseConfig
  Pop $0
  nsDialogs::SelectFolderDialog "选择配置目录" "$LycheeCutConfigRoot"
  Pop $0
  ${If} $0 != error
    StrCpy $LycheeCutConfigRoot $0
    ${NSD_SetText} $LycheeCutConfigField "$0"
  ${EndIf}
FunctionEnd

Function LycheeCutPathsPageLeave
  ${NSD_GetText} $LycheeCutWorkspaceField $LycheeCutWorkspaceRoot
  ${NSD_GetText} $LycheeCutCacheField $LycheeCutCacheRoot
  ${NSD_GetText} $LycheeCutConfigField $LycheeCutConfigRoot
  ${If} $LycheeCutWorkspaceRoot == ""
  ${OrIf} $LycheeCutCacheRoot == ""
  ${OrIf} $LycheeCutConfigRoot == ""
    MessageBox MB_ICONEXCLAMATION "工程、缓存和配置目录都必须填写。"
    Abort
  ${EndIf}
  CreateDirectory "$LycheeCutWorkspaceRoot"
  CreateDirectory "$LycheeCutCacheRoot"
  CreateDirectory "$LycheeCutConfigRoot"
  ${NSD_GetState} $LycheeCutMcpEnabled $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $LycheeCutMcpEnabled 1
  ${Else}
    StrCpy $LycheeCutMcpEnabled 0
  ${EndIf}
  ${NSD_GetState} $LycheeCutMcpEdit $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $LycheeCutMcpEdit 1
  ${Else}
    StrCpy $LycheeCutMcpEdit 0
  ${EndIf}
  ${NSD_GetState} $LycheeCutMcpScript $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $LycheeCutMcpScript 1
  ${Else}
    StrCpy $LycheeCutMcpScript 0
  ${EndIf}
  ${NSD_GetState} $LycheeCutMcpHistory $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $LycheeCutMcpHistory 1
  ${Else}
    StrCpy $LycheeCutMcpHistory 0
  ${EndIf}
FunctionEnd

Function LycheeCutWriteInstallSettings
  CreateDirectory "$INSTDIR\resources"
  FileOpen $0 "$INSTDIR\resources\install-settings.ini" w
  FileWriteUTF16LE /BOM $0 "schema_version=1$\r$\n"
  FileWriteUTF16LE $0 "workspace_root=$LycheeCutWorkspaceRoot$\r$\n"
  FileWriteUTF16LE $0 "cache_root=$LycheeCutCacheRoot$\r$\n"
  FileWriteUTF16LE $0 "config_root=$LycheeCutConfigRoot$\r$\n"
  FileWriteUTF16LE $0 "mcp_enabled=$LycheeCutMcpEnabled$\r$\n"
  FileWriteUTF16LE $0 "mcp_edit=$LycheeCutMcpEdit$\r$\n"
  FileWriteUTF16LE $0 "mcp_script=$LycheeCutMcpScript$\r$\n"
  FileWriteUTF16LE $0 "mcp_history=$LycheeCutMcpHistory$\r$\n"
  FileClose $0
FunctionEnd

Function LycheeCutNodePage
  ${If} $PassiveMode = 1
    Abort
  ${EndIf}
  !insertmacro MUI_HEADER_TEXT "准备视频运行组件" "安装程序会直接覆盖升级并保留应用数据，无需先卸载。"
  nsDialogs::Create 1018
  Pop $LycheeCutNodeDialog
  ${If} $LycheeCutNodeDialog == error
    Abort
  ${EndIf}
  ${NSD_CreateLabel} 0 0 100% 26u "视频预览和导出需要专用 Node 运行组件。只供本应用使用，不修改系统 Node 或 PATH。"
  Pop $0
  ${NSD_CreateRadioButton} 0 33u 100% 12u "自动准备（推荐）：复用匹配版本，否则联网下载"
  Pop $LycheeCutNodeAutomatic
  ${NSD_OnClick} $LycheeCutNodeAutomatic LycheeCutNodeModeClicked
  ${NSD_CreateRadioButton} 0 54u 100% 12u "从本机导入 Node 24.22.2（Windows x64 官方版）"
  Pop $LycheeCutNodeManual
  ${NSD_OnClick} $LycheeCutNodeManual LycheeCutNodeModeClicked
  ${NSD_CreateDirRequest} 12u 73u 77% 13u "$LycheeCutNodeSource"
  Pop $LycheeCutNodePathField
  ${NSD_CreateBrowseButton} 82% 73u 18% 13u "浏览…"
  Pop $LycheeCutNodeBrowse
  ${NSD_OnClick} $LycheeCutNodeBrowse LycheeCutBrowseNode
  ${NSD_CreateLabel} 0 99u 100% 25u "点击下一步后准备组件。下载失败可留在本页重试，或改为本地导入；准备成功前不会覆盖原有应用。"
  Pop $LycheeCutNodeStatus
  ${If} $LycheeCutNodeMode == "manual"
    ${NSD_Check} $LycheeCutNodeManual
  ${Else}
    ${NSD_Check} $LycheeCutNodeAutomatic
  ${EndIf}
  Call LycheeCutNodeModeChanged
  nsDialogs::Show
FunctionEnd

Function LycheeCutNodeModeClicked
  Pop $0
  Call LycheeCutNodeModeChanged
FunctionEnd

Function LycheeCutNodeModeChanged
  ${NSD_GetState} $LycheeCutNodeManual $0
  ${If} $0 == ${BST_CHECKED}
    StrCpy $LycheeCutNodeMode "manual"
    EnableWindow $LycheeCutNodePathField 1
    EnableWindow $LycheeCutNodeBrowse 1
  ${Else}
    StrCpy $LycheeCutNodeMode "auto"
    EnableWindow $LycheeCutNodePathField 0
    EnableWindow $LycheeCutNodeBrowse 0
  ${EndIf}
FunctionEnd

Function LycheeCutBrowseNode
  Pop $0
  nsDialogs::SelectFolderDialog "选择包含 node.exe 的目录" "$LycheeCutNodeSource"
  Pop $0
  ${If} $0 != error
    StrCpy $LycheeCutNodeSource $0
    ${NSD_SetText} $LycheeCutNodePathField "$0"
  ${EndIf}
FunctionEnd

Function LycheeCutNodePageLeave
  ${NSD_GetText} $LycheeCutNodePathField $LycheeCutNodeSource
  ${If} $LycheeCutNodeMode == "manual"
    ${StrLoc} $0 $LycheeCutNodeSource '$\"' ">"
    ${If} $LycheeCutNodeSource == ""
    ${OrIf} $0 != ""
      MessageBox MB_ICONEXCLAMATION "请选择有效的 Node 目录，路径中不能含双引号。"
      Abort
    ${EndIf}
    ; Avoid a trailing backslash escaping the command line's closing quote.
    StrCpy $0 $LycheeCutNodeSource 1 -1
    ${If} $0 == "\"
      StrCpy $LycheeCutNodeSource "$LycheeCutNodeSource."
    ${EndIf}
  ${EndIf}
  ${NSD_SetText} $LycheeCutNodeStatus "正在校验或下载 Node 运行组件，请稍候…"
  GetDlgItem $0 $HWNDPARENT 1
  EnableWindow $0 0
  StrCpy $LycheeCutNodeReady 0
  Call LycheeCutPrepareNode
  GetDlgItem $0 $HWNDPARENT 1
  EnableWindow $0 1
  ${If} $LycheeCutNodeReady != 1
    ${NSD_SetText} $LycheeCutNodeStatus "组件准备失败。请检查网络，或选择匹配版本的本地 Node 目录后重试。原有应用尚未被覆盖。"
    MessageBox MB_ICONEXCLAMATION "Node 运行组件准备失败。本地导入需要官方 Node 24.22.2 Windows x64。请检查网络或重新选择目录；也可使用完整离线安装包。"
    Abort
  ${EndIf}
FunctionEnd

Function LycheeCutPrepareNode
  ${If} $LycheeCutNodeReady = 1
    Return
  ${EndIf}
  InitPluginsDir
  File "/oname=$PLUGINSDIR\prepare-node.ps1" "${LYCHEECUT_INSTALLER_DIR}\prepare-node.ps1"
  File "/oname=$PLUGINSDIR\node-runtime.json" "${LYCHEECUT_INSTALLER_DIR}\node-runtime.json"
  !if /FileExists "${LYCHEECUT_INSTALLER_DIR}\..\build\resources\bin\node.exe"
    File "/oname=$PLUGINSDIR\bundled-node.exe" "${LYCHEECUT_INSTALLER_DIR}\..\build\resources\bin\node.exe"
  !endif
  StrCpy $LycheeCutNodeCommand '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\prepare-node.ps1" -PrepareOnly -Destination "$INSTDIR\resources\bin\node.exe" -Prepared "$PLUGINSDIR\lycheecut-node-prepared\node.exe"'
  ${If} $LycheeCutNodeMode == "manual"
    StrCpy $LycheeCutNodeCommand '$LycheeCutNodeCommand -Source "$LycheeCutNodeSource"'
  ${Else}
    !if /FileExists "${LYCHEECUT_INSTALLER_DIR}\..\build\resources\bin\node.exe"
      StrCpy $LycheeCutNodeCommand '$LycheeCutNodeCommand -Source "$PLUGINSDIR\bundled-node.exe"'
    !endif
  ${EndIf}
  DetailPrint "正在准备并校验 Node 运行组件…"
  nsExec::ExecToStack /TIMEOUT=300000 $LycheeCutNodeCommand
  Pop $LycheeCutNodeResult
  Pop $LycheeCutNodeOutput
  ${If} $LycheeCutNodeResult == 0
  ${AndIf} ${FileExists} "$PLUGINSDIR\lycheecut-node-prepared\node.exe"
    StrCpy $LycheeCutNodeReady 1
    DetailPrint "Node 运行组件已准备完成。"
  ${Else}
    StrCpy $LycheeCutNodeReady 0
    DetailPrint "Node 组件准备失败，请检查网络或选择匹配的本地运行文件。"
  ${EndIf}
FunctionEnd

Function LycheeCutInstallNode
  ; The prepare step already completed before any application files are replaced.
  ; This final step only revalidates/copies the private file; it never downloads.
  nsExec::ExecToStack /TIMEOUT=120000 '"$SYSDIR\WindowsPowerShell\v1.0\powershell.exe" -NoLogo -NoProfile -NonInteractive -ExecutionPolicy Bypass -File "$PLUGINSDIR\prepare-node.ps1" -Destination "$INSTDIR\resources\bin\node.exe" -Prepared "$PLUGINSDIR\lycheecut-node-prepared\node.exe"'
  Pop $LycheeCutNodeResult
  Pop $LycheeCutNodeOutput
  ${If} $LycheeCutNodeResult != 0
    SetErrorLevel 1
    Abort "无法写入 Node 运行组件，请关闭正在运行的 ${PRODUCTNAME} 后重新运行安装包。"
  ${EndIf}
FunctionEnd

!macro NSIS_HOOK_POSTINSTALL
  Call LycheeCutWriteInstallSettings
!macroend
