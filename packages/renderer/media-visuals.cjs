// Bounded, cancellable extraction of real media imagery. No template rendering or model calls.
const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const readline = require('node:readline');
const VERSION = 1;
function validate(r) {
  if (
    !r ||
    !['video', 'image', 'audio'].includes(r.kind) ||
    !['thumbnails', 'waveform', 'peak', 'scenes'].includes(r.mode) ||
    !/^[a-f0-9]{64}$/.test(r.hash)
  )
    throw Error('Invalid source');
  if (
    !Number.isFinite(r.start) ||
    !Number.isFinite(r.end) ||
    r.start < 0 ||
    r.end <= r.start ||
    (r.mode !== 'scenes' && r.end - r.start > 3600) ||
    !Number.isInteger(r.count) ||
    r.count < 1 ||
    r.count > (r.mode === 'waveform' ? 512 : 16)
  )
    throw Error('Invalid range');
  if ((r.mode === 'thumbnails' && r.kind === 'audio') || (r.mode === 'waveform' && r.kind === 'image'))
    throw Error('Invalid mode');
  if (
    r.poster !== undefined &&
    (typeof r.poster !== 'boolean' || (r.poster && (r.mode !== 'thumbnails' || r.count !== 1)))
  )
    throw Error('Invalid poster request');
  if (r.stem != null && (!['waveform', 'peak'].includes(r.mode) || !['voice', 'background'].includes(r.stem)))
    throw Error('Invalid audio part');
  if (r.mode === 'peak' && (r.kind === 'image' || r.count !== 1)) throw Error('Invalid peak request');
  if (r.mode === 'scenes') {
    const first = Math.round(r.start * 30),
      last = Math.round(r.end * 30);
    if (
      r.kind !== 'video' ||
      r.count !== 1 ||
      last > 216000 ||
      last - first < 2 ||
      last - first > 108000 ||
      Math.abs(r.start * 30 - first) > 1e-6 ||
      Math.abs(r.end * 30 - last) > 1e-6
    )
      throw Error('Invalid scene request');
  }
  return r;
}
function peaks(buffer, count) {
  const samples = Math.floor(buffer.length / 2);
  if (!samples) throw Error('No decoded audio');
  return Array.from({ length: count }, (_, n) => {
    let peak = 0;
    const start = Math.floor((n * samples) / count),
      end = Math.floor(((n + 1) * samples) / count);
    for (let i = start; i < end; i++) peak = Math.max(peak, Math.abs(buffer.readInt16LE(i * 2)) / 32768);
    return Math.round(peak * 10000) / 10000;
  });
}
function capture(exe, args, signal, limit) {
  return new Promise((resolve, reject) => {
    const child = spawn(exe, args, {
      windowsHide: true,
      signal,
      timeout: 45000,
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    let size = 0;
    const chunks = [];
    child.stdout.on('data', (b) => {
      size += b.length;
      if (size > limit) child.kill();
      else chunks.push(b);
    });
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 && size <= limit ? resolve(Buffer.concat(chunks)) : reject(Error('Media extraction failed'))
    );
  });
}
// 按与成片相同的双声道采样率逐块测量，不能用降采样的单声道缩略图估算增益。
function audioSelection({ path: source, start, end, stem }) {
  const args = ['-ss', String(start), '-t', String(end - start), '-i', source];
  if (!stem) return [...args, '-map', '0:a:0'];
  const graph = [
    '[0:a:0]aresample=48000,aformat=channel_layouts=stereo,atrim=end_sample=' +
      Math.max(1, Math.round((end - start) * 48000)) +
      '[source]',
  ];
  const selected = require('./voiceIsolation.cjs').voiceInput(graph, '[source]', 0, stem);
  return [...args, '-filter_complex', graph.join(';'), '-map', selected];
}
async function samplePeak(exe, request, signal) {
  const child = spawn(
    exe,
    [
      '-nostdin',
      '-v',
      'error',
      '-protocol_whitelist',
      'file,pipe',
      '-threads',
      '1',
      ...audioSelection(request),
      '-vn',
      '-ac',
      '2',
      '-ar',
      '48000',
      '-f',
      'f32le',
      'pipe:1',
    ],
    { stdio: ['ignore', 'pipe', 'ignore'], windowsHide: true, signal, timeout: 45000 }
  );
  let level = 0,
    bytes = 0,
    rest = Buffer.alloc(0);
  child.stdout.on('data', (chunk) => {
    bytes += chunk.length;
    const pcm = rest.length ? Buffer.concat([rest, chunk]) : chunk;
    let i = 0;
    for (; i + 4 <= pcm.length; i += 4) level = Math.max(level, Math.abs(pcm.readFloatLE(i)));
    rest = pcm.subarray(i);
  });
  await new Promise((resolve, reject) => {
    child.once('error', reject);
    child.once('close', (code) =>
      code === 0 && bytes > 0 && !rest.length && Number.isFinite(level)
        ? resolve()
        : reject(Error('无法测量选段峰值。'))
    );
  });
  return level;
}
// 保留入点前的解码参考帧供 fps 对齐。在裁好的半开区间内比较画面，不让选段外的变化成为剪点。
async function sceneFrames(exe, { path: source, start, end }, signal) {
  const first = Math.round(start * 30),
    count = Math.round(end * 30) - first;
  const graph = [
    'fps=30:start_time=0',
    'trim=end_frame=' + count,
    'scale=160:90:flags=area',
    'format=rgb24',
    'scdet',
    'metadata=mode=print:key=lavfi.scd.score:file=-',
  ];
  const scores = await capture(
    exe,
    [
      '-nostdin',
      '-v',
      'error',
      '-xerror',
      '-threads',
      '1',
      '-filter_threads',
      '1',
      '-protocol_whitelist',
      'file,pipe',
      '-noaccurate_seek',
      '-ss',
      String(start),
      '-i',
      source,
      '-map',
      '0:v:0',
      '-an',
      '-vf',
      graph.join(','),
      '-frames:v',
      String(count),
      '-f',
      'null',
      '-',
    ],
    signal,
    3 * 1024 * 1024
  );
  const frames = [];
  let index = 0;
  for (const match of scores.toString('utf8').matchAll(/^lavfi\.scd\.score=(\d+(?:\.\d+)?)\r?$/gm)) {
    if (index > 0 && Number(match[1]) >= 10) frames.push(first + index);
    index++;
  }
  if (index !== count) throw Error('Incomplete scene analysis');
  return frames;
}
async function extract(request, signal) {
  const r = validate(request),
    exe = process.env.LIKEAI_FFMPEG || 'ffmpeg';
  const stat = fs.statSync(r.path),
    version = await capture(exe, ['-version'], signal, 16000);
  const key = crypto
    .createHash('sha256')
    .update(
      JSON.stringify({
        v: VERSION,
        hash: r.hash,
        size: stat.size,
        modified: stat.mtimeMs,
        mode: r.mode,
        ...(r.stem && { stem: r.stem }),
        ...(r.poster && { poster: true }),
        start: r.start,
        end: r.end,
        count: r.count,
        tool: version.toString().split('\n')[0],
      })
    )
    .digest('hex');
  const cache = path.join(r.cache, key + '.json');
  if (fs.existsSync(cache)) {
    const st = fs.lstatSync(cache);
    if (!st.isSymbolicLink() && st.size <= 4 * 1024 * 1024) {
      try {
        const result = JSON.parse(fs.readFileSync(cache, 'utf8'));
        if (result.version === VERSION && result.mode === r.mode) return result;
      } catch {}
    }
  }
  const base = ['-v', 'error', '-nostdin', '-threads', '1', '-filter_threads', '1'];
  let result;
  if (r.mode === 'scenes') {
    result = { version: VERSION, mode: r.mode, sceneFrames: await sceneFrames(exe, r, signal) };
  } else if (r.mode === 'peak') {
    const peak = await samplePeak(exe, r, signal);
    result = { version: VERSION, mode: r.mode, peaks: [peak] };
  } else if (r.mode === 'waveform') {
    const buffer = await capture(
      exe,
      [
        ...base,
        '-protocol_whitelist',
        'file,pipe',
        ...audioSelection(r),
        '-vn',
        '-ac',
        r.stem ? '2' : '1',
        '-ar',
        '2000',
        '-f',
        's16le',
        'pipe:1',
      ],
      signal,
      r.stem ? 4802000 : 2401000
    );
    result = { version: VERSION, mode: r.mode, peaks: peaks(buffer, r.count) };
  } else {
    const images = [];
    for (let i = 0; i < r.count; i++) {
      if (signal.aborted) throw Error('Cancelled');
      const time = r.kind === 'image' ? 0 : r.start + ((r.end - r.start) * (i + 0.5)) / r.count;
      const buffer = await capture(
        exe,
        [
          ...base,
          ...(r.kind === 'image' ? [] : ['-ss', String(time)]),
          '-i',
          r.path,
          '-map',
          '0:v:0',
          '-frames:v',
          '1',
          '-vf',
          r.poster
            ? 'scale=448:252:force_original_aspect_ratio=decrease:force_divisible_by=2'
            : 'scale=144:80:force_original_aspect_ratio=decrease,pad=144:80:(ow-iw)/2:(oh-ih)/2',
          '-an',
          '-c:v',
          'mjpeg',
          '-q:v',
          r.poster ? '3' : '5',
          '-f',
          'image2pipe',
          'pipe:1',
        ],
        signal,
        200000
      );
      if (!buffer.length) throw Error('No decoded frame');
      images.push('data:image/jpeg;base64,' + buffer.toString('base64'));
    }
    result = { version: VERSION, mode: r.mode, images };
  }
  if (signal.aborted) throw Error('Cancelled');
  fs.mkdirSync(r.cache, { recursive: true });
  const temporary = path.join(r.cache, key + '.' + crypto.randomUUID() + '.tmp');
  try {
    fs.writeFileSync(temporary, JSON.stringify(result), { flag: 'wx' });
    fs.renameSync(temporary, cache);
  } finally {
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
  // This directory contains derived previews only, never source media or projects.
  let total = 0;
  const entries = fs
    .readdirSync(r.cache)
    .filter((n) => /^[a-f0-9]{64}\.json$/.test(n))
    .map((n) => ({ file: path.join(r.cache, n), stat: fs.lstatSync(path.join(r.cache, n)) }))
    .filter((e) => !e.stat.isSymbolicLink() && e.stat.isFile())
    .sort((a, b) => b.stat.mtimeMs - a.stat.mtimeMs);
  for (const e of entries) {
    total += e.stat.size;
    if (total > 256 * 1024 * 1024) fs.unlinkSync(e.file);
  }
  return result;
}
if (require.main === module) {
  try {
    require('node:os').setPriority(0, 10);
  } catch {}
  const controller = new AbortController();
  let running = false;
  const input = readline.createInterface({ input: process.stdin });
  input.on('line', async (line) => {
    try {
      const r = JSON.parse(line);
      if (r.cancel) {
        controller.abort();
        return;
      }
      if (running) return;
      running = true;
      const value = await extract(r, controller.signal);
      process.stdout.write(JSON.stringify(value));
      input.close();
      process.stdin.destroy();
    } catch {
      process.exitCode = 1;
      input.close();
      process.stdin.destroy();
    }
  });
  input.on('close', () => controller.abort());
}
module.exports = { validate, peaks, samplePeak };
