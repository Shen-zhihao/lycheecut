// 安装或移除 macOS 用户级 MCP LaunchAgent。服务进程不读取模型配置。
import { execFileSync } from 'node:child_process';
import { homedir } from 'node:os';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';

const label = 'com.likeai.lycheecut.mcp';
const launchAgents = resolve(homedir(), 'Library/LaunchAgents');
const plist = resolve(launchAgents, `${label}.plist`);
const [action = 'install', binaryArgument] = process.argv.slice(2);
if (process.platform !== 'darwin')
  throw Error('该脚本只适用于 macOS。Windows 请使用 scripts/install-mcp-service.ps1。');
if (!['install', 'uninstall'].includes(action))
  throw Error('用法：node scripts/install-mcp-service.mjs [install|uninstall] [可执行文件路径]');

function launchctl(args) {
  try {
    execFileSync('/bin/launchctl', args, { stdio: 'ignore' });
  } catch {
    /* 服务首次安装或已停止时允许幂等执行。 */
  }
}

if (action === 'uninstall') {
  launchctl(['bootout', `gui/${process.getuid?.() ?? ''}`, plist]);
  await rm(plist, { force: true });
  console.log(JSON.stringify({ status: 'removed', label, plist }));
} else {
  const binaryValue = binaryArgument || process.env.LYCHEECUT_BINARY;
  if (!binaryValue) throw Error('安装服务时必须提供 LycheeCut 可执行文件路径。');
  const binary = resolve(binaryValue);
  const content = `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>${label}</string>
  <key>ProgramArguments</key><array><string>${binary}</string><string>--mcp-daemon</string></array>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ProcessType</key><string>Interactive</string>
  <key>StandardOutPath</key><string>${resolve(homedir(), 'Library/Logs/lycheecut-mcp-daemon.log')}</string>
  <key>StandardErrorPath</key><string>${resolve(homedir(), 'Library/Logs/lycheecut-mcp-daemon.error.log')}</string>
</dict></plist>
`;
  await mkdir(dirname(plist), { recursive: true });
  await writeFile(plist, content, { mode: 0o600 });
  launchctl(['bootout', `gui/${process.getuid?.() ?? ''}`, plist]);
  launchctl(['bootstrap', `gui/${process.getuid?.() ?? ''}`, plist]);
  console.log(JSON.stringify({ status: 'installed', label, binary, plist }));
}
