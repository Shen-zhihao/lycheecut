// 校验工程编辑配置，并在源时间与输出时间之间映射字幕和模板。
import { extendedOutput, extendedSource, normalizeAutomation } from './automation.js';
import { normalizeTemplateTimes, timeSeconds } from './time-values.js';
export const captionDefaults = {
  font_size: 48,
  color: '#FFFFFF',
  x: 50,
  y: 88,
  outline_width: 3,
  outline_color: '#000000',
  background: false,
};
export const captionHighlightColor = '#FFD54A';
// 工程级字幕开关独立于模板 manifest；模板未声明此字段也不能丢弃。
export function projectSubtitleEnabled(current, given = {}) {
  if (Object.hasOwn(given, 'subtitles_enabled')) {
    if (typeof given.subtitles_enabled !== 'boolean') throw Error('字幕显示开关须为布尔值');
    return given.subtitles_enabled;
  }
  return current === true;
}
// 字幕可能由文稿、助手或剪切操作单独改写。旧词表不再匹配时只丢弃词时间。
function readWordTiming(caption, timing) {
  if (
    !timing ||
    timing.start !== caption.start ||
    timing.end !== caption.end ||
    !Array.isArray(timing.words) ||
    !timing.words.length ||
    timing.words.length > caption.text.length
  )
    return;
  let previous = caption.start;
  let offset = 0;
  const words = [];
  for (const word of timing.words) {
    if (
      word?.level !== 'token' ||
      !Number.isFinite(word.start) ||
      !Number.isFinite(word.end) ||
      word.start < previous ||
      word.end <= word.start ||
      word.end > caption.end ||
      typeof word.text !== 'string' ||
      !word.text.trim() ||
      !caption.text.startsWith(word.text, offset)
    )
      return;
    words.push({ start: word.start, end: word.end, text: word.text, level: 'token' });
    previous = word.end;
    offset += word.text.length;
  }
  if (offset === caption.text.length) return { start: caption.start, end: caption.end, words };
}

