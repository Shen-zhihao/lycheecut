// 将预览使用的完整字幕排版和逐词显示区间写入 ASS。
const { normalizeEditing, remapCaptions } = require('./runtime/editing.js');
const { createTimeMap } = require('./runtime/automation.js');
const {
  captionDisplayEnd,
  captionFont,
  captionLayout,
  captionPhases,
} = require('./runtime/caption-layer.js');
function timestamp(t, fps = 30) {
  const n = Math.max(0, Math.floor((Math.ceil(t * fps - 1e-6) * 100) / fps));
  return `${Math.floor(n / 360000)}:${String(Math.floor(n / 6000) % 60).padStart(2, '0')}:${String(Math.floor(n / 100) % 60).padStart(2, '0')}.${String(n % 100).padStart(2, '0')}`;
}
const bgr = (hex) => hex.slice(5, 7) + hex.slice(3, 5) + hex.slice(1, 3);
const color = (hex) => '&H00' + bgr(hex);
const escape = (text) =>
  text.replace(/\\/g, '\\\\').replace(/\{/g, '\\{').replace(/\}/g, '\\}').replace(/\r?\n/g, '\\N');
function phaseText(text, phase, style) {
  if (!phase.effect) return escape(text);
  const before = escape(text.slice(0, phase.from));
  const focus = escape(text.slice(phase.from, phase.to));
  // BorderStyle 3 把描边色用作整句底色。只隐藏字面才能让底色保持整句宽度。
  if (phase.effect === 'hidden')
    return before + (style.background ? '{\\1a&HFF&}' : '{\\alpha&HFF&}') + focus;
  const foreground = (hex) => '{\\1c&H' + bgr(hex) + '&}';
  return (
    before +
    foreground(style.highlight_color) +
    focus +
    foreground(style.color) +
    escape(text.slice(phase.to))
  );
}

function captionASS(editing, sourceDuration, width, height, fps = 30) {
  const data = normalizeEditing(editing),
    identity = createTimeMap(undefined, sourceDuration, fps),
    map = createTimeMap(data.automation, sourceDuration, fps),
    style = data.caption_style;
  const captions = remapCaptions(data.captions, identity, map),
    font = style.font_size;
  const events = captions.flatMap((caption, index) => {
    const displayEnd = captionDisplayEnd(captions, index);
    if (timestamp(caption.start, fps) === timestamp(displayEnd, fps)) return [];
    const layout = captionLayout(caption.text, style, width, height);
    const position = '{\\pos(' + layout.x + ',' + layout.y + ')\\fs' + layout.size + '}';
    const rows = [];
    for (const phase of captionPhases(caption, displayEnd, style, layout.text)) {
      const start = timestamp(phase.start, fps);
      const end = timestamp(phase.end, fps);
      if (start === end) continue;
      rows.push(
        'Dialogue: 0,' +
          start +
          ',' +
          end +
          ',Default,,0,0,0,,' +
          position +
          phaseText(layout.text, phase, style)
      );
    }
    return rows;
  });
  return (
    `[Script Info]\nScriptType: v4.00+\nPlayResX: ${width}\nPlayResY: ${height}\nWrapStyle: 2\nScaledBorderAndShadow: yes\n[V4+ Styles]\nFormat: Name,Fontname,Fontsize,PrimaryColour,SecondaryColour,OutlineColour,BackColour,Bold,Italic,Underline,StrikeOut,ScaleX,ScaleY,Spacing,Angle,BorderStyle,Outline,Shadow,Alignment,MarginL,MarginR,MarginV,Encoding\nStyle: Default,${captionFont},${font},${color(style.color)},${color(style.color)},${color(style.outline_color)},&H66000000,-1,0,0,0,100,100,0,0,${style.background ? 3 : 1},${style.outline_width},0,5,${Math.round(width * 0.07)},${Math.round(width * 0.07)},0,1\n[Events]\nFormat: Layer,Start,End,Style,Name,MarginL,MarginR,MarginV,Effect,Text\n` +
    events.join('\n') +
    '\n'
  );
}
module.exports = { captionASS };
