// 字幕原时码供编辑和按句剪切使用。预览与烧录只裁短显示区间。
import { captionDefaults } from './editing.js';

export function captionDisplayEnd(captions, index) {
  return Math.min(captions[index].end, captions[index + 1]?.start ?? Infinity);
}

export const captionFont = 'Noto Sans SC';

// 仅在工程总开关打开后检查。没有字幕的轨道不占行，句间空档则保持该轨位置。
export function visibleCaptionTracks(editing) {
  const tracks = [];
  const style = { ...captionDefaults, ...editing.caption_style };
  if (editing.caption_primary_enabled !== false && editing.captions?.length)
    tracks.push({ id: 'primary', captions: editing.captions, style });
  for (const track of editing.caption_tracks ?? []) {
    if (track.enabled === true && track.captions.length)
      tracks.push({ id: track.id, captions: track.captions, style: { ...style, word_mode: 'sentence' } });
  }
  // 同一段字幕来自不同选区时，行位也必须参与成片缓存标识。
  if (editing.captionRowLayout) {
    for (const track of tracks) Object.assign(track, editing.captionRowLayout.get(track.id));
  }
  return tracks;
}

export function hasVisibleCaptions(editing) {
  return visibleCaptionTracks(editing).length > 0;
}

// 每条轨仅在装载或更新字幕时分配一次行位。预览和 ASS 在该行的局部画布排字，
// 再把整行平移到同一个画面坐标，不能按当前帧有几句字幕重新居中。
export function captionRows(tracks, width, height) {
  if (tracks.length < 2) return tracks.map((track) => ({ ...track, height, offset: 0 }));
  const top = Math.ceil(height * 0.05);
  const safeHeight = height - 2 * top;
  const limit = Math.floor(safeHeight / tracks.length / 2);
  // 很小的画布上，不能仅缩小文字而让描边和底色侵入相邻轨。
  const outline = Math.min(tracks[0].style.outline_width, Math.floor(limit / 2), Math.floor(width / 5));
  const radii = tracks.map(({ captions, style }) => {
    const margin = Math.max(style.outline_width, style.background ? 14 : 0);
    let radius = 0;
    for (const caption of captions) {
      const { text, size } = captionLayout(caption.text, style, width, height);
      radius = Math.max(radius, Math.ceil(text.split('\n').length * 0.7 * size + margin));
      if (radius >= limit) return limit;
    }
    return radius;
  });
  const stackHeight = radii.reduce((sum, radius) => sum + 2 * radius, 0);
  const anchor = Math.round((tracks[0].style.y / 100) * height) + radii[0];
  let bottom = Math.max(top + stackHeight, Math.min(height - top, anchor));
  return tracks.map((track, index) => {
    const radius = radii[index];
    // 局部画布也保留上下各 5%。只对最终坐标取整，提前向上取整会让相邻底色相交。
    const rowHeight = (2 * radius) / 0.9;
    const offset = bottom - radius - Math.round(rowHeight / 2);
    bottom -= 2 * radius;
    return { ...track, style: { ...track.style, outline_width: outline, y: 50 }, height: rowHeight, offset };
  });
}

export function captionLayout(text, style, width, height) {
  const horizontal = style.background ? Math.min(14, Math.floor(width / 5)) : 0;
  const vertical = style.background ? Math.min(14, Math.floor(height / 5)) : 0;
  const safeWidth = Math.max(1, width * 0.86 - 2 * Math.max(horizontal, style.outline_width));
  const safeHeight = Math.max(1, height * 0.9 - 2 * Math.max(vertical, style.outline_width));
  const paragraphs = text.split(/\r\n?|\n/);
  // 画幅较小时，缩字号后继续沿用原字号的折行会挤掉整条译文。按实际字号重新折行，
  // 文字顺序和原有换行保持不变，逐词偏移仍然以整句计算。
  function wrap(size) {
    const lines = [];
    let widest = 0;
    for (const paragraph of paragraphs) {
      let line = '';
      let units = 0;
      for (const character of paragraph) {
        const narrow = /[a-z0-9 .,;:!?]/.test(character) && character !== 'm' && character !== 'w';
        const advance = narrow ? 0.65 : 1;
        if (line && (units + advance) * size > safeWidth) {
          lines.push(line);
          line = '';
          units = 0;
        }
        line += character;
        units += advance;
        widest = Math.max(widest, units);
      }
      lines.push(line);
    }
    return { lines, widest };
  }
  let size = Math.floor(style.font_size);
  let layout = wrap(size);
  if (layout.lines.length * 1.4 * size > safeHeight || layout.widest * size > safeWidth) {
    let lower = 1;
    let upper = size - 1;
    while (lower < upper) {
      const candidate = Math.ceil((lower + upper) / 2);
      const { lines, widest } = wrap(candidate);
      if (lines.length * 1.4 * candidate <= safeHeight && widest * candidate <= safeWidth) lower = candidate;
      else upper = candidate - 1;
    }
    size = lower;
    layout = wrap(size);
    // 极小画幅或大量显式换行即使按 1 像素排版仍会越界。保留原文和换行，按剩余行高等比缩小。
    if (size === 1 && layout.lines.length * 1.4 > safeHeight) {
      size = safeHeight / (layout.lines.length * 1.4);
    }
  }
  const { lines, widest } = layout;
  function center(percent, length, extent, safe) {
    const offset = Math.max(0, (safe - extent) / 2);
    return Math.round(length / 2 + Math.min(offset, Math.max(-offset, (percent / 100 - 0.5) * length)));
  }
  return {
    text: lines.join('\n'),
    size,
    padding: style.background ? Math.min(8, vertical) + 'px ' + horizontal + 'px' : '0',
    x: center(style.x, width, widest * size, safeWidth),
    y: center(style.y, height, lines.length * 1.4 * size, safeHeight),
  };
}

