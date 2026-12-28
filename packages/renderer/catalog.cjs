const fs = require('node:fs');
const path = require('node:path');
const { normalizeTemplateTimes, resolveTemplateCanvas } = require('./runtime/time-values.js');
const ID = /^[a-z][a-z0-9-]{1,63}$/;
function templateDirectory(id, override) {
  if (!ID.test(id || '')) throw Error('模板标识无效');
  return override ? path.resolve(override) : path.resolve(__dirname, '../templates', id);
}
function loadManifest(id, override) {
  const directory = templateDirectory(id, override);
  const m = JSON.parse(fs.readFileSync(path.join(directory, 'manifest.json'), 'utf8'));
  if (m.id !== id || !Array.isArray(m.params) || !Array.isArray(m.slots)) throw Error('模板清单无效');
  const { width, height, fps } = m.canvas || {};
  if (![width, height, fps].every(Number.isSafeInteger) || width < 16 || height < 16 || width > 4096 || height > 4096 || fps < 1 || fps > 60 || width % 2 || height % 2) throw Error('模板画幅无效');
  return m;
}
function parameterValues(manifest, input, { requireContent = true } = {}) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('模板参数须为 JSON 对象');
  input = normalizeTemplateTimes(manifest, input);
  const out = {};
  for (const p of manifest.params) {
    let v = Object.hasOwn(input, p.key) ? input[p.key] : p.default;
    if (v === undefined) continue;
    if (['number', 'time'].includes(p.type) && (typeof v !== 'number' || !Number.isFinite(v) || p.min !== undefined && v < p.min || p.max !== undefined && v > p.max)) throw Error(`${p.label}超出允许范围`);
    if (p.type === 'boolean' && typeof v !== 'boolean') throw Error(`${p.label}须为开关值`);
    if (p.type === 'color' && !/^#[a-f0-9]{6}$/i.test(v)) throw Error(`${p.label}须为颜色值`);
    if (p.type === 'select' && p.options && !p.options.some(x => (typeof x === 'object' ? x.value : x) === v)) throw Error(`${p.label}选项无效`);
    if (p.type === 'text' && (typeof v !== 'string' || p.max_length && [...v].length > p.max_length)) throw Error(`${p.label}文字过长或格式无效`);
    if (p.editor_schema || p.type === 'scenes') {
      let data = v; if (typeof data === 'string') { try { data = JSON.parse(data); } catch { throw Error(`${p.label}需要有效的 JSON`); } }
      if (p.type === 'scenes' || p.editor_schema?.type === 'array') { if (!Array.isArray(data) || data.length > 2000) throw Error(`${p.label}需要数组，最多 2000 项`); }
      v = p.type === 'textarea' ? JSON.stringify(data) : data;
    }
    out[p.key] = v;
  }
  if (requireContent) {
    const required = { 'data-steps': ['points'], 'kinetic-poster': ['poster'], 'whiteboard': ['steps'], 'flat-science': ['scenes'], 'word-captions': ['words'], 'pip-lineart': ['scenes'] }[manifest.id] || [];
    for (const key of required) { const v = out[key]; if (!v || v === '[]' || Array.isArray(v) && !v.length) throw Error(`请先填写${manifest.params.find(x => x.key === key)?.label || key}`); }
    if (manifest.id === 'data-steps') {
      const rows = String(out.points).split(/\r?\n/).filter(x => x.trim());
      if (rows.length < 2 || rows.some(r => {const v=r.split('|').map(Number);return v.length!==2||!v.every(Number.isFinite)})) throw Error('数据阶梯至少需要两个有效数据点');
    }
    if (manifest.id === 'word-captions') {
      const rows = String(out.words).split(/\r?\n/).filter(x => x.trim());
      if (!rows.length || rows.some(x => { const m=x.trim().match(/^(\d+(?:\.\d+)?)\s+(\d+(?:\.\d+)?)\s+(.+)$/);return !m||Number(m[2])<=Number(m[1]); })) throw Error('请导入真实逐词时间戳，每行：开始秒 结束秒 文字');
    }
  }
  return out;
}
module.exports = { loadManifest, templateDirectory, parameterValues, resolveTemplateCanvas };
