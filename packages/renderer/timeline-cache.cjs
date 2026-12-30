// 缓存身份使用实际选中的合成后端，避免无 MLT 环境读取旧合成结果。
const { hashFile } = require('./media-cache.cjs');
const { toolIdentity, VERSION } = require('./media-encoding.cjs');
const { timelineBackend } = require('./clipRender.cjs');
const { probeSource } = require('./analysis-video.cjs');
async function timelineCacheSpec(job, map, workDir, signal, report, runtime = timelineBackend(job.timeline)) {
  const timeline = structuredClone(job.timeline),
    automation = structuredClone(job.editing.automation);
  const assets = [];
  for (const [id, a] of Object.entries(job.assets).sort(([a], [b]) => a.localeCompare(b)))
    assets.push([id, a.kind, a.sha256?.toLowerCase() ?? (await hashFile(a.path, signal)), a.duration]);
  return {
    identity: {
      policy: VERSION,
      purpose: runtime.tool === 'ffmpeg' ? 'clip-effects-v3' : 'timeline-final-base',
      timeline,
      automation,
      assets,
      tool: toolIdentity(runtime.exe),
    },
    workDir,
    signal,
    report,
    expectedBytes: Math.ceil(
      Math.max(64 * 1024 ** 2, (map.duration * timeline.width * timeline.height * 30 * 0.16) / 8)
    ),
    validate: async (file) => {
      const info = await probeSource(file, signal);
      if (
        info.width !== timeline.width ||
        info.height !== timeline.height ||
        info.videoCodec !== 'h264' ||
        Math.abs(info.duration - map.duration) > 0.3 ||
        Math.abs(info.fps - 30) > 0.01
      )
        throw Error('多轨缓存输出规格不符');
      return info;
    },
  };
}
function serveCached(req, res, file) {
  const fs = require('node:fs'),
    size = fs.statSync(file).size;
  let start = 0,
    end = size - 1;
  if (req.headers.range) {
    const m = req.headers.range.match(/^bytes=(\d+)-(\d*)$/);
    if (!m) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    start = Number(m[1]);
    end = m[2] ? Number(m[2]) : end;
    if (
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 0 ||
      end < start ||
      start >= size
    ) {
      res.writeHead(416, { 'Content-Range': `bytes */${size}` });
      res.end();
      return;
    }
    end = Math.min(end, size - 1);
  }
  const headers = {
    'Content-Type': 'video/mp4',
    'Accept-Ranges': 'bytes',
    'Content-Length': end - start + 1,
    'Cache-Control': 'private, no-store',
  };
  if (req.headers.range) headers['Content-Range'] = `bytes ${start}-${end}/${size}`;
  res.writeHead(req.headers.range ? 206 : 200, headers);
  const stream = fs.createReadStream(file, { start, end });
  stream.on('error', () => res.destroy());
  res.on('close', () => stream.destroy());
  stream.pipe(res);
}
module.exports = { timelineCacheSpec, serveCached };
