import { prepareMlt } from './prepare-mlt.mjs';
import { machoArchitectures } from './native-architecture.mjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import typescript from 'typescript';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const build = path.join(root, 'client/build');
const destination = path.join(build, 'resources');
const requireRenderer = createRequire(path.join(root, 'packages/renderer/package.json'));

function run(exe, args, env = process.env) {
  const result = spawnSync(exe, args, { cwd: root, env, stdio: 'inherit', windowsHide: true });
  if (result.error || result.status !== 0)
    throw new Error(
      `资源准备失败：${path.basename(exe)} ${args.join(' ')} (${result.error?.message || result.status})`
    );
}
function executable(name, override) {
  if (override) return fs.realpathSync(override);
  const names = process.platform === 'win32' ? [name + '.exe'] : [name];
  for (const folder of (process.env.PATH || '').split(path.delimiter)) {
    for (const base of names) {
      const candidate = path.join(folder, base);
      if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) return fs.realpathSync(candidate);
    }
  }
  throw new Error(`构建机未找到 ${name}；请通过 LIKEAI_${name.toUpperCase()} 指定完整路径。`);
}
function copyTree(source, target) {
  const stat = fs.lstatSync(source);
  if (stat.isSymbolicLink()) throw new Error(`资源中不允许链接：${source}`);
  if (stat.isDirectory()) {
    fs.mkdirSync(target, { recursive: true });
    for (const name of fs.readdirSync(source)) {
      if (name === '.cache' || name === '.DS_Store' || name === '.links' || name === 'debug.log') continue;
      copyTree(path.join(source, name), path.join(target, name));
    }
  } else if (stat.isFile()) {
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.copyFileSync(source, target);
  } else throw new Error(`资源中不允许特殊文件：${source}`);
}
function assertX64(file) {
  if (process.platform === 'darwin') {
    if (!machoArchitectures(fs.readFileSync(file)).includes(process.arch))
      throw Error('Mac运行资源架构不匹配：' + path.basename(file));
    return;
  }
  if (process.platform !== 'win32') return;
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(64);
    fs.readSync(fd, header, 0, 64, 0);
    if (header.toString('ascii', 0, 2) !== 'MZ') throw new Error(`不是 Windows 可执行文件：${file}`);
    const pe = Buffer.alloc(6);
    fs.readSync(fd, pe, 0, 6, header.readUInt32LE(60));
    if (pe.toString('ascii', 0, 4) !== 'PE\0\0' || pe.readUInt16LE(4) !== 0x8664)
      throw new Error(`需要 Windows x64 运行资源：${file}`);
  } finally {
    fs.closeSync(fd);
  }
}
function copyNotice(source, target, required = true) {
  if (!fs.existsSync(source)) {
    if (required) throw new Error(`缺少运行资源许可证：${source}`);
    return;
  }
  copyTree(source, target);
}
export function copyEditingSkills(root, staging) {
  copyTree(
    path.join(root, 'scripts/editingIntegration.mjs'),
    path.join(staging, 'scripts/editingIntegration.mjs')
  );
  const commonFiles = [
    'SKILL.md',
    'package.json',
    'references/capabilities.json',
    'references/headless.json',
  ];
  const skills = [
    ['talking-fine-cut', commonFiles],
    ['video-review', commonFiles],
    ['drama-trailer-montage', [...commonFiles, 'references/rules.md']],
  ];
  for (const [skill, files] of skills) {
    for (const file of files) {
      copyTree(path.join(root, 'skills', skill, file), path.join(staging, 'skills', skill, file));
    }
  }
}
function toolVersion(exe) {
  const result = spawnSync(exe, ['-version'], { encoding: 'utf8', windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`无法读取构建资源版本：${path.basename(exe)}`);
  return result.stdout.split(/\r?\n/)[0].trim();
}
function collect(directory, relative = '') {
  const result = [];
  for (const name of fs.readdirSync(directory).sort()) {
    const full = path.join(directory, name);
    const rel = path.posix.join(relative, name);
    const stat = fs.lstatSync(full);
    if (stat.isSymbolicLink()) throw new Error(`资源中不允许链接：${rel}`);
    if (stat.isDirectory()) result.push(...collect(full, rel));
    else if (stat.isFile())
      result.push({
        path: rel,
        bytes: stat.size,
        sha256: crypto.createHash('sha256').update(fs.readFileSync(full)).digest('hex'),
      });
  }
  return result;
}

export async function prepareResources({
  nodeDelivery = process.platform === 'win32' ? 'installer' : 'bundled',
} = {}) {
  if (!['win32', 'darwin'].includes(process.platform) || !['x64', 'arm64'].includes(process.arch))
    throw new Error('仅在对应 Windows/macOS 构建机准备本机架构的资源。');
  if (process.platform === 'win32' && process.arch !== 'x64') throw new Error('Windows 首版只支持 x64。');
  if (Number(process.versions.node.split('.')[0]) !== 24) throw new Error('构建要求 Node 24。');
  const node = executable('node', process.env.LIKEAI_NODE || process.execPath);
  const ffmpeg = executable('ffmpeg', process.env.LIKEAI_FFMPEG);
  const ffprobe = executable('ffprobe', process.env.LIKEAI_FFPROBE);
  for (const file of [node, ffmpeg, ffprobe]) assertX64(file);
  const nodeVersion = spawnSync(node, ['--version'], { encoding: 'utf8', windowsHide: true });
  if (nodeVersion.error || nodeVersion.status !== 0 || !/^v24\./.test(nodeVersion.stdout.trim()))
    throw new Error('随包 Node 必须为可执行的 24.x 版本。');
  if (
    !['installer', 'bundled'].includes(nodeDelivery) ||
    (nodeDelivery === 'installer' && process.platform !== 'win32')
  )
    throw new Error('该平台不支持安装时准备 Node。');
  const nodeHash = crypto.createHash('sha256').update(fs.readFileSync(node)).digest('hex');
  const nodeBytes = fs.statSync(node).size;
  if (process.platform === 'win32') {
    const pinned = JSON.parse(
      fs.readFileSync(path.join(root, 'client/installer/node-runtime.json'), 'utf8').replace(/^\uFEFF/, '')
    );
    if (
      pinned.version !== nodeVersion.stdout.trim().slice(1) ||
      pinned.platform !== process.platform ||
      pinned.arch !== process.arch ||
      pinned.sha256 !== nodeHash ||
      pinned.bytes !== nodeBytes
    )
      throw new Error('构建机 Node 与安装器锁定的官方运行时不一致，请使用 node-runtime.json 指定版本。');
  }
  const playwright = path.dirname(requireRenderer.resolve('playwright/package.json'));
  const core = path.dirname(requireRenderer.resolve('playwright-core/package.json'));
  const wanted = JSON.parse(fs.readFileSync(path.join(root, 'packages/renderer/package.json'))).dependencies
    .playwright;
  if (
    [playwright, core].some(
      (folder) => JSON.parse(fs.readFileSync(path.join(folder, 'package.json'))).version !== wanted
    )
  )
    throw new Error('Playwright 版本不一致，请在仓库根目录执行 pnpm install --frozen-lockfile。');
  const browsers = path.resolve(
    process.env.PLAYWRIGHT_BROWSERS_PATH || path.join(root, 'runtime/toolchain/browsers')
  );
  // Downloads build resources only. No browser, renderer, model or SMS task is started.
  if (!process.argv.includes('--offline'))
    run(process.execPath, [path.join(playwright, 'cli.js'), 'install', '--only-shell', 'chromium'], {
      ...process.env,
      PLAYWRIGHT_BROWSERS_PATH: browsers,
    });
  const descriptors = JSON.parse(fs.readFileSync(path.join(core, 'browsers.json'))).browsers;
  // Keep Playwright's small support tools; only the unused full browser is removed.
  const neededNames = [
    'chromium-headless-shell',
    'ffmpeg',
    ...(process.platform === 'win32' ? ['winldd'] : []),
  ];
  const needed = descriptors.filter((item) => neededNames.includes(item.name));
  if (needed.length !== neededNames.length) throw new Error('Playwright 构建资源描述不完整。');
  const browserDirs = needed.map((item) => ({
    ...item,
    folder: `${item.name.replaceAll('-', '_')}-${item.revision}`,
  }));
  for (const item of browserDirs) {
    if (!fs.existsSync(path.join(browsers, item.folder, 'INSTALLATION_COMPLETE')))
      throw new Error(
        `Chromium 构建资源未准备完整：${item.folder}。联网运行 prepare:resources，或设置 PLAYWRIGHT_BROWSERS_PATH 后使用 --offline。`
      );
  }
  for (const entry of JSON.parse(fs.readFileSync(path.join(root, 'packages/templates/catalog.json')))
    .templates) {
    const manifest = fs.readFileSync(
      path.join(root, 'packages/templates', entry.id, 'manifest.json'),
      'utf8'
    );
    if (/"(?:ai|ai_guide|system_prompt|prompt)"\s*:/.test(manifest))
      throw new Error('公开模板包含私有指导字段，拒绝打包。');
  }
  fs.mkdirSync(build, { recursive: true });
  const staging = fs.mkdtempSync(path.join(build, 'resources-stage-'));
  for (const [name, source] of Object.entries({
    ...(nodeDelivery === 'bundled' ? { node } : {}),
    ffmpeg,
    ffprobe,
  })) {
    const target = path.join(staging, 'bin', name + (process.platform === 'win32' ? '.exe' : ''));
    copyTree(source, target);
    // Tauri replaces these copies when rebuilding an existing macOS development target.
    if (process.platform === 'darwin') fs.chmodSync(target, (fs.statSync(target).mode & 0o777) | 0o200);
  }
  const renderer = path.join(root, 'packages/renderer');
  const coreSource = path.join(root, 'packages/editor-core/src');
  const coreTarget = path.join(staging, 'packages/editor-core/src');
  fs.mkdirSync(coreTarget, { recursive: true });
  copyTree(
    path.join(root, 'packages/editor-core/package.json'),
    path.join(staging, 'packages/editor-core/package.json')
  );
  for (const name of [
    'editCandidates',
    'editReview',
    'multitrack',
    'semanticEdit',
    'speechSelection',
    'timeline',
    'timelineEditing',
    'timelineSpeech',
  ]) {
    const fileName = path.join(coreSource, name + '.ts');
    const { outputText } = typescript.transpileModule(fs.readFileSync(fileName, 'utf8'), {
      fileName,
      compilerOptions: {
        target: typescript.ScriptTarget.ES2022,
        module: typescript.ModuleKind.ESNext,
        rewriteRelativeImportExtensions: true,
      },
    });
    fs.writeFileSync(path.join(coreTarget, name + '.js'), outputText);
  }
  for (const name of fs.readdirSync(renderer)) {
    if (
      (!name.endsWith('.test.cjs') && /\.(cjs|html)$/.test(name)) ||
      name === 'package.json' ||
      name === 'runtime'
    )
      copyTree(path.join(renderer, name), path.join(staging, 'packages/renderer', name));
  }
  copyTree(playwright, path.join(staging, 'packages/renderer/node_modules/playwright'));
  copyTree(core, path.join(staging, 'packages/renderer/node_modules/playwright-core'));
  const templates = path.join(staging, 'packages/templates');
  copyTree(path.join(root, 'packages/templates'), templates);
  if (process.platform === 'darwin') {
    const { sharedFonts } = requireRenderer('./template-install.cjs');
    for (const [id, names] of sharedFonts) {
      for (const name of names) {
        const local = path.join(templates, id, 'assets/fonts', name);
        const shared = path.join(templates, '_shared/fonts', name);
        if (fs.readFileSync(local).equals(fs.readFileSync(shared))) fs.unlinkSync(local);
      }
    }
  }
  for (const item of browserDirs)
    copyTree(path.join(browsers, item.folder), path.join(staging, 'browsers', item.folder));
  const { WINDOWS_BINARIES, whisperPlatformDirectory } = requireRenderer('./transcribe.cjs');
  const { WHISPER_MODEL } = requireRenderer('./whisper-model.cjs');
  const onDemand = process.platform === 'darwin';
  const whisperVersion = path.join(root, 'runtime/toolchain/whisper/v1.9.6');
  const whisperBinName = process.platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli';
  const whisperStaging = path.join(staging, 'whisper');
  const override = process.env.LIKEAI_WHISPER_DIR;
  const source = override || path.join(whisperVersion, whisperPlatformDirectory());
  const platformDir = path.join(source, 'bin');
  const bin = path.join(platformDir, whisperBinName);
  if (!fs.existsSync(bin)) throw new Error(`缺少本地转写组件：${bin}`);
  assertX64(bin);
  if (onDemand) {
    copyTree(platformDir, path.join(whisperStaging, 'bin'));
  } else {
    const model = path.join(override || whisperVersion, 'models', WHISPER_MODEL.name);
    if (!fs.existsSync(model)) throw new Error(`缺少本地转写模型：${model}`);
    if (override) {
      copyTree(source, whisperStaging);
    } else {
      for (const name of WINDOWS_BINARIES) {
        if (!fs.existsSync(path.join(platformDir, name)))
          throw new Error(`Windows 转写组件缺少 ${name}；重新运行 pnpm run whisper:win`);
      }
      copyTree(platformDir, path.join(whisperStaging, 'bin'));
      copyTree(model, path.join(whisperStaging, 'models', WHISPER_MODEL.name));
    }
  }
  copyNotice(
    path.join(override || whisperVersion, 'LICENSE'),
    path.join(staging, 'licenses', 'Whisper.cpp-LICENSE.txt'),
    !override
  );
  const notices = path.join(staging, 'licenses');
  copyNotice(
    path.join(root, 'client/src/shortcuts/LICENSE.OpenReel.txt'),
    path.join(notices, 'OpenReel-MIT-LICENSE.txt')
  );
  copyNotice(
    process.env.LIKEAI_NODE_LICENSE || path.join(path.dirname(node), 'LICENSE'),
    path.join(notices, 'Node-LICENSE.txt')
  );
  copyNotice(
    process.env.LIKEAI_FFMPEG_LICENSE || path.join(path.dirname(ffmpeg), '..', 'LICENSE'),
    path.join(notices, 'FFmpeg-LICENSE.txt')
  );
  copyNotice(
    path.join(path.dirname(ffmpeg), '..', 'README.txt'),
    path.join(notices, 'FFmpeg-BUILD-NOTICE.txt'),
    false
  );
  const mlt = prepareMlt(root, staging);
  if (process.platform === 'darwin') {
    copyEditingSkills(root, staging);
  }
  const files = collect(staging);
  const shell = browserDirs.find((item) => item.name === 'chromium-headless-shell');
  const shellExecutables = files.filter(
    (file) =>
      file.path.startsWith(`browsers/${shell.folder}/`) &&
      /\/(?:chrome-headless-shell|headless_shell)(?:\.exe)?$/.test(file.path)
  );
  if (shellExecutables.length !== 1) throw new Error('未找到唯一的无头渲染器可执行文件。');
  assertX64(path.join(staging, shellExecutables[0].path));
  const shellFile = shellExecutables[0];
  assertX64(path.join(staging, shellFile.path));
  const tools = {};
  for (const [name, source] of Object.entries({ ffmpeg, ffprobe })) {
    const file = files.find(
      (item) => item.path === `bin/${name}${process.platform === 'win32' ? '.exe' : ''}`
    );
    tools[name] = { path: file.path, version: toolVersion(source), sha256: file.sha256 };
  }
  const whisperBinFile = files.find((item) => item.path === `whisper/bin/${whisperBinName}`);
  const whisperModelFile = files.find((item) => item.path === 'whisper/models/' + WHISPER_MODEL.name);
  if (!whisperBinFile || (!onDemand && !whisperModelFile)) throw new Error('安装包中的本地转写资源不完整');
  tools.whisper = {
    path: whisperBinFile.path,
    version: 'whisper.cpp b5907/v1.9.6',
    sha256: whisperBinFile.sha256,
    ...(onDemand
      ? { model_delivery: 'on-demand', model_sha256: WHISPER_MODEL.sha256, model_bytes: WHISPER_MODEL.bytes }
      : { model: whisperModelFile.path, model_sha256: whisperModelFile.sha256 }),
  };
  const renderFiles = files.filter(
    (file) =>
      file.path.startsWith('packages/templates/') ||
      (file.path.startsWith('packages/renderer/') && !file.path.includes('/node_modules/'))
  );
  const renderContentHash = crypto
    .createHash('sha256')
    .update(JSON.stringify(renderFiles.map(({ path, sha256 }) => ({ path, sha256 }))))
    .digest('hex');
  fs.writeFileSync(
    path.join(staging, 'resource-manifest.json'),
    JSON.stringify(
      {
        schema_version: 3,
        platform: process.platform,
        arch: process.arch,
        node: nodeVersion.stdout.trim().slice(1),
        playwright: wanted,
        node_runtime: {
          version: nodeVersion.stdout.trim().slice(1),
          path: `bin/node${process.platform === 'win32' ? '.exe' : ''}`,
          sha256: nodeHash,
          bytes: nodeBytes,
          delivery: nodeDelivery,
        },
        browsers: browserDirs.map(({ name, revision, browserVersion }) => ({
          name,
          revision,
          browserVersion,
        })),
        render_engine: {
          name: shell.name,
          revision: shell.revision,
          browserVersion: shell.browserVersion,
          executable: shellFile.path,
          sha256: shellFile.sha256,
        },
        tools,
        mlt,
        render_content_sha256: renderContentHash,
        files,
      },
      null,
      2
    ) + '\n'
  );
  // Keep previous resources as a rollback copy; never recursively remove a computed path.
  if (fs.existsSync(destination)) {
    if (fs.lstatSync(destination).isSymbolicLink() || fs.realpathSync(destination) !== destination)
      throw new Error('资源目录不能是链接。');
    fs.renameSync(destination, path.join(build, `resources-previous-${crypto.randomUUID()}`));
  }
  fs.renameSync(staging, destination);
  console.log(`已准备 ${process.platform}/${process.arch} 运行资源：${destination}`);
  return destination;
}
if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
  prepareResources().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