export function normalizeCaptions(value = [], duration = 7200) {
  if (!Array.isArray(value) || value.length > 2000) throw Error('完整字幕须为数组，最多 2000 句');
  const ids = new Set();
  return value
    .map((item, i) => {
      const start = timeSeconds(item?.start),
        end = timeSeconds(item?.end),
        id = typeof item.id === 'string' ? item.id : `caption_${i}`;
      if (
        !/^[a-zA-Z0-9_-]{1,100}$/.test(id) ||
        ids.has(id) ||
        start >= duration ||
        end <= start ||
        end > duration + 0.05 ||
        typeof item.text !== 'string' ||
        !item.text.trim() ||
        item.text.length > 2000
      )
        throw Error(`第 ${i + 1} 句字幕的文字、起止时间或标识无效`);
      ids.add(id);
      const caption = { id, start, end: Math.min(duration, end), text: item.text };
      const timing = readWordTiming(caption, item.word_timing);
      if (timing) caption.word_timing = timing;
      return caption;
    })
    .sort((a, b) => a.start - b.start);
}
export const maxLanguageCaptionTracks = 4;
export function normalizeCaptionTracks(value) {
  if (!Array.isArray(value) || value.length > maxLanguageCaptionTracks)
    throw Error('附加语言字幕最多 4 轨。');
  const ids = new Set(['primary']);
  return Array.from(value, (track, index) => {
    const position = `第 ${index + 1} 条语言字幕轨`;
    if (!track || typeof track !== 'object' || Array.isArray(track)) throw Error(position + '格式无效。');
    const { id, language, label, enabled, captions } = track;
    if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,100}$/.test(id) || ids.has(id))
      throw Error(position + '标识无效或重复。');
    ids.add(id);
    if (typeof language !== 'string' || !language || language.length > 35)
      throw Error(position + '请填写有效的语言代码，例如 zh-Hans 或 en。');
    try {
      Intl.getCanonicalLocales(language);
    } catch {
      throw Error(position + '语言代码无效，请使用 zh-Hans 或 en 等格式。');
    }
    if (
      typeof label !== 'string' ||
      !label.trim() ||
      label.length > 64 ||
      /[\p{Cc}\u2028\u2029]/u.test(label)
    )
      throw Error(position + '标签须为 1 至 64 个字符，不能换行。');
    if (typeof enabled !== 'boolean') throw Error(position + '显示开关须为布尔值。');
    if (!Array.isArray(captions)) throw Error(position + '缺少字幕列表。');
    // 主轨兼容旧工程的片尾容差。新增轨不允许因容差静默截短原时码。
    if (captions.some((caption) => timeSeconds(caption?.end) > 7200))
      throw Error(position + '结束时间不能超过 2 小时。');
    return { id, language, label, enabled, captions: normalizeCaptions(captions) };
  });
}
export function normalizeEditing(value = {}) {
  if (value == null) value = {};
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw Error('工程编辑配置格式无效');
  const style = { ...captionDefaults, ...value.caption_style };
  for (const [key, min, max] of [
    ['font_size', 18, 120],
    ['x', 5, 95],
    ['y', 5, 95],
    ['outline_width', 0, 12],
  ])
    if (!Number.isFinite(style[key]) || style[key] < min || style[key] > max)
      throw Error('字幕样式数值超出范围');
  if (
    !/^#[a-f0-9]{6}$/i.test(style.color) ||
    !/^#[a-f0-9]{6}$/i.test(style.outline_color) ||
    typeof style.background !== 'boolean'
  )
    throw Error('字幕颜色或背景格式无效');
  const captionStyle = Object.fromEntries(Object.keys(captionDefaults).map((key) => [key, style[key]]));
  if (style.word_mode !== undefined) {
    if (!['sentence', 'highlight', 'reveal'].includes(style.word_mode)) throw Error('字幕显示方式无效');
    captionStyle.word_mode = style.word_mode;
  }
  if (style.highlight_color !== undefined || style.word_mode === 'highlight') {
    const highlight = style.highlight_color === undefined ? captionHighlightColor : style.highlight_color;
    if (typeof highlight !== 'string' || !/^#[a-f0-9]{6}$/i.test(highlight))
      throw Error('字幕高亮颜色格式无效');
    captionStyle.highlight_color = highlight;
  }
  if (value.caption_primary_enabled !== undefined && typeof value.caption_primary_enabled !== 'boolean')
    throw Error('主字幕显示开关须为布尔值。');
  return {
    automation: normalizeAutomation(value.automation),
    captions: normalizeCaptions(value.captions),
    ...(value.caption_primary_enabled !== undefined && {
      caption_primary_enabled: value.caption_primary_enabled,
    }),
    ...(value.caption_tracks !== undefined && {
      caption_tracks: normalizeCaptionTracks(value.caption_tracks),
    }),
    caption_style: captionStyle,
  };
}
// Gemini's scene and layer times refer to spoken content in the analysis video.
function reanchorDrawingScenes(scenes, from, to, clip) {
  const map = (time) => extendedOutput(to, extendedSource(from, time));
  const limit = clip ? Math.min(to.duration, 600) : 600;
  return scenes.flatMap((scene) => {
    const start = map(scene.start),
      end = Math.min(limit, map(scene.end));
    if (end < start + 0.2) return [];
    if (Array.isArray(scene.layers)) {
      const layers = scene.layers.flatMap((layer) => {
        const sourceStart = scene.start + layer.at;
        const layerStart = map(sourceStart);
        if (end - layerStart < 0.05 - 1e-8) return [];
        const duration = Math.min(
          10,
          Math.max(0.05, map(sourceStart + layer.duration) - layerStart),
          Math.max(0.05, end - layerStart)
        );
        return [{ ...layer, at: Math.max(0, layerStart - start), duration }];
      });
      return layers.length ? [{ ...scene, start, end, layers }] : [];
    }
    return Array.isArray(scene.nodes) && scene.nodes.length ? [{ ...scene, start, end }] : [];
  });
}
/** Move effect starts through the source clock; retain each animation's own length. */
export function reanchorTemplate(manifest, input, from, to, { clip = true } = {}) {
  const p = normalizeTemplateTimes(manifest, input);
  if (manifest.duration.mode !== 'slot') return p;
  const at = (time) => to.toOutput(from.toSource(time));
  const range = (start, end) => {
    const next = at(start);
    return clip && next >= to.duration
      ? null
      : { start: next, end: clip ? Math.min(to.duration, next + end - start) : next + end - start };
  };
  const keys = new Set(manifest.params.filter((d) => ['cues', 'ranges'].includes(d.type)).map((d) => d.key));
  for (const key of {
    'talking-notes': ['chapters', 'labels'],
    'talking-chapters': ['chapters', 'key_lines'],
    'multicam-talk': ['cards'],
    'word-captions': ['words'],
  }[manifest.id] || [])
    keys.add(key);
  for (const key of keys)
    if (typeof p[key] === 'string')
      p[key] = p[key]
        .split(/\r?\n/)
        .flatMap((line) => {
          if (!line.trim()) return [];
          const m = /^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)([\s\S]*)$/.exec(line.trim());
          if (!m) throw Error('模板时间尚未规范化');
          const r = range(+m[1], +m[2]);
          return r ? [`${r.start} ${r.end}${m[3]}`] : [];
        })
        .join('\n');
  if (manifest.id === 'pip-lineart') {
    const a = typeof p.scenes === 'string' ? JSON.parse(p.scenes) : p.scenes;
    if (Array.isArray(a)) {
      const next = a.flatMap((s) => {
        const r = range(s.start, s.end);
        return r ? [{ ...s, ...r, ...(Array.isArray(s.at) ? { at: s.at.map(at) } : {}) }] : [];
      });
      p.scenes = typeof p.scenes === 'string' ? JSON.stringify(next) : next;
    }
  }
  if (manifest.id === 'gemini-lineart' && Array.isArray(p.scenes))
    p.scenes = reanchorDrawingScenes(p.scenes, from, to, clip);
  if (manifest.id === 'talking-card')
    for (const key of ['typing_start', 'fall_at', 'bars_start', 'highlight_start'])
      if (typeof p[key] === 'number') p[key] = at(p[key]);
  if (manifest.id === 'multicam-talk' && p.cuts)
    p.cuts = String(p.cuts)
      .split(/\r?\n/)
      .map((line) => line.replace(/^(\S+)/, (time) => String(at(Number(time)))))
      .join('\n');
  for (const key of manifest.id === 'talking-chapters'
    ? ['cuts']
    : manifest.id === 'word-captions'
      ? ['punch_times']
      : [])
    if (p[key])
      p[key] = String(p[key])
        .split(/[\s,]+/)
        .map((time) => at(Number(time)))
        .join(' ');
  return p;
}
export function remapCaptions(captions, from, to) {
  const at = (time) => to.toOutput(from.toSource(time));
  return captions.flatMap((caption) => {
    const start = at(caption.start),
      end = at(caption.end);
    if (end <= start) return [];
    const { word_timing, ...rest } = caption;
    const mapped = { ...rest, start, end };
    const timing = readWordTiming(caption, word_timing);
    if (timing) {
      // 全局曲线可能在一个词内变速，两个边界都要独立过同一条时间映射。
      const words = timing.words.map((word) => ({ ...word, start: at(word.start), end: at(word.end) }));
      if (words.every((word) => word.end > word.start)) mapped.word_timing = { start, end, words };
    }
    return [mapped];
  });
}
