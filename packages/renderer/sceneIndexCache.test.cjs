// 本地镜头复用与批量检索回归。只生成测试素材，使用可计数的离线推理会话。
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const { ChildProcess, execFileSync, spawnSync } = require('node:child_process');
const { tmpdir } = require('node:os');
const { basename, join } = require('node:path');
const { analyzeVisual, runVisualJob } = require('./visualAnalysis.cjs');
const { encodeFeature } = require('./visionInference.cjs');
const { sceneModelVersion } = require('./visionModels.cjs');
const { keyFor, hashFile } = require('./media-cache.cjs');
const { reuseSceneIndex } = require('./sceneIndexCache.cjs');
const { readSceneIndex } = require('./headlessCore.cjs').shared('visualEdits');

const feature = encodeFeature(Float32Array.from({ length: 512 }, (_, index) => Number(index === 0)));
const description = { feature, labels: ['海边'] };
const request = { type: 'scenes', fps: 30 };
const scope = { fps: 30, frames: 150, ranges: [{ start: 0, end: 150 }] };
const row = { startFrame: 0, endFrame: 150, posterFrame: 0, ...description };
const result = { scenes: [row] };

function fixture(t) {
  const base = fs.mkdtempSync(join(fs.realpathSync(tmpdir()), 'scene-index-test-'));
  const previous = process.env.LYCHEECUT_SCENE_CACHE_DIR;
  t.after(() => {
    if (previous === undefined) delete process.env.LYCHEECUT_SCENE_CACHE_DIR;
    else process.env.LYCHEECUT_SCENE_CACHE_DIR = previous;
    fs.rmSync(base, { recursive: true, force: true });
  });
  const directory = join(base, 'scene-index-' + 'a'.repeat(64));
  fs.mkdirSync(directory);
  process.env.LYCHEECUT_SCENE_CACHE_DIR = directory;
  const asset = { kind: 'image', path: join(base, '私有素材.png') };
  fs.writeFileSync(asset.path, 'mock input');
  const run = (analyze, signal = t.signal) => reuseSceneIndex(asset, scope, signal, () => {}, analyze);
  return { base, asset, directory, run };
}

function picture(file, color) {
  execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-y',
    '-f',
    'lavfi',
    '-i',
    'color=' + color + ':s=32x32',
    '-frames:v',
    '1',
    file,
  ]);
}

test('重开进程命中时不初始化模型、不下载、不解码，返回原结构并完成进度', async (t) => {
  const { asset, base, directory } = fixture(t);
  picture(asset.path, 'blue');
  asset.sha256 = await hashFile(asset.path, t.signal);
  const original = structuredClone(asset);
  const session = { describe: async () => description, close: () => assert.fail('外部会话由调用方关闭') };
  assert.deepEqual(await analyzeVisual(asset, request, { session, signal: t.signal }), result);
  assert.deepEqual(asset, original);
  const [name] = fs.readdirSync(directory);
  assert.match(name, /^[a-f0-9]{64}\.json$/);
  const bytes = fs.readFileSync(join(directory, name), 'utf8');
  assert.ok(!bytes.includes(asset.path) && !bytes.includes('私有素材') && !bytes.includes(asset.sha256));
  assert.deepEqual(Object.keys(JSON.parse(bytes)).sort(), ['digest', 'scenes']);
  const job = {
    request: { ...request, ranges: scope.ranges },
    assets: { source: asset },
    allowDownload: true,
  };
  const code = [
    'global.fetch = () => { throw Error("不得联网") };',
    'const {runVisualJob} = require(process.argv[1]);',
    'const emit = (type, data) => console.log(JSON.stringify({ type, ...data }));',
    'runVisualJob(JSON.parse(process.argv[2]), { signal: new AbortController().signal, emit });',
  ].join('\n');
  const stdout = execFileSync(
    process.execPath,
    ['-e', code, require.resolve('./visualAnalysis.cjs'), JSON.stringify(job)],
    {
      cwd: base,
      env: {
        ...process.env,
        LIKEAI_FFMPEG: join(base, 'no-decoder'),
        LYCHEECUT_VISION_DIR: join(base, 'no-model'),
      },
      encoding: 'utf8',
    }
  );
  assert.deepEqual(
    stdout
      .trim()
      .split('\n')
      .map((line) => JSON.parse(line)),
    [
      { type: 'progress', stage: 'visual-analysis', percent: 100 },
      { type: 'visual-analysis', data: result },
    ]
  );
  assert.equal(fs.existsSync(join(base, 'no-model')), false);
  await assert.rejects(
    analyzeVisual({ ...asset, sha256: 'f'.repeat(64) }, request, { session, signal: t.signal }),
    /snapshot_stale/
  );
  fs.unlinkSync(asset.path);
  await assert.rejects(analyzeVisual(asset, request, { session, signal: t.signal }), /snapshot_stale/);
});

