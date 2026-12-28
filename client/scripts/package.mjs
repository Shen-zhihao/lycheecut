import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { prepareResources } from './prepare-resources.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const client = path.join(root, 'client');
const requireClient = createRequire(path.join(client, 'package.json'));
function run(exe, args, cwd = client) {
  const result = spawnSync(exe, args, { cwd, env: process.env, stdio: 'inherit', windowsHide: true });
  if (result.error || result.status !== 0)
    throw new Error(`构建未完成：${path.basename(exe)} (${result.error?.message || result.status})`);
}
async function main() {
  if (process.platform === 'darwin') return (await import('./package-macos.mjs')).packageMac(root);
  if (process.platform !== 'win32' || process.arch !== 'x64')
    throw new Error('当前交付命令仅支持 Windows x64。macOS 配置保留，须在 Mac 上单独构建。');
  const cargo = process.env.LIKEAI_CARGO || 'cargo';
  if (process.env.LIKEAI_CARGO)
    process.env.PATH = `${path.dirname(path.resolve(cargo))}${path.delimiter}${process.env.PATH || ''}`;
  const probe = spawnSync(cargo, ['--version'], { encoding: 'utf8', windowsHide: true });
  if (probe.error || probe.status !== 0)
    throw new Error(
      '未找到 Rust/Cargo。构建机需安装 Rust MSVC 工具链和 Visual Studio C++ Build Tools（含 Windows SDK），最终用户无需安装。'
    );
  console.log(probe.stdout.trim());
  let cli;
  try {
    cli = requireClient.resolve('@tauri-apps/cli/tauri.js');
  } catch {
    throw new Error('未安装 Tauri 构建依赖，请先在仓库根目录执行 pnpm install --frozen-lockfile。');
  }
  const api = process.env.VITE_API_BASE_URL;
  if (!api)
    throw new Error('正式打包须设置 VITE_API_BASE_URL 为已核实的测试服务 HTTPS 地址（包括代理前缀）。');
  const url = new URL(api);
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash)
    throw new Error('正式服务地址必须是 HTTPS，且不得包含凭据、查询串或片段。');
  if (!fs.existsSync(path.join(root, 'pnpm-lock.yaml')))
    throw new Error('缺少根目录的 pnpm-lock.yaml，请从版本库恢复后执行 pnpm install --frozen-lockfile。');
  const version = JSON.parse(fs.readFileSync(path.join(client, 'package.json'))).version;
  const config = JSON.parse(fs.readFileSync(path.join(client, 'src-tauri/tauri.conf.json')));
  if (version !== config.version || !/^\d+\.\d+\.\d+(?:-[\w.-]+)?$/.test(version))
    throw new Error('客户端版本号与 Tauri 配置不一致。');
  for (const [key, value] of Object.entries({
    productName: config.productName,
    mainBinaryName: config.mainBinaryName,
  })) {
    if (
      typeof value !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(value) ||
      /^(?:CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/i.test(value)
    )
      throw new Error(key + ' 必须使用跨平台兼容的英文文件名（字母、数字、短横线或下划线）。');
  }
  const target = 'x86_64-pc-windows-msvc';
  const targetDir = process.env.CARGO_TARGET_DIR
    ? path.resolve(client, process.env.CARGO_TARGET_DIR)
    : path.join(client, 'src-tauri/target');
  const bundle = path.join(targetDir, target, 'release/bundle/nsis');
  const output = path.join(root, 'releases/client', version, 'windows-x64');
  fs.mkdirSync(output, { recursive: true });
  const label = process.env.LIKEAI_PACKAGE_LABEL || '';
  if (label && !/^[a-z0-9-]{1,30}$/.test(label)) throw Error('安装包标识无效');
  const variants = process.argv.includes('--with-offline-installer')
    ? ['standard', 'offline']
    : [process.argv.includes('--offline-webview2') ? 'offline' : 'standard'];
  for (const variant of variants) {
    await prepareResources({ nodeDelivery: variant === 'offline' ? 'bundled' : 'installer' });
    const mode = variant === 'offline' ? 'offlineInstaller' : 'embedBootstrapper';
    const override = JSON.stringify({
      bundle: { windows: { webviewInstallMode: { type: mode, silent: true } } },
    });
    console.log(`正在构建${variant === 'offline' ? '离线' : '标准'}安装包（WebView2：${mode}）…`);
    // Compilation and NSIS packaging only; the product is never launched.
    run(process.execPath, [cli, 'build', '--target', target, '--bundles', 'nsis', '--config', override]);
    const builtFile = path.join(bundle, `${config.productName}_${version}_x64-setup.exe`);
    if (!fs.existsSync(builtFile)) throw new Error('未找到本版本的 NSIS 安装包，请检查构建输出。');
    const name = `${config.productName}_${version}_windows-x64_${variant === 'offline' ? 'offline_' : ''}setup.exe`;
    const file = path.join(output, label ? name.replace('setup.exe', label + '_setup.exe') : name);
    fs.copyFileSync(builtFile, file);
    fs.copyFileSync(
      path.join(client, 'build/resources/resource-manifest.json'),
      path.join(output, `resource-manifest-${variant}.json`)
    );
    console.log(`安装包已生成：${file}（${(fs.statSync(file).size / 1024 / 1024).toFixed(2)} MiB）`);
  }
  const checksums = [];
  for (const name of fs
    .readdirSync(output)
    .filter((name) => name.endsWith('_setup.exe'))
    .sort()) {
    const sha256 = crypto.createHash('sha256');
    for await (const chunk of fs.createReadStream(path.join(output, name))) sha256.update(chunk);
    checksums.push(`${sha256.digest('hex')}  ${name}`);
  }
  fs.writeFileSync(path.join(output, 'SHA256SUMS.txt'), checksums.join('\n') + '\n');
  console.log('仅完成构建打包；安装和功能由用户人工验证。');
}
main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
