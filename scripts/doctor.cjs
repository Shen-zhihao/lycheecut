'use strict';
const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const { existsSync } = fs;
const path = require('node:path');
const os = require('node:os');
const root = path.resolve(__dirname, '..');
const resources = path.join(root, 'client/build/resources');
const mediaBinary = (name, override) => {
  if (override) return override;
  const local = path.join(resources, 'bin', process.platform === 'win32' ? name + '.exe' : name);
  return existsSync(local) ? local : name;
};
const ffmpeg = mediaBinary('ffmpeg', process.env.LIKEAI_FFMPEG);
const ffprobe = mediaBinary('ffprobe', process.env.LIKEAI_FFPROBE);
const tools = [
  ['Node', process.execPath, ['--version']],
  ['Go', 'go', ['version']],
  ['FFmpeg', ffmpeg, ['-version']],
  ['FFprobe', ffprobe, ['-version']],
  ['Rust', 'rustc', ['--version']],
  ['Cargo', 'cargo', ['--version']],
  ['Docker（仅容器验证需要）', 'docker', ['--version']],
];
for (const [name, executable, args] of tools) {
  const result = spawnSync(executable, args, { encoding: 'utf8', windowsHide: true, timeout: 15000 });
  console.log(`${name}: ${result.status === 0 ? result.stdout.split(/\r?\n/)[0] : '未发现或无法运行'}`);
}
if (process.platform === 'darwin') {
  const protocols = spawnSync(ffprobe, ['-hide_banner', '-protocols'], { encoding: 'utf8', timeout: 10000 });
  const filters = spawnSync(ffmpeg, ['-hide_banner', '-filters'], { encoding: 'utf8', timeout: 10000 });
  const { WHISPER_MODEL, MEDIUM_MODEL } = require(path.join(root, 'packages/renderer/whisper-model.cjs'));
  const supplied = path.join(resources, 'whisper/bin/whisper-cli');
  const recognizer = existsSync(supplied)
    ? supplied
    : path.join(root, 'runtime/toolchain/whisper/v1.9.6', 'darwin-' + process.arch, 'bin/whisper-cli');
  const checkWeights = (model) => {
    const file = path.join(
      os.homedir(),
      'Library/Application Support/com.likeai.lycheecut/speech-models/whisper',
      model.name
    );
    const stat = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!stat) return '未安装（首次转写时按需下载）';
    if (!stat.isFile() || stat.size !== model.bytes) return '文件大小不符，请在组件管理中修复';
    const hash = require('node:crypto').createHash('sha256');
    const buffer = Buffer.alloc(1024 * 1024);
    const fd = fs.openSync(file, 'r');
    try {
      for (;;) {
        const count = fs.readSync(fd, buffer);
        if (!count) break;
        hash.update(buffer.subarray(0, count));
      }
    } finally {
      fs.closeSync(fd);
    }
    return hash.digest('hex') === model.sha256 ? '摘要匹配' : '摘要不符';
  };
  console.log(
    '素材导入（fd）',
    protocols.status === 0 && /^\s*fd\s*$/m.test(protocols.stdout.split('Output:')[0])
      ? '可用'
      : '缺少 fd 输入协议'
  );
  console.log(
    '字幕合成（ASS）',
    filters.status === 0 && /^\s*\S+\s+ass\s+V->V\b/m.test(filters.stdout) ? '可用' : '缺少字幕滤镜'
  );
  console.log(
    '本机 Whisper',
    existsSync(recognizer) ? '已找到转写程序' : '缺少转写程序',
    'small ' + checkWeights(WHISPER_MODEL),
    'medium ' + checkWeights(MEDIUM_MODEL)
  );
  const mlt = path.join(resources, 'mlt');
  const plugins = path.join(mlt, 'lib', existsSync(path.join(mlt, 'lib/mlt-7')) ? 'mlt-7' : 'mlt');
  const modules = spawnSync(path.join(mlt, 'bin/melt'), ['-repository', plugins, '-query'], {
    encoding: 'utf8',
    timeout: 10000,
    env: {
      ...process.env,
      MLT_REPOSITORY: plugins,
      MLT_DATA: path.join(mlt, 'share', path.basename(plugins)),
    },
  });
  console.log(
    'MLT',
    modules.status === 0 &&
      ['avformat', 'xml', 'rbpitch', 'volume'].every((name) => modules.stdout.includes('- ' + name + '\n'))
      ? '核心模块已载入'
      : '未能加载全部核心模块'
  );
}
try {
  const renderer = path.join(root, 'packages/renderer');
  const core = path.dirname(require.resolve('playwright-core/package.json', { paths: [renderer] }));
  const descriptor = JSON.parse(fs.readFileSync(path.join(core, 'browsers.json'), 'utf8')).browsers.find(
    (item) => item.name === 'chromium-headless-shell'
  );
  if (!descriptor) throw new Error('当前 Playwright 没有 Headless Shell 描述');
  const manifestFile =
    process.env.LIKEAI_RESOURCE_MANIFEST || path.join(root, 'client/build/resources/resource-manifest.json');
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
    console.log(
      `Headless Shell（资源清单 ${engine.browserVersion}）: ${engine.delivery === 'on-demand' ? '已配置按需下载，可在组件管理中校验' : existsSync(executable) ? '文件已准备' : '文件缺失，请重新准备资源'}`
    );
  } else {
    const systemCache =
      process.platform === 'win32'
        ? path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData/Local'), 'ms-playwright')
        : process.platform === 'darwin'
          ? path.join(os.homedir(), 'Library/Caches/ms-playwright')
          : path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), '.cache'), 'ms-playwright');
    const caches =
      process.env.PLAYWRIGHT_BROWSERS_PATH === '0'
        ? [path.join(core, '.local-browsers')]
        : process.env.PLAYWRIGHT_BROWSERS_PATH
          ? [path.resolve(process.env.PLAYWRIGHT_BROWSERS_PATH)]
          : [path.join(root, 'runtime/toolchain/browsers'), systemCache];
    const findShell = (folder, depth = 0) => {
      if (depth > 3 || !existsSync(folder)) return false;
      return fs
        .readdirSync(folder, { withFileTypes: true })
        .some((entry) =>
          entry.isFile()
            ? /^(?:chrome-headless-shell|headless_shell)(?:\.exe)?$/.test(entry.name)
            : entry.isDirectory() && findShell(path.join(folder, entry.name), depth + 1)
        );
    };
    const found = caches.some((cache) =>
      findShell(path.join(cache, `chromium_headless_shell-${descriptor.revision}`))
    );
    console.log(
      `Headless Shell ${descriptor.browserVersion}: ${found ? '文件已准备' : '未安装；执行 pnpm --dir packages/renderer run browsers:install'}`
    );
  }
} catch (error) {
  console.log(`渲染依赖: ${error.message}；必要时先执行 pnpm install --frozen-lockfile`);
}
console.log('以上仅为本机工具检查，不代表桌面打包、真实接口或跨平台验证通过。');