// 预览和 ASS 共用半开区间。始终先排整句，逐词显现只遮住尚未读到的部分。
export function* captionPhases(caption, end, style, text) {
  const timing = caption.word_timing;
  const reveal = style.word_mode === 'reveal';
  if (
    (!reveal && style.word_mode !== 'highlight') ||
    !timing?.words.length ||
    timing.start !== caption.start ||
    timing.end !== caption.end ||
    timing.words.map((word) => word.text).join('') !== caption.text
  ) {
    yield { start: caption.start, end };
    return;
  }
  let previous = caption.start;
  let offset = 0;
  for (const [index, word] of timing.words.entries()) {
    if (!reveal && previous < word.start) yield { start: previous, end: Math.min(end, word.start) };
    if (word.start >= end) return;
    // 自动折行与原文换行都不占词的字数，切片使用与 JS 字符串相同的 UTF-16 偏移。
    const from = offset;
    let remaining = word.text.replace(/[\r\n]/g, '').length;
    while (remaining && offset < text.length) {
      if (text[offset++] !== '\n') remaining--;
    }
    if (reveal) {
      const next = timing.words[index + 1];
      if (!next) yield { start: word.start, end };
      else
        yield {
          start: word.start,
          end: Math.min(next.start, end),
          effect: 'hidden',
          from: offset,
          to: text.length,
        };
    } else {
      previous = Math.min(word.end, end);
      yield { start: word.start, end: previous, effect: 'highlight', from, to: offset };
      if (previous >= end) return;
    }
  }
  if (!reveal && previous < end) yield { start: previous, end };
}

export function paintCaption(layer, captions, time, style, enabled, { height, offset = 0, fps = 30 } = {}) {
  // 与 ASS 向上取整使用同一浮点容差，避免变速后整帧边界晚亮一帧。
  const now = time + 1e-6 / fps;
  const index = enabled
    ? captions.findIndex(
        (caption, position) => now >= caption.start && now < captionDisplayEnd(captions, position)
      )
    : -1;
  layer.hidden = index < 0;
  if (index < 0) return;
  const layout = captionLayout(
    captions[index].text,
    style,
    layer.parentElement?.clientWidth || 1080,
    height ?? (layer.parentElement?.clientHeight || 1920)
  );
  let phase;
  for (const interval of captionPhases(
    captions[index],
    captionDisplayEnd(captions, index),
    style,
    layout.text
  )) {
    if (now >= interval.start && now < interval.end) {
      phase = interval;
      break;
    }
  }
  if (!phase) {
    layer.hidden = true;
    return;
  }
  if (phase.effect) {
    const span = layer.ownerDocument.createElement('span');
    span.textContent = layout.text.slice(phase.from, phase.to);
    if (phase.effect === 'hidden') span.style.visibility = 'hidden';
    else span.style.color = style.highlight_color;
    layer.replaceChildren(layout.text.slice(0, phase.from), span, layout.text.slice(phase.to));
  } else layer.textContent = layout.text;
  Object.assign(layer.style, {
    position: 'absolute',
    zIndex: '10000',
    left: layout.x + 'px',
    top: layout.y + offset + 'px',
    transform: 'translate(-50%,-50%)',
    width: 'max-content',
    textAlign: 'center',
    whiteSpace: 'pre',
    fontFamily: '"' + captionFont + '",sans-serif',
    fontSize: layout.size + 'px',
    fontWeight: '700',
    lineHeight: '1.4',
    color: style.color,
    webkitTextStroke: 2 * style.outline_width + 'px ' + style.outline_color,
    paintOrder: 'stroke fill',
    background: style.background ? 'rgba(0,0,0,.65)' : 'transparent',
    borderRadius: '8px',
    padding: layout.padding,
    pointerEvents: 'none',
  });
}
