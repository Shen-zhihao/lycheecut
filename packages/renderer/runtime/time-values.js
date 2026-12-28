/** Seconds are the wire format; accept readable timestamps at every input boundary.
 * This module is shared by the desktop editor, browser runtime and Node exporter.
 */
export function timeSeconds(value) {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) return value;
  if (typeof value !== 'string') throw Error('时间须为非负秒数或 分:秒.毫秒');
  const text = value.trim();
  if (/^\d+(?:\.\d+)?$/.test(text) && Number.isFinite(Number(text))) return Number(text);
  const parts = text.split(':');
  if (parts.length < 2 || parts.length > 3 || !/^\d+$/.test(parts[0]) || parts.slice(1, -1).some(p => !/^\d{1,2}$/.test(p) || Number(p) >= 60) || !/^\d{1,2}(?:\.\d+)?$/.test(parts.at(-1)) || Number(parts.at(-1)) >= 60)
    throw Error('时间格式为秒数、分:秒.毫秒或时:分:秒.毫秒，例如 01:50.500');
  const seconds = parts.reduce((sum, p) => sum * 60 + Number(p), 0);
  if (!Number.isFinite(seconds)) throw Error('时间数值过大');
  return seconds;
}

export function inspectTemplateTimes(manifest, input) {
  const params = { ...input }, errors = [];
  const label = key => manifest.params.find(p => p.key === key)?.label.split('（')[0] || key;
  const report = (key, row, error) => errors.push(`${label(key)}${row ? `第 ${row} 行` : ''}：${error.message}`);
  const field = (key, convert) => {
    if (params[key] === undefined) return;
    try { params[key] = convert(params[key]); } catch (error) { report(key, 0, error); }
  };
  const rangeKeys = new Set(manifest.params.filter(p => ['cues', 'ranges'].includes(p.type)).map(p => p.key));
  const extra = { 'talking-notes': ['chapters', 'labels'], 'talking-chapters': ['chapters', 'key_lines'], 'multicam-talk': ['cards'], 'word-captions': ['words'] };
  for (const key of extra[manifest.id] || []) rangeKeys.add(key);
  for (const def of manifest.params) if (def.type === 'time') field(def.key, timeSeconds);
  const rows = (key, convert) => field(key, value => {
    if (typeof value !== 'string') throw Error('须为逐行文字');
    return value.split(/\r?\n/).map((line, i) => {
      if (!line.trim()) return line;
      try { return convert(line.trim()); } catch (error) { report(key, i + 1, error); return line; }
    }).join('\n');
  });
  for (const key of rangeKeys) rows(key, line => {
    const m = /^(\S+)\s+(\S+)([\s\S]*)$/.exec(line);
    if (!m) throw Error('请填写开始时间和结束时间');
    const start = timeSeconds(m[1]), end = timeSeconds(m[2]);
    if (end <= start) throw Error('结束时间须晚于开始时间');
    return `${start} ${end}${m[3]}`;
  });
  if (manifest.id === 'multicam-talk') rows('cuts', line => {
    const m = /^(\S+)\s+(main|punch|close|wide)$/.exec(line);
    if (!m) throw Error('请填写切换时间及 main / punch / close / wide 机位');
    return `${timeSeconds(m[1])} ${m[2]}`;
  });
  const listKey = manifest.id === 'talking-chapters' ? 'cuts' : manifest.id === 'word-captions' ? 'punch_times' : null;
  if (listKey) field(listKey, value => String(value).trim() ? String(value).trim().split(/[\s,]+/).map(timeSeconds).join(' ') : '');
  if (manifest.id === 'pip-lineart') field('scenes', value => {
    const items = typeof value === 'string' ? JSON.parse(value) : value;
    if (!Array.isArray(items)) throw Error('场景须为数组');
    const result = items.map((scene, i) => {
      try {
        const start = timeSeconds(scene.start), end = timeSeconds(scene.end);
        if (end <= start) throw Error('结束时间须晚于开始时间');
        return { ...scene, start, end };
      } catch (error) { report('scenes', i + 1, error); return scene; }
    });
    return typeof value === 'string' ? JSON.stringify(result) : result;
  });
  return { params, errors };
}

export function normalizeTemplateTimes(manifest, input) {
  const result = inspectTemplateTimes(manifest, input);
  if (result.errors.length) throw Error(result.errors.join('；'));
  return result.params;
}

export function resolveTemplateCanvas(manifest, params = {}) {
  const base = manifest?.canvas || { width: 1080, height: 1920, fps: 30 };
  const aspect = Array.isArray(manifest?.params) && manifest.params.find(p => p.key === 'aspect_ratio');
  if (aspect) {
    const ratio = params?.aspect_ratio ?? aspect.default;
    const longEdge = Math.max(base.width, base.height);
    const shortEdge = Math.min(base.width, base.height);
    if (ratio === '3:4') return { width: shortEdge, height: Math.round(shortEdge * 2 / 3) * 2, fps: base.fps };
    if (ratio === '16:9') return { width: longEdge, height: shortEdge, fps: base.fps };
    if (ratio === '9:16') return { width: shortEdge, height: longEdge, fps: base.fps };
  }
  return { ...base };
}
