// 仅复用原生工作区内、当前授权源区间完整匹配的镜头。工程、素材路径和查询词不参与落盘。
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { randomBytes } = require('node:crypto');
const { keyFor, hashFile, plain } = require('./media-cache.cjs');
const { sceneModelVersion } = require('./visionModels.cjs');
const { readSceneIndex } = require('./headlessCore.cjs').shared('visualEdits');

// 抽帧、切分、图像预处理或标签词表变化时递增。
const analyzerVersion = 2;
const maxEntryBytes = 2 * 1024 ** 2;
const maxTotalBytes = 128n * 1024n ** 2n;
const maxEntries = 2048;

function directory() {
  const root = process.env.LYCHEECUT_SCENE_CACHE_DIR;
  if (!root || !path.isAbsolute(root) || !/^scene-index-[a-f0-9]{64}$/.test(path.basename(root))) return;
  try {
    if (plain(root) !== root) return;
    const stat = fs.lstatSync(root, { bigint: true });
    if (stat.isDirectory()) return { root, dev: stat.dev, ino: stat.ino };
  } catch {
    // 目录不可用时保留原有的无缓存分析流程。
    return undefined;
  }
}

function sameDirectory(cache) {
  const current = directory();
  return current?.root === cache.root && current.dev === cache.dev && current.ino === cache.ino;
}

function fileStamp(stat) {
  return [stat.dev, stat.ino, stat.size, stat.mtimeNs, stat.ctimeNs, stat.nlink].join(':');
}

function fileStat(file) {
  return fs.lstatSync(file, { bigint: true, throwIfNoEntry: false });
}

function isCacheFile(stat) {
  return stat?.isFile() && stat.nlink === 1n;
}

function sameEntry(stat, expected) {
  if (!expected) return !stat;
  return isCacheFile(stat) && fileStamp(stat) === fileStamp(expected);
}

function readEntry(cache, key, frames, ranges) {
  const file = path.join(cache.root, key + '.json');
  let entry;
  try {
    const stat = fileStat(file);
    if (stat && !isCacheFile(stat)) return;
    // 仅允许补写缺失的条目或修复读取时的那个文件。
    entry = { file, key, stat };
    if (!stat?.size || stat.size > maxEntryBytes) return entry;
    const handle = fs.openSync(
      file,
      fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK
    );
    let bytes;
    try {
      const opened = fs.fstatSync(handle, { bigint: true });
      if (!sameEntry(opened, stat)) return;
      bytes = Buffer.alloc(Number(stat.size));
      if (fs.readSync(handle, bytes) !== bytes.length) return entry;
    } finally {
      fs.closeSync(handle);
    }
    const data = JSON.parse(bytes.toString('utf8'));
    if (Object.keys(data).length !== 2 || data.digest !== keyFor([key, data.scenes])) return entry;
    const result = { scenes: data.scenes };
    readSceneIndex(result, '', frames, ranges);
    return { ...entry, result };
  } catch {
    // 损坏、旧格式、并发清理或链接都视为未命中，绝不放宽源帧范围。
    return entry;
  }
}

function trimEntries(cache, current) {
  if (!sameDirectory(cache)) return;
  const { root } = cache;
  let bytes = 0n;
  let count = 0;
  const entries = [];
  for (const name of fs.readdirSync(root)) {
    if (!/^[a-f0-9]{64}\.json$/.test(name)) continue;
    const file = path.join(root, name);
    const stat = fileStat(file);
    if (!isCacheFile(stat)) continue;
    bytes += stat.size;
    count++;
    if (file !== current) entries.push({ file, stat });
  }
  if (bytes <= maxTotalBytes && count <= maxEntries) return;
  entries.sort((left, right) => Number(left.stat.mtimeNs - right.stat.mtimeNs));
  for (const { file, stat } of entries) {
    if (bytes <= maxTotalBytes && count <= maxEntries) break;
    if (!sameDirectory(cache)) return;
    const latest = fileStat(file);
    if (sameEntry(latest, stat)) fs.unlinkSync(file);
    else if (isCacheFile(latest)) {
      // 替换后的文件只更新容量，留到下轮扫描再参与淘汰。
      bytes += latest.size - stat.size;
      continue;
    }
    bytes -= stat.size;
    count--;
  }
}

function writeEntry(cache, { file, key, stat }, scenes, assertCurrent) {
  const { root } = cache;
  const bytes = Buffer.from(JSON.stringify({ digest: keyFor([key, scenes]), scenes }));
  if (bytes.length > maxEntryBytes) return;
  // 临时名也是独立的随机摘要，进程被强制终止后仍受容量限制和原生缓存清理管理。
  const temporary = path.join(root, randomBytes(32).toString('hex') + '.json');
  if (!sameDirectory(cache)) return;
  const handle = fs.openSync(temporary, 'wx', 0o600);
  let written;
  try {
    try {
      fs.writeFileSync(handle, bytes);
    } finally {
      try {
        written = fs.fstatSync(handle, { bigint: true });
      } finally {
        fs.closeSync(handle);
      }
    }
    if (!sameDirectory(cache) || !sameEntry(fileStat(temporary), written) || !sameEntry(fileStat(file), stat))
      return;
    assertCurrent();
    fs.renameSync(temporary, file);
    written = undefined;
  } finally {
    if (written && sameDirectory(cache) && sameEntry(fileStat(temporary), written)) fs.unlinkSync(temporary);
  }
  trimEntries(cache, file);
}

function sourceStamp(file) {
  const stat = fileStat(file);
  if (!stat?.isFile()) throw Error('snapshot_stale');
  return fileStamp(stat);
}

// 同一份素材身份贯穿摘要校验、探测、解码和发布。无缓存的旧工程只需比对文件身份。
async function snapshotSceneSource({ path: file, sha256 }, signal) {
  signal.throwIfAborted();
  const stamp = sourceStamp(file);
  const cache = directory();
  const assertCurrent = () => {
    signal.throwIfAborted();
    if (sourceStamp(file) !== stamp) throw Error('snapshot_stale');
  };
  const digest = cache || sha256 ? await hashFile(file, signal) : undefined;
  assertCurrent();
  if (sha256 && sha256 !== digest) throw Error('snapshot_stale');
  return { cache, digest, assertCurrent };
}

async function reuseSceneIndex(asset, scope, signal, progress, analyze) {
  const { fps, frames, ranges, inputOffset = 0, snapshot } = scope;
  const { cache, digest, assertCurrent } = snapshot ?? (await snapshotSceneSource(asset, signal));
  let entry;
  if (cache && sameDirectory(cache)) {
    const { root } = cache;
    const key = keyFor([
      path.basename(root),
      analyzerVersion,
      sceneModelVersion,
      digest,
      asset.kind,
      fps,
      frames,
      inputOffset,
      ranges.map(({ start, end }) => [start, end]),
    ]);
    entry = readEntry(cache, key, frames, ranges);
  }
  const result = entry?.result ?? (await analyze());
  assertCurrent();
  if (!entry?.result) readSceneIndex(result, '', frames, ranges);
  progress(1);
  signal.throwIfAborted();
  if (entry && !entry.result) {
    try {
      writeEntry(cache, entry, result.scenes, assertCurrent);
    } catch (error) {
      // 缓存写失败可退回本次分析结果，发布前发现的换片不能忽略。
      if (error?.message === 'snapshot_stale') throw error;
    }
  }
  assertCurrent();
  return result;
}

module.exports = { snapshotSceneSource, reuseSceneIndex };