test('旧工程无摘要时按实际内容复用，只推理新增、变化或切换帧率的素材', async (t) => {
  const { asset, base, directory } = fixture(t);
  const copy = { ...asset, path: join(base, 'copy.png') };
  picture(asset.path, 'red');
  fs.copyFileSync(asset.path, copy.path);
  let calls = 0;
  const session = {
    describe: async () => {
      calls++;
      return description;
    },
  };
  const index = (source, fps = 30) =>
    analyzeVisual(source, { ...request, fps }, { session, signal: t.signal });
  await index(asset);
  await index(copy);
  assert.equal(calls, 1);
  picture(copy.path, 'blue');
  await index(asset);
  await index(copy);
  await index(copy);
  assert.equal(calls, 2);
  await index(asset, 25);
  assert.equal(calls, 3);
  const other = join(base, 'scene-index-' + 'b'.repeat(64));
  fs.cpSync(directory, other, { recursive: true });
  process.env.LYCHEECUT_SCENE_CACHE_DIR = other;
  await index(asset);
  await index(asset);
  assert.equal(calls, 4);
  delete process.env.LYCHEECUT_SCENE_CACHE_DIR;
  await index(asset);
  await index(asset);
  assert.equal(calls, 6);
});

test('旧工程探测结束时同路径换片，不能以旧入点分析新片或发布索引', async (t) => {
  const { base, directory } = fixture(t);
  const asset = { kind: 'video', path: join(base, '原片.mp4') };
  const replacement = join(base, '新片.mp4');
  for (const [file, offset, color] of [
    [asset.path, '0.5', 'red'],
    [replacement, '0', 'blue'],
  ]) {
    execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', [
      '-nostdin',
      '-v',
      'error',
      '-itsoffset',
      offset,
      '-f',
      'lavfi',
      '-i',
      'color=' + color + ':s=64x64:r=30:d=2',
      '-f',
      'lavfi',
      '-i',
      'anullsrc=d=2.5',
      '-fps_mode',
      'passthrough',
      '-c:v',
      'libx264',
      '-c:a',
      'aac',
      file,
    ]);
  }
  const { probeSource } = require('./analysis-video.cjs');
  const info = await probeSource(asset.path, t.signal, { editingSource: true });
  assert.equal(info.inputOffset, 0.5);
  // 让真实探测进程先读完旧片，再在调用方收到结果前原子换片。
  const { spawn } = ChildProcess.prototype;
  t.mock.method(
    ChildProcess.prototype,
    'spawn',
    function (options) {
      this.once('close', () => fs.renameSync(replacement, asset.path));
      return spawn.call(this, options);
    },
    { times: 1 }
  );
  const frames = [];
  const session = {
    describe([rgb]) {
      frames.push(rgb[2]);
      return description;
    },
  };
  const index = () =>
    analyzeVisual(asset, { ...request, ranges: [{ start: 0, end: 6 }] }, { session, signal: t.signal });
  await assert.rejects(index(), /snapshot_stale/);
  assert.deepEqual(frames, []);
  assert.deepEqual(fs.readdirSync(directory), []);
  const fresh = await index();
  assert.deepEqual(await index(), fresh);
  assert.ok(frames.length === 1 && frames[0] > 220);
});

