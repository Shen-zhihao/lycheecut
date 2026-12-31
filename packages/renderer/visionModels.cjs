// 仅在用户主动安装或选择分析功能时下载固定版本的视觉权重，MCP 只能读取已校验的副本。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { keyFor, plain } = require('./media-cache.cjs');
const { regular, status, ensureModelFile } = require('./modelFile.cjs');
const models = new Map([
  [
    'vision-portrait',
    {
      version: 'MODNet · FP32',
      repo: 'Xenova/modnet',
      revision: 'fa2fa546052fba4c08921230a26cc69a333fca12',
      files: [
        {
          name: 'model.onnx',
          file: 'onnx/model.onnx',
          bytes: 25888640,
          sha256: '07c308cf0fc7e6e8b2065a12ed7fc07e1de8febb7dc7839d7b7f15dd66584df9',
        },
      ],
    },
  ],
  [
    'vision-object',
    {
      version: 'U²-Netp',
      repo: 'BritishWerewolf/U-2-Netp',
      revision: '7112208dbac3a3642496c8d54e2f0f9bb3dc1dc8',
      files: [
        {
          name: 'model.onnx',
          file: 'onnx/model.onnx',
          bytes: 4574861,
          sha256: '309c8469258dda742793dce0ebea8e6dd393174f89934733ecc8b14c76f4ddd8',
        },
      ],
    },
  ],
  [
    'vision-scenes',
    {
      version: 'Chinese CLIP · INT8',
      repo: 'Xenova/chinese-clip-vit-base-patch16',
      revision: 'f26904860903e70e050b8f48255e5f48401816e9',
      files: [
        {
          name: 'model.onnx',
          file: 'onnx/model_quantized.onnx',
          bytes: 190842404,
          sha256: 'a2c2849329eafb24100acec5a9421a39f8cb445296444c5c98855b69e5e7a751',
        },
        {
          name: 'vocab.txt',
          file: 'vocab.txt',
          bytes: 109540,
          sha256: '45bbac6b341c319adc98a532532882e91a9cefc0329aa57bac9ae761c27b291c',
        },
      ],
    },
  ],
]);
// 绑定发布版本、权重和词表的固定摘要，无需为查询缓存安装或打开模型。
const sceneModelVersion = keyFor(models.get('vision-scenes'));
function directory(root, id) {
  if (!models.has(id)) throw Error('manifest');
  if (!root || !path.isAbsolute(root)) throw Error('storage');
  return plain(path.join(root, id));
}
async function inspect(root, id, signal) {
  const folder = directory(root, id);
  const { files, version } = models.get(id);
  const states = [];
  for (const spec of files) states.push(await status(path.join(folder, spec.name), spec, signal));
  const state = states.every((item) => item === 'ready')
    ? 'ready'
    : states.every((item) => item === 'missing')
      ? 'missing'
      : 'damaged';
  const bytes = files.reduce((sum, spec) => sum + spec.bytes, 0);
  return { id, state, version, bytes, downloadBytes: bytes };
}
async function installedVision(root, id, signal) {
  if ((await inspect(root, id, signal)).state !== 'ready') throw Error('not_ready');
  return directory(root, id);
}
async function ensureVision(root, id, signal, report) {
  const folder = directory(root, id);
  const { files, repo, revision } = models.get(id);
  const total = files.reduce((sum, spec) => sum + spec.bytes, 0);
  let finished = 0;
  for (const spec of files) {
    const url =
      'https://huggingface.co/' + repo + '/resolve/' + revision + '/' + spec.file + '?download=true';
    await ensureModelFile(folder, { ...spec, url }, signal, ({ percent }) =>
      report({ percent: Math.floor((finished * 100 + percent * spec.bytes) / total) })
    );
    finished += spec.bytes;
  }
  return folder;
}
async function manageVision(root, action, id, report = () => {}, signal) {
  if (action === 'install') await ensureVision(root, id, signal, report);
  else if (action === 'remove') {
    const folder = directory(root, id);
    for (const spec of models.get(id).files) {
      const file = path.join(folder, spec.name);
      if (regular(file)) fs.unlinkSync(file);
    }
  } else if (action !== 'list') throw Error('manifest');
  const result = [];
  for (const key of models.keys()) result.push(await inspect(root, key, signal));
  return result;
}
module.exports = { installedVision, ensureVision, manageVision, sceneModelVersion };
if (require.main === module) {
  const [action, id] = process.argv.slice(2);
  manageVision(process.env.LYCHEECUT_VISION_DIR, action, id, ({ percent }) =>
    process.stdout.write(String(percent) + '\n')
  )
    .then((items) => process.stdout.write(JSON.stringify(items)))
    .catch((error) => {
      process.exitCode = error.message === 'download' ? 2 : error.message === 'integrity' ? 3 : 1;
    });
}
