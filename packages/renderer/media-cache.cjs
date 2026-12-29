/** 仅缓存可再生成的本地媒体；源文件、工程、上传授权永不写入此索引。 */
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { cacheRoot } = require('./media-encoding.cjs');
const { directoryBytes } = require('./resources.cjs');
const pause = (ms, signal) =>
  new Promise((resolve, reject) => {
    if (signal?.aborted) return reject(signal.reason);
    const end = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    const abort = () => {
      end();
      reject(signal.reason);
    };
    const timer = setTimeout(() => {
      end();
      resolve();
    }, ms);
    signal?.addEventListener('abort', abort, { once: true });
  });
function plain(directory) {
  const resolved = path.resolve(directory);
  for (let p = resolved; ; p = path.dirname(p)) {
    if (fs.existsSync(p) && fs.lstatSync(p).isSymbolicLink()) throw Error('媒体缓存不能经过符号链接');
    if (path.dirname(p) === p) break;
  }
  return resolved;
}
function alive(pid) {
  if (!Number.isInteger(pid) || pid < 1) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e.code !== 'ESRCH';
  }
}
async function hashFile(file, signal) {
  const hash = crypto.createHash('sha256');
  for await (const bytes of fs.createReadStream(file)) {
    signal?.throwIfAborted();
    hash.update(bytes);
  }
  return hash.digest('hex');
}
function keyFor(value) {
  return crypto.createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
function release(file) {
  try {
    fs.unlinkSync(file);
  } catch (e) {
    if (e.code !== 'ENOENT') throw e;
  }
}
async function lock(file, signal, { waitMs = 20 * 60e3, report = () => {} } = {}) {
  const start = Date.now();
  let notified = false;
  while (true) {
    signal?.throwIfAborted();
    try {
      const fd = fs.openSync(file, 'wx', 0o600);
      fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, created: Date.now() }));
      fs.closeSync(fd);
      return () => release(file);
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
    let data;
    try {
      data = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {}
    if (data && !alive(data.pid)) {
      release(file);
      continue;
    }
    if (!data) {
      let stamp;
      try {
        stamp = fs.statSync(file);
      } catch (e) {
        if (e.code === 'ENOENT') continue;
        throw e;
      }
      if (Date.now() - stamp.mtimeMs > 60000) {
        release(file);
        continue;
      }
    }
    if (Date.now() - start >= waitMs) throw Error('已有媒体任务仍在处理，请稍后重试');
    if (!notified) {
      report({ stage: 'waiting-media' });
      notified = true;
    }
    await pause(120, signal);
  }
}
function liveLeases(folder) {
  if (!fs.existsSync(folder)) return false;
  let live = false;
  for (const name of fs.readdirSync(folder)) {
    if (!/^\d+-[a-f0-9-]+\.lease$/.test(name)) continue;
    const file = path.join(folder, name);
    plain(file);
    const pid = Number(name.split('-')[0]);
    if (alive(pid)) live = true;
    else release(file);
  }
  return live;
}
function lease(entry) {
  const folder = path.join(entry, 'leases');
  fs.mkdirSync(folder, { recursive: true });
  plain(folder);
  const file = path.join(folder, process.pid + '-' + crypto.randomUUID() + '.lease');
  fs.writeFileSync(file, '', { flag: 'wx', mode: 0o600 });
  return () => release(file);
}
function limit() {
  const n = Number(process.env.LIKEAI_CACHE_MAX_BYTES || 16 * 1024 ** 3);
  if (!Number.isSafeInteger(n) || n <= 0) throw Error('媒体缓存限额无效');
  return n;
}
function prune(root, needed = 0, exclude, max = limit()) {
  plain(root);
  let total = 0;
  const entries = [];
  for (const dir of fs.readdirSync(root, { withFileTypes: true })) {
    if (!dir.isDirectory() || !/^entry-[a-f0-9]{64}$/.test(dir.name)) continue;
    const folder = path.join(root, dir.name);
    plain(folder);
    const bytes = directoryBytes(folder);
    total += bytes;
    let used = 0;
    try {
      used = JSON.parse(fs.readFileSync(path.join(folder, 'manifest.json'), 'utf8')).last_used || 0;
    } catch {}
    entries.push({ folder, bytes, used, name: dir.name });
  }
  const disk = () => {
    const s = fs.statfsSync(root, { bigint: true });
    return Number(s.bavail * s.bsize);
  };
  for (const item of entries.sort((a, b) => a.used - b.used)) {
    if (total + needed <= max && disk() >= needed + 64 * 1024 ** 2) break;
    if (item.name === exclude || liveLeases(path.join(item.folder, 'leases'))) continue;
    const gate = path.join(root, item.name + '.lock');
    let fd;
    try {
      fd = fs.openSync(gate, 'wx', 0o600);
    } catch {
      continue;
    }
    try {
      if (!liveLeases(path.join(item.folder, 'leases'))) {
        plain(item.folder);
        directoryBytes(item.folder);
        try {
          fs.rmSync(item.folder, { recursive: true, maxRetries: 2, retryDelay: 25 });
          total -= item.bytes;
        } catch (e) {
          if (!['EBUSY', 'EPERM', 'EACCES'].includes(e.code)) throw e;
        }
      }
    } finally {
      fs.closeSync(fd);
      release(gate);
    }
  }
  if (total + needed > max || disk() < needed + 64 * 1024 ** 2)
    throw Error('媒体缓存或磁盘空间不足，已保留工程与原始素材');
}
// 预览窗口的回收只在独立目录内进行，素材代理仍沿用原有缓存策略。
const previewRoot = (workDir) => path.join(cacheRoot(workDir), 'preview-windows');
const previewFilename = 'window.ts';
function previewFileStat(file) {
  const stat = fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
  return stat?.isFile() && stat.nlink === 1n ? stat : null;
}
function previewStamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs].join('/');
}
function matchingPreview(file, manifest) {
  const stat = previewFileStat(file);
  return (
    stat &&
    stat.size > 0n &&
    stat.size % 188n === 0n &&
    Number(stat.size) === manifest.bytes &&
    typeof manifest.sha256 === 'string' &&
    /^[a-f0-9]{64}$/.test(manifest.sha256) &&
    manifest.stamp === previewStamp(stat)
  );
}
function hasPreviewWindow(workDir, identity) {
  try {
    const key = keyFor(identity);
    const entry = plain(path.join(previewRoot(workDir), 'entry-' + key));
    const manifest = path.join(entry, 'manifest.json');
    if (!previewFileStat(manifest)) return false;
    const data = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    return (
      data.schema_version === 1 &&
      data.identity === key &&
      matchingPreview(path.join(entry, previewFilename), data)
    );
  } catch {
    return false;
  }
}
async function cachedMedia({
  identity,
  workDir,
  signal,
  report = () => {},
  produce,
  validate,
  expectedBytes = 100000000,
  previewWindow = false,
}) {
  const root = plain(previewWindow ? previewRoot(workDir) : cacheRoot(workDir));
  fs.mkdirSync(root, { recursive: true, ...(previewWindow && { mode: 0o700 }) });
  const filename = previewWindow ? previewFilename : 'output.mp4';
  const max = previewWindow ? Math.min(limit(), 256 * 1024 ** 2) : undefined;
  const key = keyFor(identity),
    name = 'entry-' + key,
    entry = path.join(root, name),
    manifest = path.join(entry, 'manifest.json');
  const gate = path.join(root, name + '.lock');
  const unlock = await lock(previewWindow ? plain(gate) : gate, signal, {
    report,
    ...(previewWindow && { waitMs: 500 }),
  });
  let tmp;
  let releaseQuota;
  try {
    if (fs.existsSync(entry)) {
      plain(entry);
      plain(manifest);
      let m;
      try {
        if (!previewWindow || previewFileStat(manifest)) m = JSON.parse(fs.readFileSync(manifest, 'utf8'));
      } catch {}
      const file = path.join(entry, filename);
      if (
        m?.schema_version === 1 &&
        m.identity === key &&
        (!previewWindow || matchingPreview(file, m)) &&
        fs.existsSync(file) &&
        !fs.lstatSync(file).isSymbolicLink() &&
        fs.statSync(file).size === m.bytes &&
        (await hashFile(file, signal)) === m.sha256
      ) {
        let info;
        try {
          info = await validate(file, m.info);
        } catch (e) {
          if (signal?.aborted) throw e;
        }
        if (info) {
          const cleanup = lease(entry);
          m.last_used = Date.now();
          try {
            fs.writeFileSync(manifest, JSON.stringify(m), { mode: 0o600 });
          } catch {}
          report({ stage: 'cache-hit' });
          return { file, ...info, cacheHit: true, diagnostics: m.diagnostics, cleanup };
        }
      }
      if (liveLeases(path.join(entry, 'leases'))) throw Error('正在使用的缓存已变化，请等待当前任务结束');
      directoryBytes(entry);
      fs.rmSync(entry, { recursive: true });
    }
    // 仅清理由本模块创建且所属进程已退出的未完成目录。
    for (const d of fs.readdirSync(root, { withFileTypes: true })) {
      const match = d.name.match(/^partial-(\d+)-[a-f0-9-]+$/);
      if (d.isDirectory() && match && !alive(Number(match[1]))) {
        const stale = plain(path.join(root, d.name));
        directoryBytes(stale);
        fs.rmSync(stale, { recursive: true });
      }
    }
    prune(root, expectedBytes, name, max);
    tmp = path.join(root, 'partial-' + process.pid + '-' + crypto.randomUUID());
    fs.mkdirSync(tmp, { mode: 0o700 });
    const file = path.join(tmp, filename),
      meta = await produce(file, tmp);
    signal?.throwIfAborted();
    const info = await validate(file, meta?.info),
      bytes = fs.statSync(file).size,
      sha256 = await hashFile(file, signal);
    for (const name of fs.readdirSync(tmp)) {
      if (name === filename) continue;
      const extra = plain(path.join(tmp, name));
      if (path.dirname(extra) !== tmp) throw Error('缓存临时路径越界');
      if (fs.statSync(extra).isDirectory()) directoryBytes(extra);
      fs.rmSync(extra, { recursive: true, force: true });
    }
    if (previewWindow) {
      if (bytes + 4096 > max) throw Error('预览分段超出缓存容量。');
      releaseQuota = await lock(plain(path.join(root, 'capacity.lock')), signal, { waitMs: 500 });
      signal?.throwIfAborted();
    }
    if (previewWindow || bytes + 4096 > expectedBytes) prune(root, bytes + 4096, name, max);
    fs.writeFileSync(
      path.join(tmp, 'manifest.json'),
      JSON.stringify({
        schema_version: 1,
        identity: key,
        bytes,
        sha256,
        info,
        diagnostics: meta?.diagnostics,
        ...(previewWindow && { stamp: previewStamp(fs.statSync(file, { bigint: true })) }),
        last_used: Date.now(),
      }),
      { flag: 'wx', mode: 0o600 }
    );
    fs.renameSync(tmp, entry);
    tmp = null;
    const cleanup = lease(entry);
    return {
      file: path.join(entry, filename),
      ...info,
      cacheHit: false,
      diagnostics: meta?.diagnostics,
      cleanup,
    };
  } finally {
    releaseQuota?.();
    if (tmp && fs.existsSync(tmp)) {
      plain(tmp);
      directoryBytes(tmp);
      fs.rmSync(tmp, { recursive: true });
    }
    unlock();
  }
}
async function heavyLease(workDir, signal, report, exportSlot) {
  if (exportSlot !== undefined && exportSlot !== 0 && exportSlot !== 1) throw Error('后台导出槽位无效。');
  const root = plain(cacheRoot(workDir));
  fs.mkdirSync(root, { recursive: true });
  const name = exportSlot === undefined ? 'heavy.lock' : 'heavy-export-' + exportSlot + '.lock';
  return lock(path.join(root, name), signal, { waitMs: 2 * 3600e3, report });
}
async function readCachedMedia({
  identity,
  workDir,
  signal,
  validate,
  report = () => {},
  previewWindow = false,
}) {
  const root = plain(previewWindow ? previewRoot(workDir) : cacheRoot(workDir)),
    key = keyFor(identity),
    entry = path.join(root, 'entry-' + key),
    gate = path.join(root, 'entry-' + key + '.lock');
  if (!fs.existsSync(entry)) return null;
  let fd;
  try {
    fd = fs.openSync(gate, 'wx', 0o600);
  } catch (e) {
    if (e.code === 'EEXIST') return null;
    throw e;
  }
  try {
    plain(entry);
    const manifest = plain(path.join(entry, 'manifest.json')),
      file = plain(path.join(entry, previewWindow ? previewFilename : 'output.mp4'));
    if (previewWindow && !previewFileStat(manifest)) return null;
    const m = JSON.parse(fs.readFileSync(manifest, 'utf8'));
    if (
      m.schema_version !== 1 ||
      m.identity !== key ||
      (previewWindow && !matchingPreview(file, m)) ||
      fs.statSync(file).size !== m.bytes ||
      (await hashFile(file, signal)) !== m.sha256
    )
      return null;
    const info = await validate(file, m.info),
      cleanup = lease(entry);
    m.last_used = Date.now();
    try {
      fs.writeFileSync(manifest, JSON.stringify(m));
    } catch {}
    report({ stage: 'cache-hit' });
    return { file, ...info, diagnostics: m.diagnostics, cacheHit: true, cleanup };
  } catch (e) {
    if (signal?.aborted) throw e;
    return null;
  } finally {
    fs.closeSync(fd);
    release(gate);
  }
}
module.exports = {
  hashFile,
  keyFor,
  cachedMedia,
  readCachedMedia,
  hasPreviewWindow,
  heavyLease,
  prune,
  plain,
};
