// 语音模型与渲染缓存分开管理。桌面首次转写和组件管理使用同一份校验清单。
'use strict';
const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const { hashFile, plain } = require('./media-cache.cjs');
const source =
  'https://huggingface.co/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1/';
const WHISPER_MODEL = {
  name: 'ggml-small-q5_1.bin',
  url: source + 'ggml-small-q5_1.bin?download=true',
  bytes: 190085487,
  sha256: 'ae85e4a935d7a567bd102fe55afc16bb595bdb618e11b2fc7591bc08120411bb',
};
const MEDIUM_MODEL = {
  name: 'ggml-medium-q5_0.bin',
  url: source + 'ggml-medium-q5_0.bin?download=true',
  bytes: 539212467,
  sha256: '19fea4b380c3a618ec4723c3eef2eb785ffba0d0538cf43f8f235e7b3b34220f',
};
const models = new Map([
  ['whisper-small', WHISPER_MODEL],
  ['whisper-medium', MEDIUM_MODEL],
]);
const preference = 'preferred-model';
function location(cache) {
  if (!cache || !path.isAbsolute(cache)) throw Error('storage');
  return plain(path.join(cache, 'whisper'));
}
function regular(file) {
  const stat = fs.lstatSync(file, { throwIfNoEntry: false });
  if (stat && (!stat.isFile() || stat.nlink !== 1)) throw Error('storage');
  return stat;
}
function selectedModel(cache) {
  const file = path.join(location(cache), preference);
  const stat = regular(file);
  if (!stat) return 'whisper-small';
  if (stat.size > 32) throw Error('storage');
  const choice = fs.readFileSync(file, 'utf8');
  if (!models.has(choice)) throw Error('storage');
  return choice;
}
function selectModel(cache, id) {
  const folder = location(cache);
  const file = path.join(folder, preference);
  if (!models.has(id)) throw Error('manifest');
  fs.mkdirSync(folder, { recursive: true, mode: 0o700 });
  regular(file);
  const temporary = file + '.' + crypto.randomUUID() + '.part';
  try {
    fs.writeFileSync(temporary, id, { flag: 'wx', mode: 0o600 });
    fs.renameSync(temporary, file);
  } finally {
    fs.rmSync(temporary, { force: true });
  }
}
async function status(file, spec, signal) {
  const stat = regular(file);
  if (!stat) return 'missing';
  return stat.size === spec.bytes && (await hashFile(file, signal)) === spec.sha256 ? 'ready' : 'damaged';
}
async function ensureWhisperModel(cache, signal, report = () => {}, id = selectedModel(cache)) {
  const spec = models.get(id);
  if (!spec) throw Error('manifest');
  const folder = location(cache);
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
async function manageWhisper(cache, action, id, report) {
  const folder = location(cache);
  if (action !== 'list') {
    const spec = models.get(id);
    if (!spec) throw Error('manifest');
    const file = path.join(folder, spec.name);
    if (action === 'remove') {
      const exists = regular(file);
      if (selectedModel(cache) === id) {
        const other = id === 'whisper-small' ? 'whisper-medium' : 'whisper-small';
        const alternative = models.get(other);
        selectModel(
          cache,
          (await status(path.join(folder, alternative.name), alternative)) === 'ready'
            ? other
            : 'whisper-small'
        );
      }
      if (exists) fs.unlinkSync(file);
    } else if (action === 'install') {
      await ensureWhisperModel(cache, undefined, report, id);
    } else if (action === 'select') selectModel(cache, id);
    else throw Error('manifest');
  }
  const choice = selectedModel(cache);
  const rows = [];
  for (const [key, spec] of models) {
    const state = await status(path.join(folder, spec.name), spec);
    rows.push({
      id: key,
      state,
      selected: key === choice,
      version: spec.name.endsWith('q5_1.bin') ? 'Q5_1' : 'Q5_0',
      bytes: spec.bytes,
      downloadBytes: spec.bytes,
    });
  }
  return rows;
}
module.exports = { WHISPER_MODEL, MEDIUM_MODEL, ensureWhisperModel, manageWhisper, selectedModel };
if (require.main === module) {
  const [action, id] = process.argv.slice(2);
  manageWhisper(process.env.LYCHEECUT_SPEECH_DIR, action, id, ({ percent }) =>
    process.stdout.write(String(percent) + '\n')
  )
    .then((items) => process.stdout.write(JSON.stringify(items)))
    .catch((error) => {
      process.exitCode = error.message === 'download' ? 2 : error.message === 'integrity' ? 3 : 1;
    });
}
