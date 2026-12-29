// FFmpeg reverse 会保留收到的全部帧。长片按内存预算从末尾向前生成无损小段。
const path = require('node:path');
const fs = require('node:fs');
const { runMediaTool } = require('./media-process.cjs');
const { timelineFps } = require('./clipClock.cjs');

async function reverseMedia(job, probes, directory, signal) {
  const fps = timelineFps(job.timeline);
  const prepared = new Map();
  for (const [index, clip] of job.timeline.clips.entries()) {
    const fx = clip.effects;
    const asset = job.assets[clip.asset];
    if (
      clip.disabled ||
      clip.detachedFrom ||
      !fx?.reverse ||
      fx.disabled ||
      asset.kind !== 'video' ||
      fx.freeze !== undefined
    )
      continue;
    if (job.timeline.tracks?.find((track) => track.id === clip.track)?.hidden) continue;
    const video = probes.get(clip.asset)?.find((stream) => stream.codec_type === 'video');
    if (!video) throw Error('无法确认倒放片段的画面规格。');
    const bytes = Math.max(1, Number(video.width) * Number(video.height) * 4);
    if (!Number.isFinite(bytes)) throw Error('无法确认倒放片段的分辨率。');
    const limit = Math.max(1, Math.floor((256 * 1024 * 1024) / bytes));
    // 分块在变速之前完成，缓存区间与占用的轨道帧数无关。
    const sourceDuration = clip.sourceDuration ?? clip.duration;
    if (sourceDuration <= limit) continue;
    const lines = ['ffconcat version 1.0'];
    const hasAudio = probes.get(clip.asset).some((stream) => stream.codec_type === 'audio');
    for (let end = sourceDuration; end > 0; end -= limit) {
      signal.throwIfAborted();
      const start = Math.max(0, end - limit),
        n = end - start;
      const filename = `rev-${index}-${start}.mkv`;
      const audio = hasAudio
        ? [
            '-map',
            '0:a:0',
            '-af',
            `aresample=48000,apad,atrim=end_sample=${n * (48000 / fps)},areverse,asetpts=PTS-STARTPTS`,
            '-c:a',
            'pcm_s16le',
          ]
        : ['-an'];
      await runMediaTool(
        process.env.LIKEAI_FFMPEG || 'ffmpeg',
        [
          '-nostdin',
          '-v',
          'error',
          '-protocol_whitelist',
          'file,pipe',
          '-ss',
          String((video.inputOffset ?? 0) + (clip.in + start) / fps),
          '-t',
          String(n / fps),
          '-i',
          path.resolve(asset.path),
          '-map',
          '0:v:0',
          '-vf',
          `fps=${fps},tpad=stop_mode=clone:stop=1,trim=end_frame=${n},reverse,setpts=PTS-STARTPTS`,
          '-c:v',
          'ffv1',
          '-threads',
          '2',
          ...audio,
          filename,
        ],
        { cwd: directory, signal, label: '分段处理倒放画面' }
      );
      lines.push('file ' + filename, 'duration ' + (n / fps).toFixed(9));
    }
    const manifest = path.join(directory, `rev-${index}.ffconcat`);
    fs.writeFileSync(manifest, lines.join('\n') + '\n');
    prepared.set(clip.id, manifest);
  }
  // 同一倒放区间复用分块的原声。独立修剪后的声段只走音频倒放，不再生成一份画面。
  for (const clip of job.timeline.clips) {
    if (
      !clip.detachedFrom ||
      !prepared.has(clip.detachedFrom) ||
      !clip.effects?.reverse ||
      clip.effects.disabled
    )
      continue;
    const video = job.timeline.clips.find((item) => item.id === clip.detachedFrom);
    if (
      video.asset === clip.asset &&
      video.in === clip.in &&
      (video.sourceDuration ?? video.duration) === (clip.sourceDuration ?? clip.duration)
    )
      prepared.set(clip.id, prepared.get(video.id));
  }
  return prepared;
}
module.exports = { reverseMedia };
