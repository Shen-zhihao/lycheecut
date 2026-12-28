// User-triggered download only. Credentials stay on stdin and never enter jobs.
const fs = require('node:fs'), path = require('node:path'), crypto = require('node:crypto');
const { Readable, Transform } = require('node:stream'), { pipeline } = require('node:stream/promises');
const execFileAsync = require('node:util').promisify(require('node:child_process').execFile);
const { probeMediaDuration } = require('./runtime/mediaDuration.js');
const LIMIT = 512 * 1024 * 1024;
function outputEndpoint(base, id) {
  const u = new URL(base);
  if (!/^[a-zA-Z0-9_-]{1,128}$/.test(id) || u.username || u.password || u.search || u.hash || !(u.protocol === 'https:' || u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname))) throw Error('成片服务地址或标识无效');
  u.pathname = u.pathname.replace(/\/$/, '').replace(/\/api\/v1$/, '') + '/api/v1/assets/' + encodeURIComponent(id) + '/content';
  return u;
}
async function transferBody(body, destination, expected, size, limit = LIMIT) {
  if (!body || typeof body.getReader !== 'function') throw Error('成片响应没有文件内容');
  if (expected !== null && !/^[a-f0-9]{64}$/i.test(expected) || size !== null && (!Number.isSafeInteger(size) || size <= 0 || size > limit)) throw Error('成片摘要或大小无效');
  const hash = crypto.createHash('sha256');
  let count = 0;
  const fd = fs.openSync(destination, 'wx', 0o600);
  try {
    await pipeline(Readable.fromWeb(body), new Transform({
      transform(chunk, encoding, done) {
        count += chunk.length;
        if (count > limit) return done(Error('成片超过本次下载安全上限'));
        hash.update(chunk);
        done(null, chunk);
      }
    }), fs.createWriteStream(destination, { fd, autoClose: true }));
    if (!count || size !== null && count !== size || expected !== null && hash.digest('hex') !== expected.toLowerCase()) throw Error('成片下载不完整或摘要不一致');
  } catch (error) { await fs.promises.rm(destination, { force: true }); throw error; }
}
function inspectInfo(info) {
  // 工作台仍可读取容器时长，多轨用独立的画面边界。
  const video_duration = probeMediaDuration(info, 'video');
  return {
    duration: Number(info.format.duration),
    video_duration,
    has_audio: info.streams.some(stream => stream?.codec_type === 'audio'),
  };
}
async function execute(p) {
  let file = p.path;
  if (p.asset_id) {
    let endpoint = outputEndpoint(p.base, p.asset_id);
    if (!p.sha256) {
      const location = new URL(endpoint);
      location.pathname = location.pathname.replace(/\/content$/, '/location');
      const info = await fetch(location, { headers: { Authorization: 'Bearer ' + p.token }, redirect: 'error', signal: AbortSignal.timeout(15000) });
      if (!info.ok) throw Error('超清视频读取授权失败');
      const body = await info.json();
      const target = new URL(body.url);
      if (body.source_type !== 'upscale' || target.protocol !== 'https:' || target.username || target.password) throw Error('超清视频地址无效');
      endpoint = target;
    }
    const response = await fetch(endpoint, { headers: p.sha256 ? { Authorization: 'Bearer ' + p.token } : {}, redirect: 'error', signal: AbortSignal.timeout(600000) });
    if (!response.ok) { await response.body?.cancel(); throw Error('成片下载失败（HTTP ' + response.status + '）'); }
    file = path.join(p.work_dir, 'output.mp4');
    const length = response.headers.get('content-length');
    try {
      await transferBody(response.body, file, p.sha256 || null, length === null ? null : Number(length), p.sha256 ? LIMIT : 2 * 1024 * 1024 * 1024);
    } catch (error) { await response.body?.cancel().catch(() => { }); throw error; }
  }
  const { stdout } = await execFileAsync(process.env.LIKEAI_FFPROBE || 'ffprobe', [
    '-v', 'error', '-protocol_whitelist', 'file,pipe',
    '-show_entries', 'format=duration:stream=codec_type,duration', '-of', 'json', file,
  ], { windowsHide: true, timeout: 20000, maxBuffer: 100000 });
  return { path: file, ...inspectInfo(JSON.parse(stdout)) };
}
if (require.main === module) {
  let input = '';
  process.stdin.setEncoding('utf8');
  process.stdin.on('data', b => { input += b; if (input.length > 16384) process.exit(1); });
  process.stdin.on('end', () => {
    execute(JSON.parse(input)).then(result => process.stdout.write(JSON.stringify({ result }))).catch(() => {
      process.stdout.write(JSON.stringify({ error: '成片下载、校验或媒体信息读取失败，请检查登录、文件及工作目录后重试。' }));
      process.exitCode = 1;
    });
  });
}
module.exports = { outputEndpoint, transferBody, inspectInfo };
