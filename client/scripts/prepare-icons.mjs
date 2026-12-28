// 从荔剪的 L 形胶片标志生成桌面应用、网页和 MCP 共用的图标。
import { execFileSync } from 'node:child_process';
import { copyFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const client = fileURLToPath(new URL('../', import.meta.url));
const icon = `<svg xmlns="http://www.w3.org/2000/svg" width="1024" height="1024" viewBox="0 0 240 240">
  <rect width="240" height="240" rx="52" fill="#F32F3F"/>
  <g fill="#fff9ec">
    <path d="M42 195V80A42 42 0 0 1 84 38H93V144Z"/>
    <path fill-rule="evenodd" d="M50 202L101 151H168Q198 151 198 176.5T168 202ZM102 169H116V183H102ZM127 169H141V183H127ZM152 169H166V183H152Z"/>
    <path d="M112 66Q112 52 124 59L184 94Q195 100 184 107L124 142Q112 149 112 135Z"/>
  </g>
</svg>`;

const scratch = await mkdtemp(join(tmpdir(), 'lycheecut-icons-'));
try {
  const source = join(scratch, 'lycheecut.svg');
  const output = join(scratch, 'icons');
  await writeFile(source, icon);
  const cli = fileURLToPath(import.meta.resolve('@tauri-apps/cli/tauri.js'));
  execFileSync(process.execPath, [cli, 'icon', source, '--output', output], { cwd: client });
  const desktop = join(client, 'src-tauri/icons');
  for (const name of ['icon.png', 'icon.ico', 'icon.icns']) {
    await copyFile(join(output, name), join(desktop, name));
  }
  await copyFile(join(output, '64x64.png'), join(desktop, 'mcp.png'));
  await copyFile(join(output, '128x128@2x.png'), join(client, 'public/lycheecut.png'));
} finally {
  await rm(scratch, { recursive: true });
}
