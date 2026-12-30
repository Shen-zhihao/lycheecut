// 只用合成立体声包络和内存时间线，覆盖实测电平、静音、独奏和写回边界。
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  applyMix,
  createBus,
  removeBus,
  writePoint,
  sampleMix,
  channelList,
  decibels,
  exportProblem,
  indexMeters,
  meterAt,
  sliderValue,
} from './index.ts';

function signal(id, peaks = [0, 0, 0.25, 0.75], rate = 20) {
  return indexMeters({ rate, channels: [{ id, peaks }] }).get(id);
}

function session() {
  const video = { id: 'v', name: '对白', kind: 'video', hidden: true, muted: false };
  const audio = { id: 'a', name: '环境', kind: 'audio', hidden: false, muted: false };
  const photo = { ...video, id: 'image', name: '静帧' };
  const clips = [
    { id: 'one', track: 'v', asset: 'shot', start: 60, duration: 120 },
    { id: 'two', track: 'a', asset: 'ambience', start: 0, duration: 180 },
  ];
  const timeline = { tracks: [audio, video, photo], clips, fps: 30, transcriptSource: 'keep' };
  const sound = { kind: 'audio' };
  const footage = { kind: 'video', has_audio: true };
  const rows = [
    { kind: 'video', track: photo, items: [] },
    { kind: 'video', track: video, items: [{ clip: clips[0], asset: footage }] },
    { kind: 'audio', track: video, linked: true, badge: 'A1', items: [{ clip: clips[0], asset: footage }] },
    { kind: 'audio', track: audio, badge: 'A2', items: [{ clip: clips[1], asset: sound }] },
  ];
  const channels = () => channelList(timeline, rows);
  return { video, audio, timeline, clips, rows, channels };
}

test('总线可接收多条轨道，复位与删除不覆盖轨道参数或锁定的路由', () => {
  const { timeline, rows } = session();
  let next = createBus(timeline, '环境组', 'v');
  const id = next.master.buses[0].id;
  assert.equal(next.tracks[1].busId, id);
  next = applyMix(next, 'a', { busId: id });
  next = applyMix(next, id, { gainDb: -4, dereverb: 32 });
  assert.equal(next.master.buses[0].gainDb, -4);
  assert.equal(channelList(next, rows).at(-2).id, id);
  next = applyMix(next, id, 'reset');
  assert.deepEqual(next.master.buses[0], { id, name: '环境组' });
  const locked = structuredClone(next);
  locked.tracks[0].locked = true;
  assert.throws(() => removeBus(locked, id), /锁/);
  assert.deepEqual(removeBus(next, id), timeline);
});
test('在同帧重复写增益和声像只更新一个点，保持模式不提前跳变', () => {
  let mix = {};
  for (const point of [
    { frame: 30, gainDb: 0, pan: 100 },
    { frame: 0, gainDb: -12, pan: -100 },
    { frame: 0, gainDb: -6, pan: -100 },
  ])
    mix = writePoint(mix, point);
  assert.equal(mix.mixAutomation.length, 2);
  assert.deepEqual(sampleMix(mix, 15), { gainDb: -3, pan: 0 });
  mix = writePoint(mix, { ...mix.mixAutomation[0], curve: 'hold' });
  assert.equal(sampleMix(mix, 29).pan, -100);
  assert.equal(sampleMix(mix, 30).pan, 100);
});

test('以输出帧读取交错 L/R，在 20 Hz 的边界向下取整并支持其他采样频率', () => {
  const source = signal('v', [0.5, 0.25, 1.2, 0.1, 0, 0]);
  assert.deepEqual(meterAt(source, 1), { left: 0.5, right: 0.25, holdLeft: 0.5, holdRight: 0.25 });
  assert.deepEqual(meterAt(source, 2), { left: 1.2, right: 0.1, holdLeft: 1.2, holdRight: 0.25 });
  assert.equal(meterAt(source, 3).right, 0);
  assert.equal(meterAt(signal(null, [0, 0, 0.75, 1], 10), 3).left, 0.75);
  assert.equal(meterAt(source, 5), undefined);
  assert.equal(meterAt(source, -1), undefined);
});

test('峰值只保持过去一秒，回退不引用未来，超过满刻度的值不能被截到 0 dBFS', () => {
  const peaks = new Array(88).fill(0);
  peaks[0] = 2;
  peaks[1] = 0.5;
  peaks[41] = 1.5;
  const source = signal(null, peaks);
  assert.equal(meterAt(source, 29).holdLeft, 2);
  assert.equal(meterAt(source, 30).holdLeft, 0);
  assert.equal(meterAt(source, 30).holdRight, 1.5);
  assert.equal(meterAt(source, 0).holdRight, 0.5);
  assert.equal(decibels(2).toFixed(2), '6.02');
  assert.equal(decibels(0.5).toFixed(2), '-6.02');
  assert.equal(decibels(0), -Infinity);
});

test('五种帧率的播放头均按实际秒数切换窗口，峰值保持一秒', () => {
  const peaks = new Array(44).fill(0);
  peaks[0] = 1;
  peaks[40] = 0.5;
  const data = signal('v', peaks);
  for (const fps of [24, 25, 30, 50, 60]) {
    assert.equal(meterAt(data, fps - 1, fps).holdLeft, 1);
    assert.equal(meterAt(data, fps, fps).left, 0.5);
    assert.equal(meterAt(data, fps, fps).holdLeft, 0.5);
  }
});

