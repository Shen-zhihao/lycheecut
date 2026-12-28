/** 长视频导出的磁盘预检、任务资源采样和临时帧清理。 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

const GiB = 1024 ** 3;
function frameSize(input, canvas) {
  const video = input.streams.find((stream) => stream.codec_type === 'video');
  const [sarN, sarD = 1] = String(video?.sample_aspect_ratio || '1:1')
    .split(':')
    .map(Number);
  const sar = sarD && Number.isFinite(sarN / sarD) && sarN / sarD > 0 ? sarN / sarD : 1;
  const rotation = Number(
    video?.side_data_list?.find((item) => item.rotation !== undefined)?.rotation ?? video?.tags?.rotate ?? 0,
  );
  let width = input.width * sar,
    height = input.height;
  if (Math.abs(rotation % 180) === 90) [width, height] = [height, width];
  const scale = Math.min(1, Math.max(canvas.width, canvas.height) / Math.max(width, height));
  return { width: Math.max(1, Math.round(width * scale)), height: Math.max(1, Math.round(height * scale)) };
}
function estimateSpace(inputs, manifest, durationOverride, { frameSamples = {}, videoBitrateKbps, bitrateSource = 'quality-estimate' } = {}) {
  const slots = [];
  for (const def of manifest.slots) {
    const input = inputs[def.id];
    if (!input || def.kind === 'audio') continue;
    const size = frameSize(input, manifest.canvas);
    const frames = input.still ? 1 : Math.ceil(input.duration * manifest.canvas.fps);
    const samples = (frameSamples[def.id] || []).filter(value => Number.isSafeInteger(value) && value > 0);
    // 使用相同缩放/图片编码的真实抽样，保留60%余量；无法抽样时沿用保守像素预算。
    const bytesPerFrame = samples.length
      ? Math.max(4096, Math.ceil(Math.max(...samples) * 1.6))
      : Math.max(256 * 1024, Math.ceil(size.width * size.height * (def.alpha ? 4 : 0.75)) + 65536);
    slots.push({ id: def.id, ...size, frames, bytesPerFrame, sampledBytes: samples, estimatedBytes: frames * bytesPerFrame });
  }
  const sourceDuration = inputs[manifest.duration?.slot]?.duration;
  const templateDuration = manifest.duration?.mode === 'template' ? manifest.duration.max_sec : null;
  const duration = Math.min(
    manifest.duration?.max_sec || 600,
    durationOverride || templateDuration || sourceDuration || manifest.duration?.default_sec || 60,
  );
  const framesBytes = slots.reduce((sum, slot) => sum + slot.estimatedBytes, 0);
  const bitrate = Number.isFinite(videoBitrateKbps) && videoBitrateKbps > 0
    ? videoBitrateKbps : Math.max(2500, manifest.canvas.width * manifest.canvas.height * manifest.canvas.fps * .32 / 1000);
  // 分段、拼接、封装/发布最多按四份预留；有界编码器取其实际maxrate，CRF仍是估计。
  const containerBytes = Math.ceil(duration * ((bitrate + 192) * 1000 / 8) * 4 * 1.1);
  return {
    slots,
    outputDurationSec: duration,
    estimatedFramesBytes: framesBytes,
    estimatedContainerBytes: containerBytes,
    videoBitrateKbps: bitrate,
    bitrateSource,
    reserveBytes: GiB,
    requiredFreeBytes: framesBytes + containerBytes + GiB,
    method:
      'Sampled frames + 60% margin (pixel fallback if unavailable); four encoded copies at configured maxrate or quality estimate + audio/container margin; 1 GiB free reserve. Runtime disk guard remains required; not a guaranteed bound.',
  };
}
function checkDiskSpace(directory, estimate, { statfs = fs.statfsSync } = {}) {
  const data = statfs(directory, { bigint: true });
  const availableBytes = Number(data.bavail * data.bsize);
  const result = {
    ...estimate,
    directory,
    availableBytes,
    checkedAt: new Date().toISOString(),
    sufficient: availableBytes >= estimate.requiredFreeBytes,
  };
  // LIKEAI_CACHE_MAX_BYTES约束可复用缓存，不把它当成临时任务+安全余量的总上限。
  if (!result.sufficient) {
    const error = new Error(
      `磁盘空间不足：预计需要 ${(estimate.requiredFreeBytes / GiB).toFixed(1)} GiB，可用 ${(availableBytes / GiB).toFixed(1)} GiB。`,
    );
    error.disk = result;
    throw error;
  }
  return result;
}
function watchDiskSpace(directories, onFailure, { statfs = fs.statfsSync, minimumFreeBytes = 256 * 1024 ** 2, intervalMs = 2000 } = {}) {
  let failed = false;
  const samples = new Map();
  function inspect() {
    if (failed) return;
    try {
      for (const directory of new Set(directories)) {
        const value = statfs(directory, { bigint: true });
        const availableBytes = Number(value.bavail * value.bsize);
        samples.set(directory, Math.min(samples.get(directory) ?? Infinity, availableBytes));
        if (availableBytes < minimumFreeBytes) throw new Error('磁盘剩余空间不足，已停止导出并保留原素材与工程');
      }
    } catch (error) { failed = true; onFailure(error); }
  }
  const timer = setInterval(inspect, intervalMs);
  timer.unref();
  inspect();
  return { inspect, stop() { clearInterval(timer); return { minimumFreeBytes, observed: Object.fromEntries(samples) }; } };
}
function directoryBytes(directory) {
  let total = 0;
  const stack = [directory];
  while (stack.length) {
    for (const entry of fs.readdirSync(stack.pop(), { withFileTypes: true })) {
      const file = path.join(entry.parentPath, entry.name);
      const stat = fs.lstatSync(file);
      if (stat.isSymbolicLink()) throw new Error('临时目录包含符号链接，拒绝统计或清理');
      if (stat.isDirectory()) stack.push(file);
      else if (stat.isFile()) total += stat.size;
    }
  }
  return total;
}
function cleanupFrames(jobDir, jobsRoot) {
  const root = fs.realpathSync(jobsRoot);
  const job = fs.realpathSync(jobDir);
  if (path.dirname(job) !== root || path.resolve(jobDir) !== job || fs.lstatSync(jobDir).isSymbolicLink())
    throw new Error('临时帧清理目录不属于本次任务');
  let bytes = 0;
  for (const name of ['frames', 'segments', 'samples']) {
    const directory = path.join(job, name);
    if (!fs.existsSync(directory)) continue;
    if (fs.lstatSync(directory).isSymbolicLink() || fs.realpathSync(directory) !== directory) throw new Error('临时目录越界');
    bytes += directoryBytes(directory);
    fs.rmSync(directory, {recursive:true,maxRetries:3,retryDelay:100});
  }
  for (const name of ['joined.mp4','output.mp4']) {
    const filename = path.join(job,name);
    if (fs.existsSync(filename)) { bytes += fs.lstatSync(filename).size; fs.unlinkSync(filename); }
  }
  return {removed:true,directory:job,removedBytes:bytes};
}
function stats(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b);
  return sorted.length
    ? {
        average: sorted.reduce((a, b) => a + b, 0) / sorted.length,
        p95: sorted[Math.ceil(sorted.length * 0.95) - 1],
        peak: sorted.at(-1),
      }
    : null;
}
function startResourceMonitor() {
  const started = process.cpuUsage();
  const wall = performance.now();
  let peakNodeRssBytes = process.memoryUsage().rss;
  const timer = setInterval(() => {peakNodeRssBytes=Math.max(peakNodeRssBytes,process.memoryUsage().rss);},1000);
  timer.unref();
  return { async finish() {
    clearInterval(timer);
    const cpu = process.cpuUsage(started);
    return {peakNodeRssBytes:Math.max(peakNodeRssBytes,process.memoryUsage().rss),nodeCpuMs:(cpu.user+cpu.system)/1000,wallMs:performance.now()-wall,scope:'Node exporter only; Chromium and FFmpeg process memory/CPU are not included.'};
  }};
}
module.exports = { frameSize, estimateSpace, checkDiskSpace, watchDiskSpace, directoryBytes, cleanupFrames, startResourceMonitor };
