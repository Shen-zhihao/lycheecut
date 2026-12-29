// 仅处理应用清单列出的可选组件，下载和解包均在托管目录内完成。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { execFileSync } = require('node:child_process');

const ids = ['chromium', 'mono', 'emoji'];
const marker = '.lycheecut-component';
function components(manifest) {
  if (!Array.isArray(manifest.optional_components) || manifest.optional_components.length !== ids.length)
    throw Error('manifest');
  return ids.map((id) => {
    const item = manifest.optional_components.find((row) => row.id === id);
    if (
      !item ||
      !/^[a-f0-9]{64}$/.test(item.sha256) ||
      !Number.isSafeInteger(item.downloadBytes) ||
      item.downloadBytes <= 0 ||
      !Array.isArray(item.files) ||
      !item.files.length ||
      item.files.some(
        (file) =>
          !file.path.split('/').every((part) => part && !part.startsWith('.') && !/[\\:\0]/.test(part)) ||
          !Number.isSafeInteger(file.bytes) ||
          file.bytes < 0 ||
          !/^[0-9a-f]{64}$/.test(file.sha256)
      )
    )
      throw Error('manifest');
    return item;
  });
}
function rootDirectory() {
  const root = process.env.LYCHEECUT_COMPONENT_DIR;
  if (!root || !path.isAbsolute(root)) throw Error('storage');
  fs.mkdirSync(root, { recursive: true, mode: 0o700 });
  if (fs.realpathSync(root) !== root || !fs.lstatSync(root).isDirectory()) throw Error('storage');
  return root;
}
function digest(file) {
  const hash = crypto.createHash('sha256');
  const buffer = Buffer.alloc(1024 * 1024);
  const fd = fs.openSync(file, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW);
  try {
    for (;;) {
      const read = fs.readSync(fd, buffer);
      if (!read) break;
      hash.update(buffer.subarray(0, read));
    }
  } finally {
    fs.closeSync(fd);
  }
  return hash.digest('hex');
}
function matches(file, entry) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  return stat?.isFile() && stat.size === entry.bytes && digest(file) === entry.sha256;
}
function validTree(dir, entry) {
  const pending = new Map(entry.files.map((file) => [file.path, file]));
  function inspect(folder) {
    for (const child of fs.readdirSync(folder, { withFileTypes: true })) {
      const file = path.join(folder, child.name);
      if (child.isDirectory()) {
        if (!inspect(file)) return false;
        continue;
      }
      if (!child.isFile()) return false;
      const relative = path.relative(dir, file);
      if (relative === marker) continue;
      const expected = pending.get(relative);
      if (!expected || !matches(file, expected)) return false;
      if (relative.endsWith('/chrome-headless-shell') && !(fs.statSync(file).mode & 0o111)) return false;
      pending.delete(relative);
    }
    return true;
  }
  return inspect(dir) && !pending.size;
}