test('同一内容、帧数和范围按实际输入偏移隔离，缺省偏移等于零', async (t) => {
  const { asset, directory, run } = fixture(t);
  const shifted = { scenes: [{ ...row, labels: ['城市'] }] };
  const index = (inputOffset, analyze) =>
    reuseSceneIndex(asset, { ...scope, inputOffset }, t.signal, () => {}, analyze);
  await run(() => result);
  assert.deepEqual(await index(0.5, () => shifted), shifted);
  assert.deepEqual(await index(0, () => assert.fail('应命中零偏移')), result);
  assert.deepEqual(await index(0.5, () => assert.fail('应命中非零偏移')), shifted);
  assert.equal(fs.readdirSync(directory).length, 2);
});

test('关闭缓存仍在探测或推理前校验摘要，旧工程无摘要不多读一遍文件', async (t) => {
  const { asset, base, directory } = fixture(t);
  picture(asset.path, 'blue');
  const digest = await hashFile(asset.path, t.signal);
  let reads = 0;
  const { createReadStream } = fs;
  t.mock.method(fs, 'createReadStream', (file, options) => {
    if (file === asset.path) reads++;
    return createReadStream(file, options);
  });
  let calls = 0;
  const session = {
    describe() {
      calls++;
      return description;
    },
  };
  const index = (input) => analyzeVisual(input, request, { session, signal: t.signal });
  delete process.env.LYCHEECUT_SCENE_CACHE_DIR;
  await assert.rejects(index({ ...asset, sha256: 'e'.repeat(64) }), /snapshot_stale/);
  assert.equal(calls, 0);
  assert.equal(reads, 1);
  await index({ ...asset, sha256: digest });
  await index(asset);
  assert.equal(reads, 2);
  assert.equal(calls, 2);
  process.env.LYCHEECUT_SCENE_CACHE_DIR = base;
  await assert.rejects(index({ ...asset, kind: 'video', sha256: 'e'.repeat(64) }), /snapshot_stale/);
  assert.equal(reads, 3);
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('摘要读取过程中调用方切换素材，不把新路径的画面写入原摘要的索引', async (t) => {
  const { asset, base } = fixture(t);
  const other = join(base, 'other.png');
  picture(asset.path, 'red');
  picture(other, 'blue');
  asset.sha256 = await hashFile(asset.path, t.signal);
  const original = { ...asset };
  const session = {
    describe([rgb]) {
      return { feature, labels: [rgb[0] > 220 ? '红色' : '蓝色'] };
    },
  };
  const range = { start: 2, end: 8 };
  const pending = analyzeVisual(asset, { ...request, ranges: [range] }, { signal: t.signal, session });
  asset.path = other;
  range.start = 0;
  const first = await pending;
  assert.deepEqual(first.scenes[0].labels, ['红色']);
  assert.equal(first.scenes[0].startFrame, 2);
  const hit = { describe: () => assert.fail('应命中原素材和原授权范围') };
  assert.deepEqual(
    await analyzeVisual(
      original,
      { ...request, ranges: [{ start: 2, end: 8 }] },
      { signal: t.signal, session: hit }
    ),
    first
  );
});

test('CLI 镜头命中只读一次素材，摘要读取中可取消，其他视觉任务保留原校验', async (t) => {
  const { base, asset, directory, run } = fixture(t);
  fs.truncateSync(asset.path, 4 * 1024 ** 2);
  asset.sha256 = await hashFile(asset.path, t.signal);
  await run(() => result);
  const file = join(base, 'job.json');
  const trace = join(base, 'trace.cjs');
  fs.writeFileSync(
    trace,
    [
      'const fs = require("node:fs");',
      'const { createReadStream } = fs;',
      'fs.createReadStream = (file, options) => {',
      '  const stream = createReadStream(file, options);',
      '  if (file === process.env.TEST_SOURCE) {',
      '    stream.once("close", () => console.error(stream.bytesRead));',
      '    if (process.env.TEST_CANCEL) stream.once("data", () => {',
      '      if (process.platform === "win32") process.emit("SIGTERM");',
      '      else process.kill(process.pid, "SIGTERM");',
      '    });',
      '  }',
      '  return stream;',
      '};',
    ].join('\n')
  );
  const execute = (input, source, cancel = false) => {
    fs.writeFileSync(
      file,
      JSON.stringify({ kind: 'visual-analysis', assets: { source }, request: input, allowDownload: false })
    );
    const output = spawnSync(
      process.execPath,
      ['--require', trace, require.resolve('./cli.cjs'), '--job', file],
      {
        cwd: base,
        encoding: 'utf8',
        timeout: 10000,
        env: {
          ...process.env,
          TEST_SOURCE: asset.path,
          TEST_CANCEL: cancel ? '1' : '',
          LIKEAI_WORK_DIR: base,
          LIKEAI_MEDIA_CACHE_DIR: join(base, 'media'),
          LYCHEECUT_VISION_DIR: join(base, 'models'),
        },
      }
    );
    assert.ifError(output.error);
    assert.equal(output.signal, null);
    return {
      status: output.status,
      messages: output.stdout
        .trim()
        .split('\n')
        .map((line) => JSON.parse(line)),
      reads: output.stderr.trim().split('\n').map(Number),
    };
  };
  const hit = execute(request, asset);
  assert.equal(hit.status, 0);
  assert.deepEqual(hit.messages.at(-1), { type: 'visual-analysis', data: result });
  assert.deepEqual(hit.reads, [fs.statSync(asset.path).size]);
  const entries = fs.readdirSync(directory);
  for (const enabled of [true, false]) {
    if (!enabled) delete process.env.LYCHEECUT_SCENE_CACHE_DIR;
    const cancelled = execute(request, asset, true);
    assert.equal(cancelled.status, 2);
    assert.deepEqual(cancelled.messages, [{ type: 'cancelled' }]);
    assert.equal(cancelled.reads.length, 1);
    assert.ok(cancelled.reads[0] > 0 && cancelled.reads[0] < fs.statSync(asset.path).size);
    assert.deepEqual(fs.readdirSync(directory), entries);
    assert.equal(fs.existsSync(join(base, 'media', 'heavy.lock')), false);
  }
  const other = execute({ type: 'dimensions', fps: 30 }, { ...asset, kind: 'video', sha256: '0'.repeat(64) });
  assert.equal(other.status, 1);
  assert.match(other.messages[0].message, /素材在任务保存后发生变化/);
});

test('外部懒加载会话全命中不打开模型，混合批次仅为未命中素材共用一个模型', async (t) => {
  const { asset } = fixture(t);
  picture(asset.path, 'blue');
  const batch = async (ranges) => {
    const calls = { opened: 0, described: 0, closed: 0 };
    const open = () => {
      calls.opened++;
      return {
        describe() {
          calls.described++;
          return description;
        },
        close() {
          calls.closed++;
        },
      };
    };
    let model;
    const session = {
      async describe(images) {
        model ??= open();
        return model.describe(images);
      },
    };
    try {
      for (const range of ranges) {
        const input = { ...request, ranges: [range] };
        const data = await analyzeVisual(asset, input, { signal: t.signal, session });
        readSceneIndex(data, 'current-id', 150, input.ranges);
      }
    } finally {
      await model?.close();
    }
    return calls;
  };
  const full = scope.ranges[0];
  const mixed = [full, { start: 1, end: 12 }, { start: 40, end: 45 }, full];
  assert.deepEqual(await batch([full]), { opened: 1, described: 1, closed: 1 });
  assert.deepEqual(await batch(mixed), { opened: 1, described: 2, closed: 1 });
  assert.deepEqual(await batch(mixed), { opened: 0, described: 0, closed: 0 });
});

test('授权源区间必须精确匹配，不能用完整索引覆盖隐藏区间或跳过过期检查', async (t) => {
  const { asset, base } = fixture(t);
  asset.path = join(base, 'limited.mp4');
  asset.kind = 'video';
  execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', [
    '-nostdin',
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=red:s=64x64:r=30:d=2',
    '-c:v',
    'libx264',
    asset.path,
  ]);
  const ranges = [
    { start: 3, end: 8 },
    { start: 45, end: 51 },
  ];
  let calls = 0;
  const session = {
    describe: async () => {
      calls++;
      return description;
    },
  };
  const index = (ranges) => analyzeVisual(asset, { ...request, ranges }, { signal: t.signal, session });
  await index();
  const partial = await index(ranges);
  assert.equal(calls, 3);
  assert.deepEqual(
    readSceneIndex(partial, 'current', 60, ranges).map(({ startFrame, endFrame }) => [startFrame, endFrame]),
    [
      [3, 8],
      [45, 51],
    ]
  );
  assert.deepEqual(await index(ranges.map(({ start, end }) => ({ end, start }))), partial);
  assert.equal(calls, 3);
  await index([ranges[1]]);
  assert.equal(calls, 4);
  await assert.rejects(index([ranges[0], { start: 45, end: 61 }]), /snapshot_stale/);
  await assert.rejects(index([ranges[1], ranges[0]]), /invalid_input/);
  assert.equal(calls, 4);
  const root = join(base, 'models');
  const offline = {
    assets: { source: asset },
    allowDownload: false,
    request: { ...request, ranges: [{ start: 0, end: 4 }] },
  };
  await assert.rejects(runVisualJob(offline, { root, signal: t.signal }), /not_ready/);
  assert.equal(fs.existsSync(root), false);
});

