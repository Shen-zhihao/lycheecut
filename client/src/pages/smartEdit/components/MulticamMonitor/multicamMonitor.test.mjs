// 验证授权素材、公共帧定位和实时切镜的剪点约束。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import { after, test } from 'node:test';

const source = new URL(import.meta.url.split('/pages/smartEdit/')[0] + '/');
const hooks = registerHooks({
  resolve(name, context, next) {
    if (name === './uploadState' && context.parentURL === new URL('native.ts', source).href)
      return next('./uploadState.ts', context);
    if (!name.startsWith('@/')) return next(name, context);
    return {
      shortCircuit: true,
      url: new URL(name === '@/native' ? 'native.ts' : name.slice(2) + '/index.ts', source).href,
    };
  },
});
const previous = globalThis.window;
globalThis.window = {
  __TAURI__: { core: { convertFileSrc: (path, protocol) => protocol + '://localhost/' + path } },
};
after(() => {
  hooks.deregister();
  if (previous === undefined) delete globalThis.window;
  else globalThis.window = previous;
});
const { monitorSources, validCuts, editCut, cutIndex, commonFrame, framesReady } =
  await import('@/pages/smartEdit/components/MulticamMonitor/lib/multicam');
const workspaceId = '12345678-0000-0000-0000-000000000001';
function selection() {
  const angles = ['a', 'b'].map((slot, index) => ({
    slot,
    inFrame: index * 30,
    asset: {
      asset_id: slot.repeat(64) + '.webm',
      kind: 'video',
      path: '/ignored',
      duration: 4,
      has_audio: index === 0,
      name: slot,
    },
  }));
  return { workspaceId, angles, fps: 30, duration: 90, master: 'a' };
}
const cuts = [
  { frame: 0, slot: 'a' },
  { frame: 15, slot: 'b' },
  { frame: 30, slot: 'a' },
];

test('每路只走授权视频地址，允许从机无声、不同入点和取材到素材末尾', () => {
  const result = monitorSources(selection());
  assert.deepEqual(
    result.map((item) => item.url),
    ['a', 'b'].map(
      (slot) => 'talkpreview://localhost/source/' + workspaceId + '/' + slot.repeat(64) + '.webm'
    )
  );
});

test('手动对齐可选无声主机位，不能让有声从机接替发声', () => {
  const unknown = selection();
  delete unknown.angles[0].asset.has_audio;
  assert.ok(monitorSources(unknown).every((source) => source.muted));
  const result = monitorSources({ ...selection(), master: 'b' });
  assert.deepEqual(
    result.map((source) => source.muted),
    [true, true]
  );
  assert.deepEqual(
    monitorSources(selection()).map((source) => source.muted),
    [false, true]
  );
});

test('拒绝缺失授权、机位重复、主机不存在、非视频和越界取材', () => {
  for (const change of [
    (input) => {
      input.workspaceId = 'invalid';
    },
    (input) => {
      input.angles.pop();
    },
    (input) => {
      input.angles[1].slot = 'a';
    },
    (input) => {
      input.angles[0].asset.missing = true;
    },
    (input) => {
      input.angles[0].asset.path = '';
    },
    (input) => {
      input.angles[1].asset.kind = 'image';
    },
    (input) => {
      input.angles[1].asset.asset_id = 'b'.repeat(64) + '.mp3';
    },
    (input) => {
      delete input.angles[0].asset.asset_id;
    },
    (input) => {
      input.master = 'c';
    },
    (input) => {
      input.angles[0].inFrame = -1;
    },
    (input) => {
      input.angles[1].inFrame = 1.25;
    },
    (input) => {
      input.duration = 91;
    },
    (input) => {
      input.duration = 0;
    },
    (input) => {
      input.fps = 0;
    },
  ]) {
    const input = selection();
    change(input);
    assert.equal(typeof monitorSources(input), 'string');
  }
});

