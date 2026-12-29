// 用模拟原生桥和音频流验证旁白录制，不读取本机文件或调用麦克风。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === '@/native') return next(new URL('../src/native.ts', import.meta.url).href, context);
    if (name === './uploadState') return next('./uploadState.ts', context);
    if (!name.startsWith('@/')) return next(name, context);
    return next(new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href, context);
  },
});
const { emptyTimeline } = await import('@/domain/timeline');
const { recordVoiceover } = await import('@/pages/smartEdit/components/Voiceover/lib/recording');
let voiceover;
globalThis.window = {};
try {
  voiceover = await import('@/pages/smartEdit/components/Voiceover/lib/placement');
} finally {
  hooks.deregister();
  delete globalThis.window;
}
const { voiceoverSpace, addVoiceover } = voiceover;

function clip(id, track, start, duration, fade_in = 0) {
  return { id, track, asset: id, start, duration, in: 0, volume_db: 0, fade_in, fade_out: 0 };
}

test('旁白只占目标独立音轨的空隙，避开叠化和后续片段，保留其他轨道', () => {
  const timeline = emptyTimeline();
  timeline.clips = [
    clip('video', 'v1', 0, 300),
    clip('one', 'a1', 0, 80),
    clip('two', 'a1', 70, 50, 10),
    clip('three', 'a1', 165, 60, 5),
  ];
  assert.equal(voiceoverSpace(timeline, 'a1', 120).frames, 45);
  assert.equal(voiceoverSpace(timeline, 'a1', 225).frames, 18000);
  assert.equal(voiceoverSpace(timeline, 'a1', 215999).frames, 1);
  for (const frame of [-1, 1.5, 70, 119, 165, 216000]) {
    assert.equal(voiceoverSpace(timeline, 'a1', frame).frames, 0);
  }
  assert.match(voiceoverSpace(timeline, 'v1', 300).problem, /独立音频轨/);
  assert.match(voiceoverSpace(timeline, 'voice:v1', 300).problem, /独立音频轨/);
  timeline.tracks[0].locked = true;
  assert.match(voiceoverSpace(timeline, 'a1', 120).problem, /锁定/);
});

function project() {
  const timeline = emptyTimeline();
  timeline.clips = [clip('picture', 'v1', 0, 300), clip('music', 'a1', 90, 120, 10)];
  return {
    page: 'edit',
    timelineActive: true,
    timeline,
    timelineBook: { activeId: 'main' },
    editorProject: {
      workspaceId: 'workspace',
      generation: 1,
      id: 'project',
      revision: '1',
      draftFingerprint: '1',
    },
    editorRevision: '1',
    assets: {},
    storage: {},
    analysisActivity: {},
    withLocalFiles: (action) => action(),
    setAssets(assets) {
      this.assets = assets;
    },
    setTimeline(value) {
      this.timeline = value;
    },
  };
}

const sha256 = 'a'.repeat(64);
const receipt = {
  name: '旁白.wav',
  path: '/managed/voice.wav',
  asset_id: sha256 + '.wav',
  sha256,
  kind: 'audio',
  duration: 2,
  has_audio: true,
  missing: false,
};
const file = new File([new Uint8Array(1024 * 1024 + 1)], '旁白.wav', { type: 'audio/wav' });

function mockBridge(context, choose) {
  const commands = [];
  context.after(() => {
    delete globalThis.window;
  });
  globalThis.window = {
    __TAURI__: {
      core: {
        async invoke(command, args, options) {
          commands.push(command);
          if (command === 'begin_media_drop') {
            assert.deepEqual(args, { name: file.name, size: file.size });
            return 0;
          }
          if (command === 'write_media_drop') {
            assert.equal(options.headers['x-drop-id'], '0');
            assert.ok(args instanceof ArrayBuffer);
            return;
          }
          if (command === 'choose_media') {
            assert.deepEqual(args, { slot: 'library', dropId: 0 });
            return choose();
          }
          assert.equal(command, 'cancel_media_drop');
        },
      },
    },
  };
  return commands;
}

