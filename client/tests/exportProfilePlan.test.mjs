// 在内存中核对本地多轨导出规格、原时间轴区间和文件体积预算。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (name !== '@/domain/delivery') return next(name, context);
    return next(new URL('../src/domain/delivery/index.ts', import.meta.url).href, context);
  },
});
const { planDelivery, originalDelivery, exportExtension, estimateBytes, bitrateForTarget } =
  await import('@/domain/delivery').finally(() => hooks.deregister());

const source = { width: 1920, height: 1080, fps: 30 };
const video = { kind: 'video', codec: 'h264', container: 'mp4', fps: 30, audio: 'aac', encoder: 'auto' };
const prores = { ...video, codec: 'prores', container: 'mov', encoder: 'cpu', audio: 'pcm' };
const transparent = { ...prores, codec: 'prores4444' };
const wav = { kind: 'audio', codec: 'wav' };
const subtitles = { kind: 'subtitles', format: 'srt' };
function plan(profile) {
  return planDelivery(source, 10, undefined, { ...originalDelivery, profile });
}

test('原设置不生成交付参数，单独设置规格会复制到全片，不影响工程及原选项', () => {
  assert.equal(plan(undefined).value, undefined);
  for (const profile of [video, prores, transparent, wav, subtitles]) {
    const result = plan(profile);
    assert.equal(result.problem, '');
    assert.deepEqual(result.value, {
      width: 1920,
      height: 1080,
      x: 0.5,
      y: 0.5,
      start: 0,
      end: 300,
      profile,
    });
    assert.notEqual(result.value.profile, profile);
  }
});

test('改变编码帧率仍按 30 fps 传入半开区间，并保留取景和响度', () => {
  const range = { start: 29, end: 30 };
  for (const fps of [24, 25, 30, 50, 60]) {
    const profile = { ...video, codec: 'hevc', fps, bitrateKbps: 200000, audioKbps: 320 };
    const result = planDelivery(source, 10, range, {
      size: { width: 1080, height: 1920 },
      offset: 0.25,
      loudness: -16,
      rangeOnly: true,
      profile,
    });
    assert.equal(result.problem, '');
    assert.deepEqual(result.frames, range);
    assert.deepEqual(result.value, {
      width: 1080,
      height: 1920,
      x: 0.25,
      y: 0.5,
      ...range,
      loudness: -16,
      profile,
    });
  }
});

test('扩展名按容器和独立流格式确定，AAC 用 m4a，码率允许枚举与上下界', () => {
  assert.equal(exportExtension(), 'mp4');
  for (const [profile, extension] of [
    [{ ...video, bitrateKbps: 128, audio: 'none' }, 'mp4'],
    [{ ...video, container: 'mov', audio: 'pcm' }, 'mov'],
    [prores, 'mov'],
    [transparent, 'mov'],
    [{ ...transparent, audio: 'aac', audioKbps: 256 }, 'mov'],
    [{ ...transparent, audio: 'none' }, 'mov'],
    [wav, 'wav'],
    [{ kind: 'audio', codec: 'mp3' }, 'mp3'],
    [{ kind: 'audio', codec: 'aac' }, 'm4a'],
    [subtitles, 'srt'],
    [{ ...subtitles, format: 'ass' }, 'ass'],
  ]) {
    assert.equal(plan(profile).problem, '');
    assert.equal(exportExtension(profile), extension);
  }
  for (const rate of [128, 192, 256, 320]) {
    assert.equal(plan({ ...video, audioKbps: rate }).problem, '');
    for (const codec of ['mp3', 'aac'])
      assert.equal(plan({ kind: 'audio', codec, bitrateKbps: rate }).problem, '');
  }
});

