// 一次性成片输出在母版合成后取景，保留原工程尺寸、字幕时基与原片。
const fs = require('node:fs');
const path = require('node:path');
const { runMediaTool } = require('./media-process.cjs');
const { videoArgs, encodeWithFallback } = require('./media-encoding.cjs');
const { captionASS } = require('./caption-ass.cjs');
const { captionRows, visibleCaptionTracks } = require('./runtime/caption-layer.js');

function exactPair(value, first, second) {
  return (
    value !== null &&
    typeof value === 'object' &&
    [Object.prototype, null].includes(Object.getPrototypeOf(value)) &&
    Reflect.ownKeys(value).length === 2 &&
    Object.hasOwn(value, first) &&
    Object.hasOwn(value, second)
  );
}

function followCrop(follow, profile, start, end, segmentStart) {
  if (follow === undefined) return;
  if ((profile !== undefined && profile?.kind !== 'video') || !exactPair(follow, 'axis', 'points'))
    throw Error('请仅为视频导出设置跟随取景。');
  const { axis, points } = follow;
  if (!['x', 'y'].includes(axis) || !Array.isArray(points) || points.length < 2 || points.length > 30)
    throw Error('请核对跟随方向和取景点数量。');
  const keys = [];
  for (const point of points) {
    if (!exactPair(point, 'frame', 'offset')) throw Error('取景点只允许帧号和位置。');
    const { frame, offset } = point;
    if (
      !Number.isSafeInteger(frame) ||
      frame <= (keys.at(-1)?.frame ?? -1) ||
      frame >= end - start ||
      !Number.isFinite(offset) ||
      offset < 0 ||
      offset > 1
    )
      throw Error('请按选区内的帧号递增设置取景点，位置应在 0 到 1 之间。');
    keys.push({ frame, offset });
  }
  // crop 在 trim 和帧率转换之前执行。只拼接已校验的数字，二分选段限制表达式深度。
  const tick = `n${segmentStart ? `+${segmentStart}` : ''}${start ? `-${start}` : ''}`;
  function segment(left, right) {
    if (right - left === 1) {
      const from = keys[left],
        to = keys[right];
      const progress = `clip((${tick}-${from.frame})/${to.frame - from.frame},0,1)`;
      return `lerp(${from.offset},${to.offset},${progress})`;
    }
    const mid = Math.floor((left + right) / 2);
    return `if(lt(${tick},${keys[mid].frame}),${segment(left, mid)},${segment(mid, right)})`;
  }
  return { axis, expression: `'${segment(0, keys.length - 1)}'` };
}

function deliveryFilters(delivery, total, segmentStart = 0, sourceFps = 30) {
  const { width, height, x, y, start, end, loudness } = delivery;
  if (!Number.isSafeInteger(segmentStart) || segmentStart < 0 || segmentStart > total)
    throw Error('导出分段起始帧无效。');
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
  const follow = followCrop(delivery.follow, delivery.profile, start, end, segmentStart);
  const horizontal = follow?.axis === 'x' ? follow.expression : x;
  const vertical = follow?.axis === 'y' ? follow.expression : y;
  return {
    video: [
      `scale=${width}:${height}:force_original_aspect_ratio=increase:force_divisible_by=2`,
      `crop=${width}:${height}:(iw-ow)*${horizontal}:(ih-oh)*${vertical}:exact=1`,
      'setsar=1',
    ],
    audio: [
      `atrim=start_sample=${start * (48000 / sourceFps)}:end_sample=${end * (48000 / sourceFps)}`,
      'asetpts=PTS-STARTPTS',
      ...(loudness ? [`loudnorm=I=${loudness}:TP=-1.5:LRA=11`, 'aresample=48000'] : []),
      'apad',
      `atrim=end_sample=${(end - start) * (48000 / sourceFps)}`,
    ],
  };
}

// 同轨按下一句截断，跨轨允许同时出现。只平移生成器写出的定位标签，保留独立的逐词区间和转义文本。
function timelineCaptionASS(tracks, automation, duration, width, height, fps) {
  const rows = tracks[0].offset === undefined ? captionRows(tracks, width, height) : tracks;
  const script = (row) =>
    captionASS(
      { automation, captions: row.captions, caption_style: row.style },
      duration,
      width,
      row.height,
      fps
    );
  if (rows.length === 1 && rows[0].height === height) return script(rows[0]);
  const header = captionASS({ caption_style: rows[0].style }, duration, width, height, fps).trimEnd();
  const events = [];
  for (const row of rows) {
    for (const line of script(row).split('\n')) {
      if (!line.startsWith('Dialogue:')) continue;
      const [, start] = line.split(',', 2);
      const event = line.replace(
        /\\pos\((\d+),(\d+)\)/,
        (_, x, y) => '\\pos(' + x + ',' + (Number(y) + row.offset) + ')'
      );
      events.push({ start, event });
    }
  }
  events.sort((left, right) => left.start.localeCompare(right.start));
  return [header, ...events.map(({ event }) => event), ''].join('\n');
}

