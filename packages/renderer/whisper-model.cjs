// 桌面端首次本地转写只下载固定的多语种模型，不传递素材和会话信息。
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { hashFile, plain } = require('./media-cache.cjs');

const WHISPER_MODEL = {
  name: 'ggml-small-q5_1.bin',
  url: 'https://huggingface.co/ggerganov/whisper.cpp/resolve/main/ggml-small-q5_1.bin?download=true',
  bytes: 190085487,
  sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
};

async function ensureWhisperModel(cache, signal, report) {
  const { name, url, bytes, sha256 } = WHISPER_MODEL;
  let temporary;
  try {
    if (!cache || !path.isAbsolute(cache)) throw Error('missing cache');
    const directory = plain(path.join(cache, 'whisper'));
    const model = plain(path.join(directory, name));
    const stat = fs.lstatSync(model, { throwIfNoEntry: false });
    if (stat?.isFile() && stat.size === bytes && await hashFile(model, signal) === sha256) return model;

    fs.mkdirSync(directory, { recursive: true });
    const timeout = AbortSignal.timeout(10 * 60 * 1000);
    const downloadSignal = signal ? AbortSignal.any([signal, timeout]) : timeout;
    report({ stage: 'download-model', percent: 0 });
    const response = await fetch(url, { signal: downloadSignal });
    if (response.status !== 200 || !response.body) {
      await response.body?.cancel();
      throw Error('download failed');
    }
    const file = path.join(directory, name + '.' + crypto.randomUUID() + '.part');
    const handle = await fs.promises.open(file, 'wx', 0o600);
    temporary = file;
    const hash = crypto.createHash('sha256');
    let received = 0;
    let percent = 0;
    try {
      for await (const chunk of response.body) {
        downloadSignal.throwIfAborted();
        received += chunk.byteLength;
        if (received > bytes) throw Error('invalid size');
        hash.update(chunk);
        await handle.writeFile(chunk);
        const progress = Math.floor(received / bytes * 100);
        if (progress > percent && progress < 100) {
          percent = progress;
          report({ stage: 'download-model', percent });
        }
      }
    } finally {
      await handle.close();
    }
    downloadSignal.throwIfAborted();
    if (received !== bytes || hash.digest('hex') !== sha256) throw Error('invalid model');
    fs.renameSync(temporary, model);
    temporary = undefined;
    return model;
  } catch (error) {
    signal?.throwIfAborted();
    if (['ENOSPC', 'EACCES', 'EROFS', 'EPERM'].includes(error.code)) {
      throw Error('无法保存本地转写模型，请检查工作目录权限和磁盘空间后重试。');
    }
    throw Error('本地转写模型下载或校验失败，请联网后重新点击“本地转写”。');
  } finally {
    if (temporary) fs.rmSync(temporary, { force: true });
  }
}

module.exports = { WHISPER_MODEL, ensureWhisperModel };