test('不合法的字段、组合及数值阻止生成交付参数，不能静默改用原格式', () => {
  for (const profile of [
    null,
    false,
    [],
    {},
    { kind: 'file' },
    { ...video, codec: 'h265' },
    { ...video, container: 'mkv' },
    { ...video, encoder: 'gpu' },
    { ...video, audio: 'mp3' },
    { ...video, fps: 29.97 },
    { ...video, fps: '30' },
    { ...video, audio: 'pcm' },
    { ...video, audio: 'none', audioKbps: 192 },
    { ...video, audioKbps: 160 },
    { ...prores, audio: 'aac', container: 'mp4' },
    { ...prores, encoder: 'auto' },
    { ...prores, bitrateKbps: 50000 },
    { ...prores, audioKbps: 128 },
    { ...transparent, audio: 'none', container: 'mp4' },
    { ...transparent, encoder: 'auto' },
    { ...transparent, bitrateKbps: 50000 },
    { ...transparent, audioKbps: 128 },
    { ...transparent, alpha: true },
    { ...wav, bitrateKbps: 192 },
    { ...wav, codec: 'flac' },
    { kind: 'audio', codec: 'mp3', bitrateKbps: 0 },
    { kind: 'audio', codec: 'aac', bitrateKbps: '192' },
    { ...subtitles, format: 'vtt' },
    { ...subtitles, codec: 'h264' },
    { ...video, path: '/fixture/output.mp4' },
    ...[127, 200001, 128.5, NaN, Infinity, null, '2000'].map((bitrateKbps) => ({ ...video, bitrateKbps })),
  ]) {
    const result = planDelivery(source, 10, undefined, { ...originalDelivery, loudness: -14, profile });
    assert.ok(result.problem, JSON.stringify(profile));
    assert.equal(result.value, undefined);
  }
});

test('体积估算按默认画面码率、AAC、无声、24 位双声道及 ProRes HQ 区分', () => {
  assert.equal(estimateBytes(undefined, 1920, 1080, 8), 10297175);
  assert.equal(estimateBytes({ ...video, audio: 'none' }, 320, 240, 8), 2537500);
  assert.equal(estimateBytes({ ...video, codec: 'hevc', bitrateKbps: 8000 }, 1920, 1080, 10), 10393600);
  assert.equal(estimateBytes({ ...video, bitrateKbps: 7680, audioKbps: 320 }, 1920, 1080, 10), 10150000);
  assert.equal(estimateBytes(prores, 1920, 1080, 10), 282048200);
  assert.equal(estimateBytes(transparent, 1920, 1080, 10), 421610700);
  assert.equal(estimateBytes({ ...prores, audio: 'none', fps: 60 }, 3840, 2160, 5), 1116500000);
  assert.equal(estimateBytes(wav, 1920, 1080, 10), 2923200);
  assert.equal(estimateBytes({ kind: 'audio', codec: 'mp3', bitrateKbps: 320 }, 1920, 1080, 10), 406000);
  assert.equal(estimateBytes({ kind: 'audio', codec: 'aac' }, 1920, 1080, 10), 243600);
  assert.equal(estimateBytes(subtitles, 1920, 1080, 10), undefined);
  for (const invalid of [0, -1, NaN, Infinity]) {
    assert.equal(estimateBytes(video, 1920, 1080, invalid), undefined);
    assert.equal(estimateBytes(video, invalid, 1080, 10), undefined);
  }
});

test('十进制 MB 预算先扣封装与音频再向下取整，越界时不夹到允许范围', () => {
  assert.equal(bitrateForTarget(100, 60, 192), 12944);
  assert.equal(bitrateForTarget(10.3936, 10, 192), 8000);
  assert.equal(bitrateForTarget(0.12992, 8, 0), 128);
  assert.equal(bitrateForTarget(203.19488, 8, 192), 200000);
  assert.equal(bitrateForTarget(10.15, 10, 2304), 5696);
  for (const args of [
    [0.1, 8, 192],
    [0.324799, 8, 192],
    [203.195895, 8, 192],
    [0, 10, 0],
    [1, 0, 0],
    [1, -1, 0],
    [1, 10, -1],
    [NaN, 1, 0],
    [1, Infinity, 0],
    [1, 1, NaN],
  ]) {
    assert.equal(bitrateForTarget(...args), undefined, JSON.stringify(args));
  }
});
