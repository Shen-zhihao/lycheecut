'use strict';
const fs = require('node:fs');
const path = require('node:path');
const root = path.resolve(__dirname, '..');
const forbiddenKey = /^(ai|ai_guide|system_prompt|systemPrompt|api_key|apiKey|provider_credentials)$/;
const violations = [];
function scanObject(value, file, keys = []) {
  if (!value || typeof value !== 'object') return;
  for (const [key, child] of Object.entries(value)) {
    if (forbiddenKey.test(key)) violations.push(`${file}: 私有字段 ${[...keys, key].join('.')}`);
    scanObject(child, file, [...keys, key]);
  }
}
function walk(directory) {
  if (!fs.existsSync(directory)) return;
  for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
    if (/^(node_modules|target|dist|build|resources|\.browsers)$/.test(entry.name)) continue;
    const filename = path.join(directory, entry.name);
    if (entry.isDirectory()) walk(filename);
    else if (entry.name === 'manifest.json') scanObject(JSON.parse(fs.readFileSync(filename, 'utf8')), path.relative(root, filename));
    else if (/\.(cjs|mjs|js|ts|tsx|rs|html|json)$/.test(entry.name)) {
      const content = fs.readFileSync(filename, 'utf8');
      if (/(?:from\s*|require\s*\(|import\s*\()["'][^"']*(?:server[/\\]ai|dev[/\\]reference)/.test(content)) {
        violations.push(`${path.relative(root, filename)}: 引用了私有服务端或本地参考目录`);
      }
    }
  }
}
walk(path.join(root, 'client/src'));
walk(path.join(root, 'packages'));
const editorBoundaries = [
  'client/src/pages/smartEdit',
  'client/src/components/EditorProjectBar',
  'client/src/components/TimelineTimingTool.tsx',
  'client/src/components/CaptionEditor',
  'client/src/components/TemplateProperties.tsx',
  'client/src/components/GlobalTimingControls.tsx',
];
const coreBoundaries = [
  'client/src/domain/timeline',
  'client/src/domain/multitrack',
  'client/src/domain/timelineSpeech',
  'client/src/domain/timelineEditing',
  'client/src/domain/semanticEdit',
  'client/src/domain/editReceipts',
  'client/src/domain/editReview',
  'packages/editor-core/src',
  'packages/renderer/runtime',
];
const forbiddenEditorImport = /(?:from\s*|require\s*\(|import\s*\()\s*["'][^"']*(?:@\/hooks\/useAppController|@\/domain\/talking|@\/api\/talking|@\/lib\/talkingEdit)/;
const forbiddenCoreImport = /(?:from\s*|require\s*\(|import\s*\()\s*["'][^"']*(?:client\/src|server\/)/;
for (const entry of [...editorBoundaries, ...coreBoundaries]) {
  const target = path.join(root, entry);
  if (!fs.existsSync(target)) continue;
  const files = fs.statSync(target).isDirectory()
    ? fs.readdirSync(target, { recursive: true, withFileTypes: true }).filter(item => item.isFile()).map(item => path.join(item.parentPath, item.name))
    : [target];
  for (const file of files) {
    if (!/\.(cjs|mjs|js|ts|tsx)$/.test(file)) continue;
    const content = fs.readFileSync(file, 'utf8');
    if (forbiddenEditorImport.test(content) || (entry === 'packages/editor-core/src' && forbiddenCoreImport.test(content))) {
      violations.push(`${path.relative(root, file)}: 通用剪辑模块引用了产品控制器或口播业务`);
    }
  }
}
if (violations.length) { console.error(violations.join('\n')); process.exitCode = 1; }
else console.log('公开源码边界检查通过：模板无私有字段，客户端/共享包未导入服务端 AI 或 dev/reference，通用剪辑未依赖产品控制器或口播业务。此检查不替代发布包审计。');