test('确认才分块导入，原声和后续片段不动，素材与旁白一起写入', async (context) => {
  const app = project();
  const original = app.timeline;
  const commands = mockBridge(context, () => receipt);
  await addVoiceover(app, () => app, 'a1', 30, file);
  assert.deepEqual(commands, ['begin_media_drop', 'write_media_drop', 'write_media_drop', 'choose_media']);
  assert.equal(original.clips.length, 2);
  assert.deepEqual(app.timeline.clips.slice(0, 2), original.clips);
  const added = app.timeline.clips[2];
  assert.equal(added.start, 30);
  assert.equal(added.track, 'a1');
  assert.equal(added.duration, 60);
  assert.equal(added.in, 0);
  assert.deepEqual(app.assets.lib_1, receipt);
  assert.deepEqual(app.assets[added.asset], receipt);
});

test('确认前的锁定和本机文件占用不发起导入，导入中切换工程、时间线或锁轨都不写入', async (context) => {
  const app = project();
  const commands = mockBridge(context, () => receipt);
  app.timeline.tracks[0].locked = true;
  await assert.rejects(
    addVoiceover(app, () => app, 'a1', 30, file),
    /锁定/
  );
  app.timeline.tracks[0].locked = false;
  app.localFilesBusy = true;
  await assert.rejects(addVoiceover(app, () => app, 'a1', 30, file));
  assert.equal(commands.length, 0);
  app.localFilesBusy = false;
  const changed = project();
  changed.timeline.tracks[0].locked = true;
  for (const latest of [
    null,
    changed,
    { ...app, timelineActive: false },
    { ...app, editorProject: { ...app.editorProject, generation: 2 } },
    { ...app, editorProject: { ...app.editorProject, revision: '2' } },
    { ...app, timelineBook: { activeId: 'other' } },
    { ...app, editorRevision: '2' },
    { ...app, mcpActivity: 'running' },
    { ...app, renderMode: 'export' },
  ]) {
    let current = app;
    const pending = addVoiceover(app, () => current, 'a1', 30, file);
    current = latest;
    await assert.rejects(pending);
    assert.deepEqual(app.assets, {});
    assert.equal(app.timeline.clips.length, 2);
    if (latest) {
      assert.deepEqual(latest.assets, {});
      assert.equal(latest.timeline.clips.length, 2);
    }
  }
});

test('回执不是完整音频、超过空隙一帧或与离线素材冲突时，素材和时间线都保持原样', async (context) => {
  let response;
  mockBridge(context, () => response);
  const app = project();
  const before = app.timeline;
  for (const fields of [
    { kind: 'video' },
    { asset_id: 'other.wav' },
    { missing: true },
    { path: '' },
    { has_audio: false },
    { duration: '1' },
    { duration: NaN },
    { duration: 0.02 },
    { duration: 61 / 30 },
    { name: 'another.wav' },
  ]) {
    response = { ...receipt, ...fields };
    await assert.rejects(addVoiceover(app, () => app, 'a1', 30, file));
    assert.equal(app.timeline, before);
    assert.deepEqual(app.assets, {});
  }
  response = receipt;
  const offline = { lib_1: { ...receipt, missing: true, path: '' } };
  app.assets = offline;
  await assert.rejects(
    addVoiceover(app, () => app, 'a1', 30, file),
    /重新关联/
  );
  assert.equal(app.assets, offline);
});

test('原生导入失败会取消暂存，不泄漏底层诊断或提交半份工程', async (context) => {
  const app = project();
  const commands = mockBridge(context, () => {
    throw Error('ffprobe /internal/path');
  });
  await assert.rejects(
    addVoiceover(app, () => app, 'a1', 30, file),
    /未能导入旁白/
  );
  assert.equal(commands.at(-1), 'cancel_media_drop');
  assert.deepEqual(app.assets, {});
  assert.equal(app.timeline.clips.length, 2);
});

