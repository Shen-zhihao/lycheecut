// Development import only. Never ships dev samples or private template guides.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
const { filesAt, packageHash } = createRequire(import.meta.url)('../packages/renderer/template-install.cjs');
const root = path.resolve(import.meta.dirname, '..');
const source = path.join(root, 'dev/templates');
const dest = path.join(root, 'packages/templates');
const privateDir = path.join(root, 'server/ai/editing/templates');
const read = p => JSON.parse(fs.readFileSync(p, 'utf8').replace(/^\uFEFF/, ''));
const write = (p, v) => { fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, JSON.stringify(v, null, 2) + '\n'); };
function structure(value, key = '') {
  if (Array.isArray(value)) return { type: 'array', items: value.length ? structure(value[0]) : { type: 'string' } };
  if (value && typeof value === 'object') return { type: 'object', properties: Object.fromEntries(Object.entries(value).map(([k, v]) => [k, structure(v, k)])) };
  if (typeof value === 'number') return { type: 'number', default: value };
  if (typeof value === 'boolean') return { type: 'boolean', default: value };
  return { type: 'string', ...(key === 'type' || key === 'kind' || key === 'shape' ? { default: value } : {}) };
}
const catalog = [];
for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
  const folder = path.join(source, entry.name);
  if (!entry.isDirectory() || !fs.existsSync(path.join(folder, 'manifest.json'))) continue;
  const m = read(path.join(folder, 'manifest.json'));
  if (m.id === 'word-captions' && !m.params.some(p => p.key === 'subtitles_enabled')) m.params.push({ key: 'subtitles_enabled', type: 'boolean', label: '显示逐词字幕', group: '字幕', default: false });
  if (m.id !== entry.name || !/^[a-z][a-z0-9-]{1,63}$/.test(m.id)) throw Error('Invalid template ID');
  for (const forbidden of ['ai', 'ai_guide', 'system_prompt']) delete m[forbidden];
  const parameters = {};
  for (const p of m.params) {
    if (['text', 'textarea', 'cues', 'ranges', 'scenes'].includes(p.type)) {
      let sample = p.default;
      if (typeof sample === 'string') { try { sample = JSON.parse(sample); } catch { } }
      if (Array.isArray(sample) || sample && typeof sample === 'object') {
        p.editor_schema = structure(sample);
        p.default = Array.isArray(sample) ? [] : {};
        // Templates consume JSON text in textarea parameters, array in scenes.
        if (p.type === 'textarea') p.default = JSON.stringify(p.default);
      } else p.default = '';
    }
    if (p.key === 'subtitles_enabled') p.default = false;
    parameters[p.key] = (p.type === 'textarea' && p.editor_schema ? { type: 'string', contentMediaType: 'application/json', contentSchema: p.editor_schema } : p.editor_schema) || { type: p.type === 'boolean' ? 'boolean' : ['number', 'time'].includes(p.type) ? 'number' : p.type === 'scenes' ? 'array' : 'string' };
  }
  const out = path.join(dest, m.id);
  fs.mkdirSync(out, { recursive: true });
  for (const name of ['template.js', 'template.css', 'icons.js', 'assets']) {
    const p = path.join(folder, name);
    if (fs.existsSync(p)) fs.cpSync(p, path.join(out, name), { recursive: true });
  }
  write(path.join(out, 'manifest.json'), m);
  if (m.id === 'word-captions') {
    const file = path.join(out, 'template.js');
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace("if (g !== active)", "if (params.subtitles_enabled !== true || g !== active)"));
  }
  write(path.join(out, 'params.schema.json'), { type: 'object', additionalProperties: false, properties: parameters });
  const originalGuide = path.join(folder, 'guide.private.json');
  const guide = fs.existsSync(originalGuide) ? read(originalGuide) : { instructions: fs.readFileSync(path.join(folder, 'SPEC.md'), 'utf8') };
  write(path.join(privateDir, m.id + '.json'), guide);
  catalog.push({ ...m, package_hash: packageHash(filesAt(out)) });
}
fs.cpSync(path.join(source, '_shared'), path.join(dest, '_shared'), { recursive: true });
write(path.join(dest, 'catalog.json'), { version: 1, templates: catalog });
process.stdout.write(`已提取 ${catalog.length} 套公开模板，私有指导独立保存；未复制演示素材或抽帧图片。\n`);
