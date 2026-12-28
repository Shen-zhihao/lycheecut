// 一次性成片输出在母版合成后取景，保留原工程尺寸、字幕时基与原片。
const fs = require('node:fs');
const path = require('node:path');
const { runMediaTool } = require('./media-process.cjs');
const { videoArgs, encodeWithFallback } = require('./media-encoding.cjs');

function deliveryFilters(delivery, total) {
  const { width, height, x, y, start, end, loudness } = delivery;
  if (
    ![width, height].every((n) => Number.isSafeInteger(n) && n >= 16 && n <= 4096 && n % 2 === 0) ||
    ![x, y].every((n) => Number.isFinite(n) && n >= 0 && n <= 1) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end > total ||
    start >= end ||
    ![undefined, null, -14, -16, -23].includes(loudness)
  )
    throw Error('请核对导出画幅、响度和入出点。');
  return {
    video: [
      `scale=${width}:${height}:force_original_aspect_ratio=increase:force_divisible_by=2`,
      `crop=${width}:${height}:(iw-ow)*${x}:(ih-oh)*${y}:exact=1`,
      'setsar=1',
    ],
    audio: [
      `atrim=start_sample=${start * 1600}:end_sample=${end * 1600}`,
      'asetpts=PTS-STARTPTS',
      ...(loudness ? [`loudnorm=I=${loudness}:TP=-1.5:LRA=11`, 'aresample=48000'] : []),
      'apad',
      `atrim=end_sample=${(end - start) * 1600}`,
    ],
  };
}
async function renderDelivery(job, { work, total, sourceTotal, input, target, signal, report }) {
  const { width, height, start, end } = job.delivery;
  const { video, audio } = deliveryFilters(job.delivery, total);
  if (job.subtitles && job.editing.captions.length) {
    fs.mkdirSync(path.join(work, 'fonts'), { recursive: true });
    fs.copyFileSync(
      path.resolve(__dirname, '../templates/_shared/fonts/NotoSansSC-Variable.ttf'),
      path.join(work, 'fonts/NotoSansSC.ttf')
    );
    fs.writeFileSync(
      path.join(work, 'captions.ass'),
      require('./caption-ass.cjs').captionASS(job.editing, sourceTotal / 30, width, height)
    );
    video.push('settb=1/1000', 'ass=captions.ass:fontsdir=fonts', 'settb=1/30');
  }
  video.push(`trim=start_frame=${start}:end_frame=${end}`, 'setpts=PTS-STARTPTS');
  const spec = {
    tool: 'ffmpeg',
    purpose: 'final',
    width,
    height,
    fps: 30,
    workDir: work,
    duration: (end - start) / 30,
    signal,
    report,
  };
  return encodeWithFallback(spec, (plan) =>
    runMediaTool(
      process.env.LIKEAI_FFMPEG || 'ffmpeg',
      [
        '-y',
        '-v',
        'error',
        '-nostdin',
        '-protocol_whitelist',
        'file,pipe',
        '-i',
        input,
        '-vf',
        video.join(','),
        '-af',
        audio.join(','),
        ...videoArgs(plan.backend, { ...spec, threads: plan.threads }),
        '-ar',
        '48000',
        '-ac',
        '2',
        '-c:a',
        'aac',
        '-b:a',
        '192k',
        '-movflags',
        '+faststart',
        '-progress',
        'pipe:1',
        '-nostats',
        target,
      ],
      {
        cwd: work,
        signal,
        label: '导出选定画幅',
        duration: spec.duration,
        report: (percent) => report({ stage: 'caption-encode', percent }),
      }
    )
  );
}
module.exports = { deliveryFilters, renderDelivery };