function microphone(context) {
  const track = {
    readyState: 'live',
    stop() {
      this.readyState = 'ended';
    },
  };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const input = { connect() {}, disconnect() {} };
  const processor = { connect() {}, disconnect() {} };
  const device = {
    track,
    stream,
    processor,
    requests: [],
    closed: false,
    async request() {
      return stream;
    },
    write(samples) {
      processor.onaudioprocess({ inputBuffer: { getChannelData: () => samples } });
    },
  };
  const originalContext = globalThis.AudioContext;
  const originalMedia = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
  context.after(() => {
    if (originalContext) globalThis.AudioContext = originalContext;
    else delete globalThis.AudioContext;
    if (originalMedia) Object.defineProperty(navigator, 'mediaDevices', originalMedia);
    else delete navigator.mediaDevices;
  });
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: {
      getUserMedia(constraints) {
        device.requests.push(constraints);
        return device.request();
      },
    },
  });
  globalThis.AudioContext = class {
    constructor() {
      device.context = this;
    }
    sampleRate = 48000;
    state = 'running';
    async resume() {}
    createMediaStreamSource() {
      return input;
    }
    createScriptProcessor() {
      return processor;
    }
    async close() {
      device.closed = true;
    }
  };
  return device;
}

test('手动开始仅请求麦克风，按实际采样率生成单声道 PCM16 WAV，停止时释放音频流', async (context) => {
  const device = microphone(context);
  const abort = new AbortController();
  context.after(() => abort.abort());
  const ready = Promise.withResolvers();
  assert.equal(device.requests.length, 0);
  const pending = recordVoiceover(30, abort.signal, ready.resolve);
  const { stop } = await ready.promise;
  assert.deepEqual(device.requests, [{ audio: true, video: false }]);
  const data = new Float32Array(1600);
  data.set([-2, -0.5, 0, 0.5, 2]);
  device.write(data);
  stop();
  const wave = await pending;
  assert.equal(wave.type, 'audio/wav');
  assert.match(wave.name, /\.wav$/u);
  const bytes = Buffer.from(await wave.arrayBuffer());
  assert.equal(bytes.toString('ascii', 0, 4), 'RIFF');
  assert.equal(bytes.readUInt32LE(4), 3236);
  assert.equal(bytes.toString('ascii', 8, 16), 'WAVEfmt ');
  assert.equal(bytes.readUInt32LE(16), 16);
  assert.equal(bytes.readUInt16LE(20), 1);
  assert.equal(bytes.readUInt16LE(22), 1);
  assert.equal(bytes.readUInt32LE(24), 48000);
  assert.equal(bytes.readUInt32LE(28), 96000);
  assert.equal(bytes.readUInt16LE(32), 2);
  assert.equal(bytes.readUInt16LE(34), 16);
  assert.equal(bytes.toString('ascii', 36, 40), 'data');
  assert.equal(bytes.readUInt32LE(40), 3200);
  assert.deepEqual(
    [44, 46, 48, 50, 52].map((offset) => bytes.readInt16LE(offset)),
    [-32768, -16384, 0, 16384, 32767]
  );
  assert.equal(device.track.readyState, 'ended');
  assert.equal(device.closed, true);
});

test('取消时不等系统授权，迟到的音频流立即释放，不进入录制', async (context) => {
  const device = microphone(context);
  const request = Promise.withResolvers();
  device.request = () => request.promise;
  const abort = new AbortController();
  const result = recordVoiceover(30, abort.signal, assert.fail);
  abort.abort();
  await new Promise((resolve) => setImmediate(resolve));
  try {
    assert.equal(device.closed, true);
  } finally {
    request.resolve(device.stream);
  }
  assert.equal(await result, undefined);
  assert.equal(device.track.readyState, 'ended');
});

test('设备被拔出时释放资源，不提供无效文件', async (context) => {
  const device = microphone(context);
  const ready = Promise.withResolvers();
  const pending = recordVoiceover(30, new AbortController().signal, ready.resolve);
  await ready.promise;
  device.track.readyState = 'ended';
  device.track.onended();
  await assert.rejects(pending, /中断/);
  assert.equal(device.closed, true);
});

