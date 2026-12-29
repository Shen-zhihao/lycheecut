// 复制独立分段的画面，按完整工程时钟混音并只编码一次 AAC。
const fs = require('node:fs');
const path = require('node:path');
const { buildAudioGraph } = require('./clipRender.cjs');
const { mediaFailure, runMediaTool } = require('./media-process.cjs');
const { timelineProgress } = require('./timelineProgress.cjs');

function segmentEntry(file) {
  if (typeof file !== 'string' || !path.isAbsolute(file) || /^[\/\\]{2}|[\r\n\0]/.test(file))
    throw Error('视频分段必须是本机绝对路径。');
  // ffconcat 在单引号外转义引号。Windows 盘符显式指定 file 协议，避免被当作相对路径。
  const local = process.platform === 'win32' ? 'file:' + file.replaceAll('\\', '/') : file;
  return "file '" + local.replaceAll("'", "'\\''") + "'";
}

async function joinSegments({
  job,
  probes,
  map,
  total,
  work,
  prepared,
  files,
  originalVideo,
  target,
  signal,
  report = () => {},
}) {
  const label = '合并视频分段';
  if (signal?.aborted) throw mediaFailure(label, { aborted: true });
  if (!originalVideo && (!Array.isArray(files) || !files.length)) throw Error('缺少视频分段。');
  const entries = originalVideo ? [] : files.map(segmentEntry);
  const { inputs, graph, outputs } = buildAudioGraph(job, probes, map, total, { work, prepared });
  // 音轨可能来自倒放清单，也可能全部静音。把 concat 放到最后，保留原图的所有输入编号。
  const videoIndex = inputs.filter((arg) => arg === '-i').length;
  const destination = path.resolve(work, target);
  const directory = fs.mkdtempSync(path.join(path.dirname(destination), '.segment-join-'));
  try {
    const manifest = path.join(directory, 'video.ffconcat');
    const audio = path.join(directory, 'audio.graph');
    const partial = path.join(directory, 'joined.mp4');
    if (!originalVideo) fs.writeFileSync(manifest, ['ffconcat version 1.0', ...entries, ''].join('\n'));
    fs.writeFileSync(audio, graph.join(';\n'));
    const update = timelineProgress(originalVideo ? 'audio-mix' : 'segment-join', total, 30, report);
    await runMediaTool(
      process.env.LIKEAI_FFMPEG || 'ffmpeg',
      [
        ...inputs,
        '-xerror',
        '-protocol_whitelist',
        'file',
        ...(originalVideo
          ? ['-i', path.resolve(originalVideo)]
          : ['-f', 'concat', '-safe', '0', '-i', manifest]),
        '-/filter_complex',
        audio,
        '-map',
        videoIndex + ':v:0',
        '-map',
        outputs[0].label,
        '-map_metadata',
        '-1',
        '-map_chapters',
        '-1',
        '-c:v',
        'copy',
        '-video_track_timescale',
        '30000',
        '-c:a',
        'aac',
        '-ar',
        '48000',
        '-ac',
        '2',
        '-b:a',
        '192k',
        '-movie_timescale',
        '48000',
        '-movflags',
        '+faststart',
        '-progress',
        'pipe:1',
        '-nostats',
        partial,
      ],
      { cwd: work, signal, label, duration: total / 30, report: (percent) => update((percent * total) / 100) }
    );
    fs.linkSync(partial, destination);
    return destination;
  } finally {
    fs.rmSync(directory, { recursive: true, force: true });
  }
}

module.exports = { joinSegments };
