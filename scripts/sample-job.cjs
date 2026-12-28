'use strict';
// 明确使用已提供的成功参数；此脚本不做模型分析、不上传素材。
const fs = require('node:fs');
const path = require('node:path');
const { spawn } = require('node:child_process');
const root = path.resolve(__dirname, '..');
const mappingFile = path.join(root, 'dev/examples/short/mapping.json');
if (!fs.existsSync(mappingFile)) {
  console.error('本机没有短片素材。请在桌面导入自己的视频及参数；测试素材不随 Git 分发。');
  process.exit(1);
}
const mapping = JSON.parse(fs.readFileSync(mappingFile, 'utf8').replace(/^\uFEFF/, ''));
const input = path.resolve(root, mapping.sourceVideo);
if (!input.startsWith(root + path.sep) || !fs.existsSync(input)) throw new Error('测试素材路径无效');
const paramsFile = path.resolve(root, mapping.params);
if (!paramsFile.startsWith(root + path.sep)) throw new Error('测试参数路径无效');
const saved = JSON.parse(fs.readFileSync(paramsFile, 'utf8').replace(/^\uFEFF/, ''));
const runDir = path.join(root, 'runtime', 'sample', new Date().toISOString().replace(/[:.]/g, '-'));
fs.mkdirSync(runDir, { recursive: true });
const job = {
  schema_version: 1,
  template_id: 'pip-lineart',
  renderer_version: '0.1.0',
  assets: { main: { path: input, kind: 'video', sha256: mapping.sourceSha256 } },
  params: { ...saved.params, subtitles_enabled: false },
  output: { path: path.join(runDir, 'lycheecut.mp4'), width: 1080, height: 1920, fps: 30 },
  options: { subtitles: false, watermark: { display: false, metadata: false }, profile: 'balanced' },
};
const jobFile = path.join(runDir, 'compose.json');
fs.writeFileSync(jobFile, JSON.stringify(job, null, 2) + '\n');
console.log(`合成任务：${jobFile}`);
if (process.argv.includes('--export')) {
  const child = spawn(process.execPath, [path.join(root, 'packages/renderer/cli.cjs'), '--job', jobFile], {
    cwd: root,
    stdio: 'inherit',
    windowsHide: true,
  });
  child.once('error', (error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
  child.once('close', (code) => {
    process.exitCode = code ?? 1;
  });
}