test('到达一帧的空隙末尾即停止，丢弃超出边界的采样', async (context) => {
  const device = microphone(context);
  const ready = Promise.withResolvers();
  const pending = recordVoiceover(1, new AbortController().signal, ready.resolve);
  await ready.promise;
  device.write(new Float32Array(2048));
  const wave = await pending;
  assert.equal(wave.size, 3244);
  assert.equal(device.track.readyState, 'ended');
});

test('拒绝授权不会重试，已取消的请求不会打开麦克风', async (context) => {
  const device = microphone(context);
  device.request = async () => {
    throw new DOMException('权限', 'NotAllowedError');
  };
  await assert.rejects(recordVoiceover(30, new AbortController().signal, assert.fail), {
    name: 'NotAllowedError',
  });
  assert.equal(device.closed, true);
  await recordVoiceover(30, AbortSignal.abort(), assert.fail);
  assert.equal(device.requests.length, 1);
});

test('停止前不足一帧不生成空素材，正在录制时取消也不会返回试听文件', async (context) => {
  const device = microphone(context);
  const ready = Promise.withResolvers();
  const pending = recordVoiceover(30, new AbortController().signal, ready.resolve);
  const progress = await ready.promise;
  device.write(new Float32Array(30));
  progress.stop();
  await assert.rejects(pending, { name: 'DataError' });
  assert.equal(device.closed, true);
  device.track.readyState = 'live';
  device.closed = false;
  const abort = new AbortController();
  const started = Promise.withResolvers();
  const cancelled = recordVoiceover(30, abort.signal, started.resolve);
  await started.promise;
  device.write(new Float32Array(2048));
  abort.abort();
  assert.equal(await cancelled, undefined);
  assert.equal(device.track.readyState, 'ended');
  assert.equal(device.closed, true);
});

test('确认前工程已切换、文件为空或非音频、片段已满时均不创建导入暂存', async (context) => {
  const app = project();
  const commands = mockBridge(context, () => receipt);
  const next = { ...app, editorRevision: '2' };
  await assert.rejects(addVoiceover(app, () => next, 'a1', 30, file));
  for (const invalid of [new File([], '空.wav'), new File(['x'], '图片.png')])
    await assert.rejects(addVoiceover(app, () => app, 'a1', 30, invalid));
  app.timeline.clips = Array.from({ length: 1000 }, (_, i) => clip(String(i), 'v1', i, 1));
  await assert.rejects(
    addVoiceover(app, () => app, 'a1', 30, file),
    /1000|已满|1024/
  );
  assert.equal(commands.length, 0);
});

test('素材库满时拒绝新素材，重用同一份已授权音频仍可上轨', async (context) => {
  const app = project();
  mockBridge(context, () => receipt);
  const assets = Object.fromEntries(
    Array.from({ length: 1024 }, (_, index) => [
      'lib_' + index,
      { ...receipt, asset_id: String(index).padStart(64, '0') + '.wav' },
    ])
  );
  app.assets = assets;
  await assert.rejects(
    addVoiceover(app, () => app, 'a1', 30, file),
    /1000|已满|1024/
  );
  assert.equal(app.assets, assets);
  assert.equal(app.timeline.clips.length, 2);
  app.assets.lib_2 = { ...receipt, name: '保留的旁白名' };
  await addVoiceover(app, () => app, 'a1', 30, file);
  assert.equal(app.assets[app.timeline.clips.at(-1).asset].name, '保留的旁白名');
});

test('音频上下文被系统暂停后立即停用麦克风', async (context) => {
  const device = microphone(context);
  const ready = Promise.withResolvers();
  const abort = new AbortController();
  context.after(() => abort.abort());
  const pending = recordVoiceover(30, abort.signal, ready.resolve);
  await ready.promise;
  device.context.state = 'suspended';
  device.context.onstatechange();
  await assert.rejects(pending, /中断/);
  assert.equal(device.track.readyState, 'ended');
  assert.equal(device.closed, true);
});
