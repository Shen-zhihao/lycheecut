/** Local analysis copy only; no private prompts or provider credentials. */
const fs = require('node:fs');
const path = require('node:path');
const { runMediaTool } = require('./media-process.cjs');
const { probeMediaDuration, videoInputOffset } = require('./runtime/mediaDuration.js');
async function probeSource(file, signal, options) {
  const text = await runMediaTool(
    process.env.LIKEAI_FFPROBE || 'ffprobe',
    [
      '-v',
      'error',
      '-protocol_whitelist',
      'file,pipe',
      '-format_whitelist',
      'mov,matroska,webm,avi,mpeg,mpegts',
      '-show_streams',
      '-show_format',
      '-of',
      'json',
      file,
    ],
    { signal, label: '读取视频信息' }
  );
  let data;
  try {
    data = JSON.parse(text);
  } catch {
    throw Error('视频信息格式无效');
  }
  return sourceInfo(data, options);
}
function sourceInfo(data, { editingSource = false } = {}) {
  const video = data.streams?.find((s) => s.codec_type === 'video'),
    audio = data.streams?.find((s) => s.codec_type === 'audio');
  // 待剪辑的源片按视频轨计时。缓存和交付文件的核验仍然检查容器总时长。
  const duration = editingSource
    ? probeMediaDuration(data, 'video')
    : Number(data.format?.duration || video?.duration);
  if (!video || !Number.isFinite(duration) || duration <= 0 || duration > 3600)
    throw Error('原片须有可读画面且时长不超过一小时');
  const rate = String(video.avg_frame_rate || video.r_frame_rate || '')
    .split('/')
    .map(Number);
  const rotation = Number(
    video.side_data_list?.find((s) => s.rotation !== undefined)?.rotation ?? video.tags?.rotate ?? 0
  );
  const swapped = Number.isFinite(rotation) && Math.abs(rotation) % 180 === 90;
  const sar = String(video.sample_aspect_ratio || '1:1')
      .split(':')
      .map(Number),
    pixelRatio = sar.length === 2 && sar[0] > 0 && sar[1] > 0 ? sar[0] / sar[1] : 1;
  const inputOffset = editingSource ? videoInputOffset(video, data.format) : 0;
  return {
    ...(inputOffset ? { inputOffset } : {}),
    duration,
    width: Number(swapped ? video.height : video.width * pixelRatio),
    height: Number(swapped ? video.width * pixelRatio : video.height),
    hasAudio: Boolean(audio),
    videoCodec: video.codec_name,
    audioCodec: audio?.codec_name,
    fps: rate.length === 2 ? rate[0] / rate[1] : rate[0],
    isMP4: /(?:^|,)mp4(?:,|$)/.test(data.format?.format_name || ''),
    rotation: rotation || 0,
    squarePixels: !video.sample_aspect_ratio || video.sample_aspect_ratio === '1:1',
    stableRate: video.avg_frame_rate === video.r_frame_rate,
    videoStart: Number(video.start_time || 0),
    audioStart: Number(audio?.start_time || 0),
  };
}
function analysisArgs(source, output, profile) {
  return [
    '-nostdin',
    '-hide_banner',
    '-loglevel',
    'error',
    '-y',
    '-protocol_whitelist',
    'file,pipe',
    '-format_whitelist',
    'mov,matroska,webm,avi,mpeg,mpegts',
    '-i',
    source,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
    '-vf',
    `fps=${profile.fps},scale=${profile.width}:${profile.height}`,
    '-c:v',
    'libx264',
    '-preset',
    'veryfast',
    '-b:v',
    profile.bitrate + 'k',
    '-maxrate',
    profile.bitrate + 'k',
    '-bufsize',
    profile.bitrate * 2 + 'k',
    '-threads',
    String(profile.threads),
    '-pix_fmt',
    'yuv420p',
    '-c:a',
    'aac',
    '-b:a',
    '64k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-movflags',
    '+faststart',
    '-map_metadata',
    '-1',
    '-progress',
    'pipe:1',
    '-nostats',
    output,
  ];
}
async function prepareVideo(file, { workDir, signal, report = () => {} } = {}) {
  return require('./prepared-media.cjs').prepareMedia(file, {
    workDir,
    signal,
    report,
    purpose: 'analysis',
    maxDuration: 600,
  });
}
module.exports = { prepareVideo, probeSource, sourceInfo, analysisArgs };