function prepareDeliveryFilters(
  job,
  { work, total, sourceTotal, alpha = job.delivery?.profile?.codec === 'prores4444' }
) {
  const { video, audio } = job.delivery
    ? deliveryFilters(job.delivery, total, 0, job.timeline.fps)
    : { video: [], audio: [] };
  const tracks = job.subtitles === true ? visibleCaptionTracks(job.editing) : [];
  const burnCaptions = tracks.length > 0;
  if (burnCaptions) {
    const { width, height } = job.delivery ?? job.timeline;
    fs.mkdirSync(path.join(work, 'fonts'), { recursive: true });
    fs.copyFileSync(
      path.resolve(__dirname, '../templates/_shared/fonts/NotoSansSC-Variable.ttf'),
      path.join(work, 'fonts/NotoSansSC.ttf')
    );
    fs.writeFileSync(
      path.join(work, 'captions.ass'),
      timelineCaptionASS(
        tracks,
        job.editing.automation,
        sourceTotal / job.timeline.fps,
        width,
        height,
        job.timeline.fps
      )
    );
    video.push(
      'settb=1/1000',
      'ass=captions.ass:fontsdir=fonts' + (alpha ? ':alpha=1' : ''),
      'settb=1/' + job.timeline.fps
    );
  }
  const resized =
    job.delivery &&
    (job.delivery.width !== job.timeline.width || job.delivery.height !== job.timeline.height);
  if (alpha && (burnCaptions || resized)) {
    // 缩放与 ASS 混色时先预乘，避免透明黑渗入边缘。写入母版前还原直通颜色。
    video.unshift('format=yuva444p16le', 'premultiply=inplace=1');
    video.push('format=yuva444p16le', 'unpremultiply=inplace=1');
  }
  if (alpha && job.delivery) video.push('format=yuva444p10le');
  return { video, audio, burnCaptions };
}

// 全长一次合成直接接入画面滤镜，选区由母版交付在烧录字幕后裁剪。
// 无独立交付规格的子序列可用 options.alpha 保留透明字幕，沿用自己的中间编码格式。
function deliveryVideoFilters(job, options) {
  return prepareDeliveryFilters(job, options).video;
}

async function renderDelivery(job, { work, total, sourceTotal, input, target, signal, report }) {
  const { width, height, start, end, loudness } = job.delivery;
  const { video, audio, burnCaptions } = prepareDeliveryFilters(job, { work, total, sourceTotal });
  const fullLength = start === 0 && end === total;
  const copyVideo =
    fullLength &&
    loudness != null &&
    !burnCaptions &&
    width === job.timeline?.width &&
    height === job.timeline?.height;
  const copyAudio = fullLength && loudness == null;
  if (!fullLength) video.push(`trim=start_frame=${start}:end_frame=${end}`, 'setpts=PTS-STARTPTS');
  const spec = {
    tool: 'ffmpeg',
    purpose: 'final',
    width,
    height,
    fps: job.timeline.fps,
    workDir: work,
    duration: (end - start) / job.timeline.fps,
    signal,
    report,
  };
  const execute = (plan) =>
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
        ...(copyVideo
          ? ['-c:v', 'copy']
          : ['-vf', video.join(','), ...videoArgs(plan.backend, { ...spec, threads: plan.threads })]),
        ...(copyAudio
          ? ['-c:a', 'copy']
          : ['-af', audio.join(','), '-ar', '48000', '-ac', '2', '-c:a', 'aac', '-b:a', '192k']),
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
        report: (percent) => report({ stage: copyVideo ? 'audio-normalize' : 'delivery-encode', percent }),
      }
    );
  if (!copyVideo) return encodeWithFallback(spec, execute);
  const plan = { backend: 'copy' };
  return { value: await execute(plan), plan };
}
module.exports = { deliveryFilters, deliveryVideoFilters, renderDelivery };
