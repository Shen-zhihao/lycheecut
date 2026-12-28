// 字幕原时码供编辑和按句剪切使用。预览与烧录只裁短显示区间。
export function captionDisplayEnd(captions, index) {
  return Math.min(captions[index].end, captions[index + 1]?.start ?? Infinity);
}

export const captionFont = 'Noto Sans SC';

export function captionLayout(text, style, width, height) {
  const margin = Math.max(style.outline_width, style.background ? 14 : 0);
  const safeWidth = Math.max(1, width * 0.86 - 2 * margin);
  const safeHeight = Math.max(1, height * 0.9 - 2 * margin);
  const lines = [];
  let widest = 0;
  for (const paragraph of text.split(/\r\n?|\n/)) {
    let line = '';
    let units = 0;
    for (const character of paragraph) {
      const advance = /[a-z0-9 .,;:!?]/.test(character) ? 0.65 : 1;
      if (line && (units + advance) * style.font_size > safeWidth) {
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
  const size = Math.max(
    1,
    Math.floor(Math.min(style.font_size, safeWidth / Math.max(1, widest), safeHeight / (1.4 * lines.length)))
  );
  function center(percent, length, extent, safe) {
    const offset = Math.max(0, (safe - extent) / 2);
    return Math.round(length / 2 + Math.min(offset, Math.max(-offset, (percent / 100 - 0.5) * length)));
  }
  return {
    text: lines.join('\n'),
    size,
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

export function paintCaption(layer, captions, time, style, enabled) {
  // 与 ASS 的 30 fps 向上取整使用同一浮点容差，避免变速后整帧边界晚亮一帧。
  const now = time + 1e-6 / 30;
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
    layer.parentElement?.clientHeight || 1920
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
    top: layout.y + 'px',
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
    padding: style.background ? '8px 14px' : '0',
    pointerEvents: 'none',
  });
}
