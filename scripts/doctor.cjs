'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { existsSync } = fs;
const path = require('node:path');
const os = require('node:os');
const root = path.resolve(__dirname, '..');
const tools = [
  ['Node', process.execPath, ['--version']],
  ['Go', 'go', ['version']],
  ['FFmpeg', process.env.LIKEAI_FFMPEG || 'ffmpeg', ['-version']],
  ['FFprobe', process.env.LIKEAI_FFPROBE || 'ffprobe', ['-version']],
  ['Rust', 'rustc', ['--version']],
  ['Cargo', 'cargo', ['--version']],
  ['Docker（仅容器验证需要）', 'docker', ['--version']]
];
for (const [name, executable, args] of tools) {
  const result = spawnSync(executable, args, { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  console.log(`${name}: ${result.status === 0 ? result.stdout.split(/\r?\n/)[0] : '未发现或无法运行'}`);
}
try {
  const renderer = path.join(root, 'packages/renderer');
  const core = path.dirname(require.resolve('playwright-core/package.json', { paths: [renderer] }));
  const descriptor = JSON.parse(fs.readFileSync(path.join(core, 'browsers.json'), 'utf8')).browsers.find(item => item.name === 'chromium-headless-shell');
  if (!descriptor) throw new Error('当前 Playwright 没有 Headless Shell 描述');
  const manifestFile = process.env.LIKEAI_RESOURCE_MANIFEST || path.join(root, 'client/build/resources/resource-manifest.json');
  if (existsSync(manifestFile)) {
    const manifest = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    const engine = manifest.render_engine;
    if (!engine || engine.name !== descriptor.name || String(engine.revision) !== String(descriptor.revision))
      throw new Error('已准备的资源清单不是当前锁定的 Headless Shell，请重新准备资源');
    const resources = path.resolve(path.dirname(manifestFile));
    const executable = path.resolve(resources, engine.executable);
    const relative = path.relative(resources, executable);
    if (!relative || relative === '..' || relative.startsWith('..' + path.sep) || path.isAbsolute(relative))
      throw new Error('资源清单的浏览器路径越界');
    console.log(`Headless Shell（资源清单 ${engine.browserVersion}）: ${existsSync(executable) ? '文件已准备' : '文件缺失，请重新准备资源'}`);
  } else {
    const systemCache = process.platform === 'win32' ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local'), 'ms-playwright')
      : process.platform === 'darwin' ? path.join(os.homedir(), 'Library/Caches/ms-playwright')
        : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'ms-playwright');
    const caches = process.env.PLAYWRIGHT_BROWSERS_PATH === '0' ? [path.join(core, '.local-browsers')]
      : process.env.PLAYWRIGHT_BROWSERS_PATH ? [path.resolve(process.env.PLAYWRIGHT_BROWSERS_PATH)]
        : [path.join(root, 'runtime/toolchain/browsers'), systemCache];
    const findShell = (folder, depth = 0) => {
      if (depth > 3 || !existsSync(folder)) return false;
      return fs.readdirSync(folder, { withFileTypes: true }).some(entry =>
        entry.isFile() ? /^(?:chrome-headless-shell|headless_shell)(?:\.exe)?$/.test(entry.name)
          : entry.isDirectory() && findShell(path.join(folder, entry.name), depth + 1));
    };
    const found = caches.some(cache => findShell(path.join(cache, `chromium_headless_shell-${descriptor.revision}`)));
    console.log(`Headless Shell ${descriptor.browserVersion}: ${found ? '文件已准备' : '未安装；执行 pnpm --dir packages/renderer run browsers:install'}`);
  }
} catch (error) { console.log(`渲染依赖: ${error.message}；必要时先执行 pnpm install --frozen-lockfile`); }
console.log('以上仅为本机工具检查，不代表桌面打包、真实接口或跨平台验证通过。');