test('模型或分析器版本变化后不复用完整旧索引，复制到新键也不能命中', async (t) => {
  const { asset, directory, run } = fixture(t);
  const digest = await hashFile(asset.path, t.signal);
  const legacy = keyFor([basename(directory), 1, sceneModelVersion, digest, asset.kind, 30, 150, [[0, 150]]]);
  const identity = (analyzer, model) =>
    keyFor([basename(directory), analyzer, model, digest, asset.kind, 30, 150, 0, [[0, 150]]]);
  const oldScenes = [{ ...row, labels: ['旧画面'] }];
  const oldEntry = (key) => JSON.stringify({ digest: keyFor([key, oldScenes]), scenes: oldScenes });
  const current = identity(2, sceneModelVersion);
  for (const previous of [legacy, identity(1, sceneModelVersion), identity(2, 'old-model')]) {
    fs.writeFileSync(join(directory, previous + '.json'), oldEntry(previous));
    fs.writeFileSync(join(directory, current + '.json'), oldEntry(previous));
    assert.deepEqual(await run(() => result), result);
    assert.deepEqual(
      JSON.parse(fs.readFileSync(join(directory, current + '.json'), 'utf8')).scenes,
      result.scenes
    );
    assert.deepEqual(await run(() => assert.fail('新版索引未写入')), result);
    assert.equal(fs.readFileSync(join(directory, previous + '.json'), 'utf8'), oldEntry(previous));
  }
});