test('实测全零与数据缺失不同，不能将缺轨、空包络、缺少右声道或片尾误作实测静音', () => {
  const levels = indexMeters({ rate: 20, channels: [{ id: null, peaks: [0, 0] }] });
  assert.equal(meterAt(levels.get('a'), 0), undefined);
  assert.equal(meterAt(signal('a', []), 0), undefined);
  assert.equal(meterAt(signal('a', [0.1]), 0), undefined);
  assert.equal(meterAt(levels.get(null), 0).holdLeft, 0);
  assert.equal(meterAt(levels.get(null), 2), undefined);
});

test('仅显示声音行，联动原声使用画面轨 ID，隐藏画面不影响声音，主输出 ID 为 null', () => {
  const { channels } = session();
  const list = channels();
  assert.deepEqual(
    list.map((item) => item.id),
    ['v', 'a', null]
  );
  assert.match(list[0].name, /原声/);
  for (const channel of list) assert.equal(exportProblem(channel, signal(channel.id)), '');
});

test('导出核对整条包络，当前间隙不阻止导出，静音、未独奏、空轨与禁用片段不可导出', () => {
  const { video, audio, clips, rows, channels } = session();
  const canExport = () => channels().map((channel) => !exportProblem(channel, signal(channel.id)));
  assert.deepEqual(canExport(), [true, true, true]);
  video.solo = true;
  assert.deepEqual(canExport(), [true, false, true]);
  video.muted = true;
  assert.deepEqual(canExport(), [false, false, false]);
  video.solo = false;
  audio.muted = true;
  assert.deepEqual(canExport(), [false, false, false]);
  audio.muted = false;
  for (const field of ['disabled', 'audioMuted', 'audioDetached']) {
    clips[1][field] = true;
    assert.deepEqual(canExport(), [false, false, false]);
    delete clips[1][field];
  }
  rows[3].items[0].asset.missing = true;
  assert.deepEqual(canExport(), [false, false, false]);
  rows[3].items = [];
  assert.deepEqual(canExport(), [false, false, false]);
});

test('主输出静音或所有样本全零不导出，缺少轨道实测结果时不冒用主输出', () => {
  const { timeline, channels } = session();
  const master = channels().at(-1);
  assert.ok(exportProblem(master, signal(null, [0, 0])));
  assert.ok(exportProblem(channels()[0], undefined));
  assert.ok(exportProblem(channels()[1], signal('a', [0, 0])));
  timeline.master = { muted: true };
  assert.ok(exportProblem(channels().at(-1), signal(null)));
});

test('单轨改动仅复制目标，其他轨、片段、压低设置、主输出、转写元数据保持原样', () => {
  const { timeline, video, audio } = session();
  timeline.master = { limiterDb: -2 };
  Object.assign(video, { duckUnder: 'a', duckDb: 12, color: '#137343', height: 88 });
  const next = applyMix(timeline, 'v', { gainDb: -8.5 });
  assert.deepEqual(next.tracks[1], { ...video, gainDb: -8.5 });
  assert.equal(next.tracks[0], audio);
  assert.equal(next.clips, timeline.clips);
  assert.equal(next.master, timeline.master);
  assert.equal(next.transcriptSource, 'keep');
  assert.equal(video.gainDb, undefined);
  assert.equal(applyMix(next, 'v', { gainDb: -8.5 }), next);
  assert.equal(applyMix(next, 'missing', { pan: 1 }), next);
  video.locked = true;
  assert.equal(applyMix(timeline, 'v', { muted: true }), timeline);
  assert.equal(applyMix(timeline, 'v', 'reset'), timeline);
});

test('主输出旁通保留电平、声像、静音与处理器参数，复位保留静音，未启用处理器不残留', () => {
  const { timeline } = session();
  const mix = {
    gainDb: 12,
    pan: -100,
    muted: true,
    compressor: { thresholdDb: -30, ratio: 4 },
    deEss: 40,
    reverb: 60,
    limiterDb: 0,
  };
  const initial = applyMix(timeline, null, mix);
  const bypass = applyMix(initial, null, { bypass: true });
  assert.deepEqual(bypass.master, { ...mix, bypass: true });
  assert.equal(bypass.tracks, timeline.tracks);
  const reset = applyMix(bypass, null, 'reset');
  assert.deepEqual(reset.master, { muted: true });
  assert.equal(applyMix(reset, null, 'reset'), reset);
  assert.equal(applyMix(reset, null, { muted: false }).master, undefined);
  assert.equal(applyMix(initial, null, { limiterDb: undefined }).master.limiterDb, undefined);
});

test('推子和声像按可拖动长度及步长转换，越界吸附端点', () => {
  assert.equal(sliderValue(-0.1, -60, 12, 0.1), -60);
  assert.equal(sliderValue(0.5, -60, 12, 0.1), -24);
  assert.equal(sliderValue(0.999, -60, 12, 0.1), 11.9);
  assert.equal(sliderValue(1.2, -100, 100, 1), 100);
  assert.equal(sliderValue(0.5, -100, 100, 1), 0);
});
