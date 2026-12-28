const os = require('node:os');
const MAX_BYTES = 100_000_000, MAX_DURATION = 600, FPS = 15;

// 分析与成片分别设定画质；保留完整音轨和时间，不生成高画质中间片。
function analysisProfile({ width, height, duration }, cpuCount = os.availableParallelism()) {
  if (![width, height, duration].every(Number.isFinite) || width < 2 || height < 2 || duration <= 0 || duration > MAX_DURATION + .05)
    throw Error('分析副本的画幅或时长无效，调速后须不超过 600 秒');
  const scale = Math.min(1, 1280 / Math.max(width, height));
  return { width: Math.max(2, Math.round(width * scale / 2) * 2), height: Math.max(2, Math.round(height * scale / 2) * 2), fps: FPS,
    threads: Math.min(8, Math.max(1, Math.floor((Number.isFinite(cpuCount) ? cpuCount : 2) / 2))),
    // 为音轨、封装和码率波动留余量，不以 CRF 18 制作分析文件。
    bitrate: Math.max(128, Math.min(2500, Math.floor(90_000_000 * 8 / duration / 1000) - 100)) };
}
function validateAnalysisOutput(info, bytes, expectedDuration, needsAudio) {
  if (!Number.isSafeInteger(bytes) || bytes <= 0 || bytes > MAX_BYTES) throw Error('分析副本大小无效或超过 100 MB，已停止上传');
  if (!Number.isFinite(info.duration) || info.duration <= 0 || info.duration > MAX_DURATION + .05 || Math.abs(info.duration - expectedDuration) > .3)
    throw Error('分析副本时长与调速曲线不一致，已停止上传');
  if (info.videoCodec !== 'h264' || ![info.width,info.height].every(n=>Number.isFinite(n)&&n>=2&&n<=1280) || !Number.isFinite(info.fps) || info.fps <= 0 || info.fps > FPS + .01 ||
      (needsAudio && (!info.hasAudio || info.audioCodec !== 'aac')))
    throw Error('分析副本编码或音轨不符合要求，已停止上传');
}
module.exports = { analysisProfile, validateAnalysisOutput, MAX_BYTES, MAX_DURATION, FPS };
