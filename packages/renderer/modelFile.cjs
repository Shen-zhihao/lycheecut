// 离线检查和显式下载共用文件校验。校验通过后才原子替换，失败只删除本次临时文件。
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { hashFile } = require('./media-cache.cjs');
function regular(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('storage');
  return stat;
}

async function status(file, spec, signal) {
  const stat = regular(file);
  if (!stat) return 'missing';
  return stat.size === spec.bytes && (await hashFile(file, signal)) === spec.sha256 ? 'ready' : 'damaged';
}
async function ensureModelFile(folder, spec, signal, report) {
  const file = path.join(folder, spec.name);
  signal?.throwIfAborted();
  if ((await status(file, spec, signal)) === 'ready') return file;
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  const temporary = file + '.' + crypto.randomUUID() + '.part';
  const timeout = AbortSignal.timeout(15 * 60 * 1000);
  const stop = signal ? AbortSignal.any([signal, timeout]) : timeout;
  report({ stage: 'download-model', percent: 0 });
  const handle = await fs.promises.open(temporary, 'wx', 0o600);
  try {
    const hash = crypto.createHash('sha256');
    let received = 0,
      percent = 0;
    try {
      const response = await fetch(spec.url, { signal: stop });
      if (
        response.status !== 200 ||
        !response.body ||
        (response.headers.has('content-length') &&
          Number(response.headers.get('content-length')) !== spec.bytes)
      ) {
        await response.body?.cancel();
        throw Error('download');
      }
      for await (const chunk of response.body) {
        stop.throwIfAborted();
        received += chunk.byteLength;
        if (received > spec.bytes) throw Error('integrity');
        hash.update(chunk);
        await handle.writeFile(chunk);
        const progress = Math.floor((received / spec.bytes) * 100);
        if (progress > percent && progress < 100) {
          percent = progress;
          report({ stage: 'download-model', percent });
        }
      }
    } finally {
      await handle.close();
    }
    stop.throwIfAborted();
    if (received !== spec.bytes || hash.digest('hex') !== spec.sha256) throw Error('integrity');
    regular(file);
    fs.renameSync(temporary, file);
    report({ stage: 'download-model', percent: 100 });
    return file;
  } catch (error) {
    signal?.throwIfAborted();
    if (['ENOSPC', 'EACCES', 'EROFS', 'EPERM'].includes(error.code) || error.message === 'storage')
      throw Error('storage');
    throw Error(error.message === 'integrity' ? 'integrity' : 'download');
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}

module.exports = { regular, status, ensureModelFile };