test('损坏、摘要错配、超限和伪造范围或向量均重建，重建结果再次可用', async (t) => {
  const { run, directory } = fixture(t);
  const fresh = () => result;
  await run(fresh);
  const [name] = fs.readdirSync(directory);
  const file = join(directory, name);
  const makeEntry = (change) => {
    const scenes = [{ ...row, ...change }];
    return JSON.stringify({ scenes, digest: keyFor([name.slice(0, 64), scenes]) });
  };
  for (const broken of [
    '{',
    'null',
    Buffer.alloc(2 * 1024 ** 2 + 1),
    JSON.stringify({ digest: '0'.repeat(64), scenes: [row] }),
    makeEntry({ startFrame: 1 }),
    makeEntry({ endFrame: 151 }),
    makeEntry({ posterFrame: 150 }),
    makeEntry({ labels: ['../'] }),
    makeEntry({ feature: Buffer.alloc(2048).toString('base64') }),
    makeEntry({ path: '/private' }),
  ]) {
    fs.writeFileSync(file, broken);
    let calls = 0;
    assert.deepEqual(
      await run(() => {
        calls++;
        return result;
      }),
      result
    );
    assert.equal(calls, 1);
    assert.deepEqual(await run(() => assert.fail('未修复损坏缓存')), result);
  }
  assert.deepEqual(fs.readdirSync(directory), [name]);
});

