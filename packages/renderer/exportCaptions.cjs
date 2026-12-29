// 从指定字幕轨按原工程的输出帧区间生成独立文本，不依赖视频的烧录开关。
const { captionASS } = require('./caption-ass.cjs');
const { createTimeMap } = require('./runtime/automation.js');
const { captionDisplayEnd } = require('./runtime/caption-layer.js');
const { remapCaptions } = require('./runtime/editing.js');

function timestamp(frame, format, fps) {
  const seconds = Math.floor(frame / fps);
  const hours = Math.floor(seconds / 3600);
  const minutes = String(Math.floor(seconds / 60) % 60).padStart(2, '0');
  const clock = minutes + ':' + String(seconds % 60).padStart(2, '0');
  // 先取整帧，再向下取到文件格式的精度，避免结束时码超过选区末尾。
  const millis = Math.floor(((frame % fps) * 1000) / fps);
  if (format === 'srt')
    return `${String(hours).padStart(2, '0')}:${clock},${String(millis).padStart(3, '0')}`;
  return `${hours}:${clock}.${String(Math.floor(millis / 10)).padStart(2, '0')}`;
}

function srtText(editing, duration, { start, end }, fps) {
  const captions = remapCaptions(
    editing.captions,
    createTimeMap(undefined, duration, fps),
    createTimeMap(editing.automation, duration, fps)
  );
  const frame = (time) => Math.ceil(time * fps - 1e-6);
  const cues = [];
  for (const [index, caption] of captions.entries()) {
    const first = Math.max(start, frame(caption.start));
    const last = Math.min(end, frame(captionDisplayEnd(captions, index)));
    if (first >= last) continue;
    // SRT 空行是条目分隔符。保留原文换行，不引入画布排版的自动折行。
    const lines = caption.text.split(/\r\n?|\n/).filter((line) => line.trim());
    const range = `${timestamp(first - start, 'srt', fps)} --> ${timestamp(last - start, 'srt', fps)}`;
    cues.push([cues.length + 1, range, ...lines].join('\n'));
  }
  return cues.length ? cues.join('\n\n') + '\n' : '';
}

// captionASS 将整帧向下取到百分秒，误差小于 0.3 帧。先还原帧号再平移，不能直接减百分秒。
function assFrame(stamp, fps) {
  const [hours, minutes, seconds] = stamp.split(':').map(Number);
  return Math.round((hours * 3600 + minutes * 60 + seconds) * fps);
}

function assText(editing, duration, { start, end, width, height }, fps) {
  const script = captionASS(editing, duration, width, height, fps);
  const lines = [];
  let hasDialogue = false;
  for (const line of script.split('\n')) {
    const event = /^(Dialogue: \d+,)([^,]+),([^,]+),/.exec(line);
    if (!event) {
      lines.push(line);
      continue;
    }
    const [prefix, layer, from, to] = event;
    const first = Math.max(start, assFrame(from, fps));
    const last = Math.min(end, assFrame(to, fps));
    if (first >= last) continue;
    hasDialogue = true;
    const range = `${timestamp(first - start, 'ass', fps)},${timestamp(last - start, 'ass', fps)}`;
    lines.push(`${layer}${range},${line.slice(prefix.length)}`);
  }
  return hasDialogue ? lines.join('\n') : '';
}

function subtitleText(job, sourceTotal) {
  const { editing, delivery } = job;
  const { trackId = 'primary', format } = delivery.profile;
  const primary = trackId === 'primary';
  const captions = primary
    ? editing.captions
    : editing.caption_tracks?.find((track) => track.id === trackId)?.captions;
  if (!captions) throw Error('所选字幕轨不存在，请重新选择。');
  if (!captions.length) throw Error('所选字幕轨还没有字幕，请先添加字幕。');
  // 仅把目标轨作为单轨交给排版器，避免带入视频叠放、隐藏状态或其他语言的逐词时间。
  const selected = {
    automation: editing.automation,
    caption_style: primary ? editing.caption_style : { ...editing.caption_style, word_mode: 'sentence' },
    captions,
  };
  const render = format === 'ass' ? assText : srtText;
  const fps = job.timeline?.fps ?? 30;
  const text = render(selected, sourceTotal / fps, delivery, fps);
  if (!text) throw Error('所选区间内没有可导出的字幕，请调整导出范围。');
  return text;
}

module.exports = { subtitleText };