test('每路均须解码出有效画面，定位时禁止切镜，播放用主机实时位置核对漂移', () => {
  const { angles, fps } = selection();
  const first = {
    readyState: 4,
    videoWidth: 320,
    videoHeight: 180,
    seeking: false,
    currentTime: 0.5,
    error: null,
  };
  const second = { ...first, currentTime: 1.5 };
  const ready = (videos, playing = false) =>
    framesReady(videos, angles, fps, playing ? { master: 0 } : { frame: 15 });
  assert.ok(ready([first, second]));
  assert.equal(ready([first]), false);
  for (const patch of [
    { readyState: 1 },
    { videoWidth: 0 },
    { videoHeight: 0 },
    { seeking: true },
    { error: {} },
    { currentTime: 1.52 },
  ])
    assert.equal(ready([first, { ...second, ...patch }]), false);
  assert.ok(
    ready(
      [
        { ...first, currentTime: 0.6 },
        { ...second, currentTime: 1.61 },
      ],
      true
    )
  );
  assert.equal(ready([first, { ...second, currentTime: 2 }], true), false);
  assert.equal(framesReady([first, second], angles, 60, { master: 1 }), false);
});

test('剪点必须从零开始、严格递增、属于当前机位且不超出公共区间', () => {
  const { angles, duration } = selection();
  assert.ok(validCuts(cuts, angles, duration));
  for (const invalid of [
    [],
    cuts.slice(1),
    [cuts[0], cuts[2]],
    ...[-1, 0, 1.3, 90].map((frame) => [cuts[0], { frame, slot: 'b' }]),
    [cuts[0], { frame: 1, slot: 'unknown' }],
    [...cuts, { frame: 18, slot: 'b' }],
  ])
    assert.equal(validCuts(invalid, angles, duration), false);
});

test('主声时间扣除入点，秒数换算保留整数帧边界，末帧后返回公共终点', () => {
  assert.equal(commonFrame(0.58, 10, 50, 20), 19);
  assert.equal(commonFrame(0.6, 10, 50, 20), 20);
  assert.equal(commonFrame(0.99, 24, 24, 72), 0);
  assert.equal(commonFrame(2.033, 30, 30, 90), 30);
  assert.equal(commonFrame(2.034, 30, 30, 90), 31);
  assert.equal(commonFrame(4.8, 30, 30, 90), 90);
  assert.equal(cutIndex(cuts, 14), 0);
  assert.equal(cutIndex(cuts, 15), 1);
  assert.equal(cutIndex(cuts, 89), 2);
});

test('倒回插入保留未来剪点，同帧替换与相邻机位合并，不改写原数组', () => {
  const before = structuredClone(cuts);
  assert.deepEqual(editCut(cuts, 8, 'c'), [cuts[0], { frame: 8, slot: 'c' }, ...cuts.slice(1)]);
  assert.deepEqual(editCut(cuts, 8, 'b'), [cuts[0], { frame: 8, slot: 'b' }, cuts[2]]);
  assert.deepEqual(editCut(cuts, 15, 'a'), [cuts[0]]);
  assert.deepEqual(editCut(cuts, 0, 'b'), [{ frame: 0, slot: 'b' }, cuts[2]]);
  assert.equal(editCut(cuts, 12, 'a'), cuts);
  assert.deepEqual(cuts, before);
});

test('删除中间剪点合并前后同机位，不能删除首帧或非剪点', () => {
  assert.deepEqual(editCut(cuts, 15), [cuts[0]]);
  assert.equal(editCut(cuts, 0), cuts);
  assert.equal(editCut(cuts, 16), cuts);
});

test('计入零帧共 500 点，仍可同帧修改或前移下一剪点，禁止新增第 501 点', () => {
  const full = Array.from({ length: 500 }, (_, index) => ({ frame: index * 2, slot: index % 2 ? 'b' : 'a' }));
  assert.equal(editCut(full, 999, 'a'), undefined);
  assert.equal(editCut(full, 998, 'c').length, 500);
  assert.equal(editCut(full, 1, 'b')[1].frame, 1);
  assert.equal(editCut(full, 2).length, 498);
  assert.equal(validCuts([...full, { frame: 999, slot: 'a' }], selection().angles, 1000), false);
});