test('不跟随链接，不覆盖硬链接或非缓存目录，不读取请求指定的缓存根', async (t) => {
  const { run, base, directory, asset } = fixture(t);
  await run(() => result);
  const [name] = fs.readdirSync(directory);
  const file = join(directory, name);
  const saved = join(base, 'keep.json');
  fs.renameSync(file, saved);
  const bytes = fs.readFileSync(saved);
  for (const link of [fs.symlinkSync, fs.linkSync]) {
    link(saved, file);
    let calls = 0;
    await run(() => {
      calls++;
      return result;
    });
    assert.equal(calls, 1);
    assert.deepEqual(fs.readFileSync(saved), bytes);
    assert.ok(fs.lstatSync(file).isSymbolicLink() || fs.statSync(file).nlink === 2);
    fs.unlinkSync(file);
  }
  const parent = join(base, 'link');
  fs.symlinkSync(base, parent, 'dir');
  for (const dir of [base, join(parent, 'scene-index-' + 'a'.repeat(64)), 'relative', '']) {
    process.env.LYCHEECUT_SCENE_CACHE_DIR = dir;
    await run(() => result);
  }
  assert.deepEqual(fs.readdirSync(directory), []);
  assert.equal(fs.readdirSync(base).length, 4);
  await assert.rejects(
    analyzeVisual(asset, { ...request, cacheDir: base }, { signal: t.signal }),
    /invalid_input/
  );
});

test('分析失败、取消、内容中途改变或结果校验失败都不发布，命中时仍能取消', async (t) => {
  const { run, directory, asset } = fixture(t);
  const cancelled = new AbortController();
  await assert.rejects(
    run(() => {
      cancelled.abort();
      return result;
    }, cancelled.signal),
    { name: 'AbortError' }
  );
  await assert.rejects(
    run(() => {
      throw Error('inference');
    }),
    /inference/
  );
  await assert.rejects(
    run(() => ({ scenes: [{ ...row, feature: 'bad' }] })),
    /画面分析结果无效/
  );
  await assert.rejects(
    run(() => {
      fs.writeFileSync(asset.path, 'different');
      return result;
    }),
    /snapshot_stale/
  );
  const stopAtEnd = () => {
    const controller = new AbortController();
    return reuseSceneIndex(
      asset,
      scope,
      controller.signal,
      () => controller.abort(),
      () => result
    );
  };
  await assert.rejects(stopAtEnd(), { name: 'AbortError' });
  assert.deepEqual(fs.readdirSync(directory), []);
  await run(() => result);
  await assert.rejects(stopAtEnd(), { name: 'AbortError' });
  await assert.rejects(
    run(() => assert.fail('已取消'), cancelled.signal),
    { name: 'AbortError' }
  );
  assert.deepEqual(await run(() => assert.fail('不应覆盖完整结果')), result);
});

