/** 准备 Windows x64 本地转写组件，校验预编译包与多语种模型的 SHA-256。 */
import { WHISPER_MODEL } from '../../packages/renderer/whisper-model.cjs';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const version = path.join(root, 'runtime/toolchain/whisper/v1.9.6');
const target = path.join(version, 'win32-x64/bin');
const models = path.join(version, 'models');
const RELEASE = 'b5907';
const ZIP_NAME = 'whisper-bin-x64.zip';
const ZIP_URL = `https://github.com/ggml-org/whisper.cpp/releases/download/${RELEASE}/${ZIP_NAME}`;
const ZIP_SHA256 = 'ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b';

function sha256(file) {
  return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}
function run(exe, args) {
  const result = spawnSync(exe, args, { stdio: 'inherit', windowsHide: true });
  if (result.error || result.status !== 0) throw new Error(`${exe} 执行失败：${result.error?.message || result.status}`);
}
async function download(url, file, expected) {
  if (fs.existsSync(file) && sha256(file) === expected) return;
  fs.rmSync(file, { force: true });
  const response = await fetch(url, { redirect: 'follow' });
  if (!response.ok || !response.body) throw new Error(`下载失败：HTTP ${response.status}`);
  await pipeline(Readable.fromWeb(response.body), fs.createWriteStream(file));
  const actual = sha256(file);
  if (actual !== expected) { fs.rmSync(file, { force: true }); throw new Error(`校验失败：${url} 期望 ${expected}，实际 ${actual}`); }
}
function assertPeX64(file) {
  const fd = fs.openSync(file, 'r');
  try {
    const header = Buffer.alloc(64);
    fs.readSync(fd, header, 0, 64, 0);
    if (header.toString('ascii', 0, 2) !== 'MZ') throw new Error('不是 Windows 可执行文件：' + file);
    const pe = Buffer.alloc(6);
    fs.readSync(fd, pe, 0, 6, header.readUInt32LE(60));
    if (pe.toString('ascii', 0, 4) !== 'PE\0\0' || pe.readUInt16LE(4) !== 0x8664) throw new Error('需要 Windows x64 转写组件：' + file);
  } finally { fs.closeSync(fd); }
}

async function main() {
  fs.mkdirSync(target, { recursive: true });
  fs.mkdirSync(models, { recursive: true });
  const work = path.join(version, `.download-${crypto.randomBytes(4).toString('hex')}`);
  fs.mkdirSync(work, { recursive: true });
  try {
    const zip = path.join(work, ZIP_NAME);
    await download(ZIP_URL, zip, ZIP_SHA256);
    const extracted = path.join(work, 'extract');
    fs.mkdirSync(extracted, { recursive: true });
    run(process.platform === 'win32' ? 'tar' : 'unzip', process.platform === 'win32' ? ['-xf', zip, '-C', extracted] : ['-q', zip, '-d', extracted]);
    const release = path.join(extracted, 'Release');
    const names = ['whisper-cli.exe', 'whisper.dll', 'ggml.dll', 'ggml-base.dll', ...fs.readdirSync(release).filter(name => /^ggml-cpu-.*\.dll$/.test(name))];
    for (const name of names) {
      const source = path.join(release, name);
      if (!fs.existsSync(source)) throw new Error('预编译包缺少 ' + name);
      fs.copyFileSync(source, path.join(target, name));
    }
    assertPeX64(path.join(target, 'whisper-cli.exe'));
    if (process.platform === 'win32') {
      // 官方预编译包依赖 VC++ 运行库；随包部署，避免目标机未安装 Redistributable。
      const system32 = path.join(process.env.SystemRoot || 'C:\\Windows', 'System32');
      for (const name of ['msvcp140.dll', 'vcruntime140.dll', 'vcruntime140_1.dll']) {
        const source = path.join(system32, name);
        if (!fs.existsSync(source)) throw new Error(`缺少 ${name}；请安装 Microsoft Visual C++ 2015-2022 Redistributable 后重试`);
        fs.copyFileSync(source, path.join(target, name));
        assertPeX64(path.join(target, name));
      }
    }
    await download(WHISPER_MODEL.url, path.join(models, WHISPER_MODEL.name), WHISPER_MODEL.sha256);
    console.log(`已准备 Windows x64 转写组件：${target}`);
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