function status(root, item) {
  const dir = path.join(root, item.id);
  const info = fs.lstatSync(dir, { throwIfNoEntry: false });
  if (!info) return 'missing';
  const stamp = path.join(dir, marker);
  if (
    !info.isDirectory() ||
    !fs.lstatSync(stamp, { throwIfNoEntry: false })?.isFile() ||
    fs.statSync(stamp).size > 128
  )
    throw Error('storage');
  const saved = fs.readFileSync(stamp, 'utf8');
  if (!saved.startsWith('lycheecut:' + item.id + ':')) throw Error('storage');
  if (saved !== 'lycheecut:' + item.id + ':' + item.sha256) return 'update';
  return validTree(dir, item) ? 'ready' : 'damaged';
}
function download(item, file) {
  for (const address of item.urls) {
    const url = new URL(address);
    if (
      url.protocol !== 'https:' ||
      !['cdn.playwright.dev', 'registry.npmmirror.com', 'raw.githubusercontent.com'].includes(url.hostname)
    )
      throw Error('manifest');
    try {
      execFileSync(
        '/usr/bin/curl',
        [
          '--disable',
          '--fail',
          '--silent',
          '--location',
          '--proto',
          '=https',
          '--proto-redir',
          '=https',
          '--connect-timeout',
          '15',
          '--max-time',
          '420',
          '--max-filesize',
          String(item.downloadBytes),
          '--output',
          file,
          address,
        ],
        { timeout: 425000, stdio: 'ignore' }
      );
      if (matches(file, { bytes: item.downloadBytes, sha256: item.sha256 })) return;
    } catch (error) {
      if (error.status === 23) throw Error('storage');
    }
    fs.rmSync(file, { force: true });
  }
  throw Error('download');
}
function install(root, item, fetchFile = download) {
  const state = status(root, item);
  if (state === 'ready') return;
  const work = fs.mkdtempSync(path.join(root, '.install-'));
  const dest = path.join(root, item.id);
  const data = path.join(work, 'data');
  const previous = path.join(work, 'previous');
  try {
    fs.mkdirSync(data, { mode: 0o700 });
    const file = path.join(work, 'download');
    fetchFile(item, file);
    if (!matches(file, { bytes: item.downloadBytes, sha256: item.sha256 })) throw Error('download');
    if (item.id === 'chromium') {
      execFileSync('/usr/bin/ditto', ['-x', '-k', file, data], { timeout: 90000, stdio: 'ignore' });
    } else fs.renameSync(file, path.join(data, item.files[0].path));
    if (!validTree(data, item)) throw Error('integrity');
    fs.writeFileSync(path.join(data, marker), 'lycheecut:' + item.id + ':' + item.sha256, {
      flag: 'wx',
      mode: 0o600,
    });
    if (state !== 'missing') fs.renameSync(dest, previous);
    try {
      fs.renameSync(data, dest);
    } catch (error) {
      if (state !== 'missing') fs.renameSync(previous, dest);
      throw error;
    }
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}
function run(manifest, action, id, preview, fetchFile) {
  const entries = components(manifest);
  const root = rootDirectory();
  if (action === 'prepare') {
    if (!/^[a-z][a-z0-9-]{1,63}$/.test(id) || !['preview', 'export'].includes(preview))
      throw Error('manifest');
    for (const item of entries)
      if (item.id === 'chromium' ? preview === 'export' : item.usedBy.includes(id))
        install(root, item, fetchFile);
    return [];
  }
  if (action !== 'list') {
    const item = entries.find((row) => row.id === id);
    if (!item) throw Error('manifest');
    if (action === 'install') install(root, item, fetchFile);
    else if (action === 'remove') {
      if (status(root, item) !== 'missing') fs.rmSync(path.join(root, id), { recursive: true });
    } else throw Error('manifest');
  }
  return entries.map((item) => ({
    id: item.id,
    version: item.version,
    downloadBytes: item.downloadBytes,
    bytes: item.files.reduce((sum, file) => sum + file.bytes, 0),
    state: status(root, item),
  }));
}

function fontFile(name) {
  if (!process.env.LYCHEECUT_COMPONENT_DIR) return;
  const id =
    name === 'NotoSansMonoCJKsc-Variable.ttf' ? 'mono' : name === 'NotoColorEmoji.ttf' ? 'emoji' : null;
  if (id) return path.join(rootDirectory(), id, name);
}
function browserExecutable(manifest) {
  const entry = components(manifest).find((row) => row.id === 'chromium');
  const root = rootDirectory();
  const executable = entry.files.find((file) => file.path === manifest.render_engine.executable);
  if (!executable || executable.sha256 !== manifest.render_engine.sha256 || status(root, entry) !== 'ready')
    throw Error('模板引擎未就绪，请在组件管理中检查或修复。');
  return path.join(root, entry.id, executable.path);
}
if (require.main === module) {
  try {
    const manifest = JSON.parse(
      fs.readFileSync(path.join(__dirname, '../../resource-manifest.json'), 'utf8')
    );
    const [action, id, preview] = process.argv.slice(2);
    process.stdout.write(JSON.stringify(run(manifest, action, id, preview)));
  } catch (error) {
    process.exitCode = error.message === 'download' ? 2 : error.message === 'integrity' ? 3 : 1;
  }
}
module.exports = { run, browserExecutable, fontFile };