test('写临时索引时换片也要拒绝发布，不能吞掉素材过期错误', async (t) => {
  const { asset, directory, run } = fixture(t);
  const { writeFileSync } = fs;
  t.mock.method(fs, 'writeFileSync', (handle, ...args) => {
    writeFileSync(handle, ...args);
    if (typeof handle === 'number') writeFileSync(asset.path, 'new source');
  });
  await assert.rejects(
    run(() => result),
    /snapshot_stale/
  );
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('缓存写失败只允许返回仍然有效的结果，不能掩盖同时发生的换片', async (t) => {
  const { asset, directory, run } = fixture(t);
  const { writeFileSync } = fs;
  let replace = false;
  t.mock.method(fs, 'writeFileSync', (handle, ...args) => {
    if (typeof handle !== 'number') return writeFileSync(handle, ...args);
    if (replace) writeFileSync(asset.path, 'new input');
    throw Object.assign(Error('storage'), { code: 'ENOSPC' });
  });
  assert.deepEqual(await run(() => result), result);
  replace = true;
  await assert.rejects(
    run(() => result),
    /snapshot_stale/
  );
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('写入期间临时文件被替换，不能发布或清理替换后的文件', async (t) => {
  const { base, directory, run } = fixture(t);
  const { writeFileSync } = fs;
  let temporary;
  t.mock.method(fs, 'writeFileSync', (handle, ...args) => {
    writeFileSync(handle, ...args);
    if (typeof handle === 'number') {
      temporary = join(directory, fs.readdirSync(directory)[0]);
      fs.renameSync(temporary, join(base, 'saved'));
      writeFileSync(temporary, 'keep');
    }
  });
  assert.deepEqual(await run(() => result), result);
  assert.deepEqual(fs.readdirSync(directory), [basename(temporary)]);
  assert.equal(fs.readFileSync(temporary, 'utf8'), 'keep');
});

test('其他进程在分析期间替换了损坏条目，不覆盖新文件', async (t) => {
  const { directory, run } = fixture(t);
  await run(() => result);
  const file = join(directory, fs.readdirSync(directory)[0]);
  fs.writeFileSync(file, '{');
  await run(() => {
    fs.unlinkSync(file);
    fs.writeFileSync(file, 'keep');
    return result;
  });
  assert.equal(fs.readFileSync(file, 'utf8'), 'keep');
});

test('读取淘汰名单后父目录被替换，不删除新目录内同名条目', async (t) => {
  const { base, directory, run } = fixture(t);
  const file = join(directory, '0'.repeat(64) + '.json');
  fs.writeFileSync(file, 'old');
  const { readdirSync } = fs;
  t.mock.method(
    fs,
    'readdirSync',
    (path, options) => {
      const names = readdirSync(path, options);
      if (path === directory) {
        fs.renameSync(directory, join(base, 'saved'));
        fs.mkdirSync(directory);
        fs.writeFileSync(file, 'new');
        fs.truncateSync(file, 128 * 1024 ** 2 + 1);
      }
      return names;
    },
    { times: 1 }
  );
  assert.deepEqual(await run(() => result), result);
  assert.equal(fs.statSync(file).size, 128 * 1024 ** 2 + 1);
});

for (const change of ['替换文件', '原位修改', '增加硬链接']) {
  test('淘汰扫描后' + change + '时保留当前文件', async (t) => {
    const { base, directory, run } = fixture(t);
    const file = join(directory, '0'.repeat(64) + '.json');
    const saved = join(base, 'saved');
    const size = 128 * 1024 ** 2;
    const other = join(directory, '1'.repeat(64) + '.json');
    if (change === '增加硬链接') fs.writeFileSync(other, 'valid');
    fs.writeFileSync(file, 'old');
    fs.truncateSync(file, size);
    fs.utimesSync(file, 1, 1);
    const { lstatSync } = fs;
    let changed = false;
    t.mock.method(fs, 'lstatSync', (path, options) => {
      const stat = lstatSync(path, options);
      if (path === file && !changed) {
        changed = true;
        if (change === '增加硬链接') fs.linkSync(file, saved);
        else {
          if (change === '替换文件') fs.renameSync(file, saved);
          fs.writeFileSync(file, 'new');
          fs.truncateSync(file, size);
          fs.utimesSync(file, 1, 1);
        }
      }
      return stat;
    });
    assert.deepEqual(await run(() => result), result);
    assert.ok(changed);
    assert.equal(fs.statSync(file).size, size);
    if (change === '增加硬链接') {
      assert.equal(fs.statSync(saved).nlink, 2);
      assert.equal(fs.readFileSync(other, 'utf8'), 'valid');
    }
  });
}

test('工作区按总字节和条数淘汰旧条目，不删除无关文件、链接和目录', async (t) => {
  const { run, directory, asset } = fixture(t);
  const filename = (index) => join(directory, index.toString(16).padStart(64, '0') + '.json');
  const other = join(directory, 'keep.json');
  fs.writeFileSync(other, 'keep');
  fs.symlinkSync(other, filename(5000));
  fs.mkdirSync(filename(5001));
  fs.writeFileSync(filename(0), '');
  fs.truncateSync(filename(0), 128 * 1024 ** 2);
  await run(() => result);
  assert.equal(fs.existsSync(filename(0)), false);
  for (let index = 1; index <= 2048; index++) fs.writeFileSync(filename(index), 'old');
  fs.utimesSync(filename(1), 1, 1);
  fs.utimesSync(filename(2), 2, 2);
  fs.writeFileSync(asset.path, 'new');
  await run(() => result);
  assert.equal(fs.existsSync(filename(1)), false);
  assert.equal(fs.existsSync(filename(2)), false);
  assert.equal(fs.readdirSync(directory).length, 2048 + 3);
  assert.ok(fs.lstatSync(filename(5000)).isSymbolicLink() && fs.statSync(filename(5001)).isDirectory());
  assert.equal(fs.readFileSync(other, 'utf8'), 'keep');
  assert.deepEqual(await run(() => assert.fail('最新条目被清理')), result);
});

test('批量文本在一个会话内按 8、8、4 顺序推理，保留重复句和单句返回格式', async (t) => {
  const { directory } = fixture(t);
  const calls = [];
  const session = {
    async embedText(texts) {
      calls.push(texts);
      return texts.map((text) => 'vector-' + text);
    },
    close: () => assert.fail('不能关闭调用方会话'),
  };
  const search = (input) =>
    analyzeVisual(undefined, { type: 'search', fps: 30, ...input }, { signal: t.signal, session });
  const queries = Array.from({ length: 20 }, (_, index) => '第' + index + '句');
  queries[19] = queries[0];
  assert.deepEqual(await search({ queries }), { features: queries.map((text) => 'vector-' + text) });
  assert.deepEqual(
    calls.map((batch) => batch.length),
    [8, 8, 4]
  );
  assert.deepEqual(calls.flat(), queries);
  const query = '🌊'.repeat(120);
  assert.deepEqual(await search({ query }), { feature: 'vector-' + query });
  assert.deepEqual(await search({ queries: [query] }), { features: ['vector-' + query] });
  assert.deepEqual(fs.readdirSync(directory), []);
});

test('两种检索参数互斥，整批逐句校验通过前不启动模型，MCP 离线只读', async (t) => {
  const { base } = fixture(t);
  const root = join(base, 'models');
  const search = (input) =>
    runVisualJob(
      { request: { type: 'search', fps: 30, ...input }, assets: {}, allowDownload: false },
      { root, signal: t.signal }
    );
  for (const invalid of [
    {},
    { query: '海', queries: ['海'] },
    { query: undefined, queries: ['海'] },
    { query: '海', queries: undefined },
    { queries: null },
    { queries: '海' },
    { queries: [] },
    { queries: Array(21).fill('海') },
    { queries: new Array(3) },
    { queries: ['海'], path: base },
  ])
    await assert.rejects(search(invalid), /invalid_input/);
  for (const query of [null, undefined, 42, {}, ['海'], '', '  ', '海\n边', '海\u007f', '🌊'.repeat(121)]) {
    await assert.rejects(search({ query }), /invalid_input/);
    await assert.rejects(search({ queries: [...Array(19).fill('有效'), query] }), /invalid_input/);
  }
  await assert.rejects(search({ queries: ['海边', '日落'] }), /not_ready/);
  assert.equal(fs.existsSync(root), false);
});

test('中途和最后一批取消均不交付部分向量，批次缺项或失败直接传播', async () => {
  const request = { type: 'search', fps: 30, queries: Array(17).fill('城市') };
  for (const limit of [1, 3]) {
    const controller = new AbortController();
    let calls = 0;
    const session = {
      async embedText(texts) {
        if (++calls === limit) controller.abort();
        return texts.map(() => feature);
      },
    };
    await assert.rejects(analyzeVisual(undefined, request, { signal: controller.signal, session }), {
      name: 'AbortError',
    });
    assert.equal(calls, limit);
  }
  const search = (embedText) =>
    analyzeVisual(undefined, request, { signal: new AbortController().signal, session: { embedText } });
  await assert.rejects(
    search(async () => [feature]),
    /not_ready/
  );
  await assert.rejects(
    search(async () => Array(8).fill(null)),
    /not_ready/
  );
  await assert.rejects(
    search(async () => new Array(8)),
    /not_ready/
  );
  await assert.rejects(
    search(async () => {
      throw Error('inference');
    }),
    /inference/
  );
});
