# 注册或移除 Windows 用户登录时启动的 MCP 后台任务。
[CmdletBinding()]
param(
  [ValidateSet('install', 'uninstall')]
  [string]$Action = 'install',
  [string]$Binary = ''
)

$TaskName = 'LycheeCut MCP Background'
if ($Action -eq 'uninstall') {
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Write-Output (@{ status = 'removed'; task = $TaskName } | ConvertTo-Json -Compress)
  exit 0
}

if ([string]::IsNullOrWhiteSpace($Binary)) {
  throw '请传入 LycheeCut 可执行文件路径。'
}
if (-not (Test-Path -LiteralPath $Binary -PathType Leaf)) {
  throw 'LycheeCut 可执行文件不存在。'
}
$ActionObject = New-ScheduledTaskAction -Execute $Binary -Argument '--mcp-daemon'
$Trigger = New-ScheduledTaskTrigger -AtLogOn
$Principal = New-ScheduledTaskPrincipal -UserId $env:USERNAME -LogonType InteractiveToken -RunLevel Limited
$Settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Days 3650) -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
Register-ScheduledTask -TaskName $TaskName -Action $ActionObject -Trigger $Trigger -Principal $Principal -Settings $Settings -Force | Out-Null
Write-Output (@{ status = 'installed'; task = $TaskName; binary = $Binary } | ConvertTo-Json -Compress)
