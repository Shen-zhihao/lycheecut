// 只验证正式导出的播放列表、进度和核验。试剪、分析和预览保留原合成路径。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import timelineRenderer from '../../packages/renderer/timeline.cjs';
import { runTimeline } from '../../packages/renderer/timeline-run.cjs';

const clip = { track: 'video', asset: 'main', in: 0, duration: 60, fade_in: 0, fade_out: 0, volume_db: 0 };
const timeline = {
  version: 1, fps: 30, width: 1080, height: 1920, tracks: [{ id: 'empty', kind: 'audio' }, { id: 'video', kind: 'video' }],
  clips: [{ ...clip, id: 'last', start: 60, in: 90 }, { ...clip, id: 'first', start: 0 }]
};
const video = {
  codec_type: 'video', codec_name: 'h264', width: 480, height: 854, sample_aspect_ratio: '1:1', field_order: 'progressive',
  pix_fmt: 'yuv420p', color_space: 'bt709', color_transfer: 'iec61966-2-1', color_primaries: 'bt709', color_range: 'tv',
  start_time: '0.000000', avg_frame_rate: '24/1', r_frame_rate: '24/1', duration: '6'
};
const audio = { codec_type: 'audio', codec_name: 'aac', channels: 2, sample_rate: '48000', start_time: '0.000000', duration: '6' };
const probes = new Map([['main', [video, audio]]]);
const assets = { main: { kind: 'video', path: fileURLToPath(import.meta.url), duration: 6 } };
test('顺序导出使用同一播放列表，按时间排序，保留半开裁剪和独立音量滤镜', () => {
  const sequence = timelineRenderer.sequenceLayout(timeline, {}, probes);
  assert.equal(sequence.aspectRatios.get('main'), 1078 * 854 / (1920 * 480));
  const xml = timelineRenderer.timelineXML(timeline, assets, { sequence });
  assert.equal(xml.match(/<playlist /g).length, 1);
  assert.match(xml, /<entry producer="p0" in="0" out="59"\/><entry producer="p1" in="90" out="149"\/>/);
  assert.equal(xml.match(/>volume</g).length, 2);
  assert.doesNotMatch(xml, /tractor|background|>mix<|affine|<blank/);
  assert.match(timelineRenderer.timelineXML(timeline, assets), /affine/);
});

test('有轨道合成、自动化或素材信息不兼容时沿用原合成', () => {
  for (const change of [
    draft => draft.clips[0].start++, draft => draft.clips[1].start++,
    draft => draft.clips[0].volume_db--, draft => draft.clips[0].fade_out++,
    draft => { draft.clips[0].start--; draft.clips[0].fade_in++; },
    draft => draft.tracks[1].hidden = true, draft => draft.tracks[1].muted = true,
    draft => { draft.tracks.push({ id: 'v2', kind: 'video' }); draft.clips[0].track = 'v2'; },
    draft => draft.clips[0].track = 'empty', draft => draft.clips[0].asset = 'still'
  ]) {
    const draft = structuredClone(timeline);
    change(draft);
    assert.equal(timelineRenderer.sequenceLayout(draft, {}, probes), null, String(change));
  }
  for (const point of [{ speed: 2, gain: 1 }, { speed: 1, gain: 0.5 }]) {
    const editing = { automation: { version: 1, points: [{ at: 0, ...point }] } };
    assert.equal(timelineRenderer.sequenceLayout(timeline, editing, probes), null);
    assert.match(timelineRenderer.timelineXML(timeline, assets, { editing }), /timeremap/);
  }
  for (const streams of [
    [video], [audio], [video, audio, audio], [video, { ...audio, duration: '3' }], [video, { ...audio, start_time: '0.2' }],
    ...[{ width: 854, height: 480 }, { sample_aspect_ratio: '3:2' }, { field_order: 'tt' }, { tags: { rotate: '90' } },
    { side_data_list: [{ rotation: -90 }] }, { pix_fmt: 'yuva420p' }, { color_transfer: 'smpte2084' },
    { avg_frame_rate: '23/1' }, { start_time: undefined }].map(change => [{ ...video, ...change }, audio])
  ]) assert.equal(timelineRenderer.sequenceLayout(timeline, {}, new Map([['main', streams]])), null, JSON.stringify(streams));
});

test('校验每个片段的音轨末尾，只允许一毫秒的封装时间取整', () => {
  const tail = { ...timeline, clips: [{ ...clip, id: 'end', start: 0, in: 32, duration: 1 }] };
  const check = duration => timelineRenderer.sequenceLayout(tail, {}, new Map([['main', [
    { ...video, duration: '1.1' }, { ...audio, duration }
  ]]]));
  assert.equal(check('1.066667'), null);
  assert.equal(check('1.098'), null);
  assert.equal(check('1.098999'), null);
  assert.ok(check('1.099000'));
  assert.ok(check('1.099333'));
  assert.ok(check('1.1'));
});

test('按实际阶段进度和单调时间估速，冷启动、换阶段和进度不足时不沿用旧估算', async () => {
  const { timelineProgress } = await import('../../packages/renderer/timelineProgress.cjs');
  let now = 0;
  const events = [];
  const report = stage => timelineProgress(stage, 3000, 30, value => events.push(value), () => now);
  const update = report('sequence-encode');
  now = 5000;
  update(0);
  assert.equal(events.at(-1).speed, undefined);
  now = 7000;
  update(300);
  assert.equal(events.at(-1).percent, 10);
  assert.equal(events.at(-1).speed, 5);
  assert.equal(events.at(-1).remainingSeconds, 18);
  const count = events.length;
  update(310);
  now = 8000;
  update(NaN); update(299);
  assert.equal(events.length, count);
  now = 30000;
  update(301);
  assert.equal(events.at(-1).speed, undefined);
  now += 1000;
  update(451);
  assert.equal(events.at(-1).speed, 5);
  assert.equal(events.at(-1).remainingSeconds, 17);
  const next = report('verify-decode');
  next(1);
  assert.equal(events.at(-1).stage, 'verify-decode');
  assert.equal(events.at(-1).speed, undefined);
  now += 2000;
  next(3000);
  assert.ok(events.at(-1).percent < 100);
  assert.equal(events.at(-1).remainingSeconds, undefined);
});

test('真实导出切点、缓存复用、字幕与完整核验均按阶段上报，未发布前可取消', async context => {
  const { mltRuntime } = await import('../../packages/renderer/media-encoding.cjs');
  try { mltRuntime(); }
  catch (error) {
    if (process.env.LIKEAI_REQUIRE_MEDIA_TESTS === '1') throw error;
    return context.skip('需要本机 MLT');
  }
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'timeline-export-'));
  const saved = ['LIKEAI_FFMPEG', 'LIKEAI_FFPROBE', 'LIKEAI_MEDIA_CACHE_DIR'].map(key => [key, process.env[key]]);
  process.env.LIKEAI_MEDIA_CACHE_DIR = join(root, 'cache');
  context.after(() => {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    rmSync(root, { recursive: true, force: true });
  });
  const bin = name => {
    const file = fileURLToPath(new URL('../../client/build/resources/bin/' + name + (process.platform === 'win32' ? '.exe' : ''), import.meta.url));
    return existsSync(file) ? file : name;
  };
  const ffmpeg = process.env.LIKEAI_FFMPEG ||= bin('ffmpeg');
  process.env.LIKEAI_FFPROBE ??= bin('ffprobe');
  const path = join(root, 'source.mp4');
  execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=320x180:r=30:d=6',
    '-f', 'lavfi', '-i', 'sine=frequency=440:sample_rate=48000:duration=6', '-c:v', 'libx264', '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709', '-ac', '2', '-c:a', 'aac', path]);
  const task = {
    timeline: { ...timeline, width: 320, height: 180 }, assets: { main: { kind: 'video', path } },
    editing: { captions: [{ start: 0, end: 2, text: '测试' }] }, verifyMovie: true
  };
  const render = async (name, overrides = {}, cancelAt) => {
    const output = { path: join(root, name + '.mp4') };
    const controller = new AbortController();
    const events = [];
    const pending = runTimeline({ ...task, output, ...overrides }, {
      workDir: root, preview: false, signal: controller.signal, cacheBase: !['trial', 'original-mix'].includes(name),
      emit: (type, value) => {
        events.push({ type, ...value });
        if (cancelAt && value.stage === cancelAt && value.percent > 0) controller.abort();
      }
    });
    if (cancelAt) {
      await assert.rejects(pending, error => error.name === 'AbortError' || error.code === 'MEDIA_ABORTED');
      assert.equal(controller.signal.aborted, true);
      assert.ok(events.some(item => item.stage === cancelAt && item.percent > 0));
      assert.ok(!events.some(item => item.type === 'result'));
      assert.ok(!existsSync(output.path));
      return;
    }
    await pending;
    const result = events.at(-1);
    assert.equal(result.verifiedFrames, 120);
    assert.ok(Math.abs(result.audioSamples - 192000) <= 1920);
    assert.ok(existsSync(output.path));
    const stages = [...new Set(events.map(event => event.stage).filter(Boolean))];
    if (!['trial', 'original-mix'].includes(name)) assert.deepEqual(stages.slice(-4), ['verify-probe', 'verify-decode', 'verify-hash', 'publishing']);
    for (const stage of ['verify-decode', 'verify-hash']) assert.ok(events.some(item => item.stage === stage && item.percent > 0));
    return { stages, xml: readFileSync(join(root, 'timeline.mlt'), 'utf8'), file: output.path };
  };
  const unverified = join(root, 'unverified.mp4');
  const stages = [];
  await runTimeline({ ...task, verifyMovie: false, output: { path: unverified } }, {
    workDir: root, preview: false, signal: new AbortController().signal,
    emit: (type, event) => stages.push(event.stage)
  });
  assert.ok(stages.includes('mlt-encode') && !stages.includes('sequence-encode'));
  await render('cancel-encoding', {}, 'sequence-encode');
  const first = await render('first');
  assert.ok(first.stages.includes('sequence-encode'));
  assert.doesNotMatch(first.xml, /tractor/);
  const trial = await render('trial');
  assert.match(trial.xml, /tractor/);
  const pcm = file => execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-map', '0:a', '-f', 's16le', 'pipe:1']);
  assert.ok(pcm(first.file).equals(pcm(trial.file)));
  const second = await render('second', { subtitles: true });
  assert.ok(second.stages.includes('cache-hit'));
  assert.ok(second.stages.includes('caption-encode'));
  assert.ok(!second.stages.includes('sequence-encode'));
  const complex = await render('complex', { timeline: { ...task.timeline, clips: [{ ...timeline.clips[0], fade_in: 12 }, timeline.clips[1]] } });
  assert.ok(complex.stages.includes('mlt-encode'));
  assert.match(complex.xml, /affine/);
  // 用源帧号、闪光和同步短音检查非零入点、同一素材二次使用和混合帧率。
  const marked = {};
  for (const rate of [24, 25, 30]) {
    const file = join(root, 'marked-' + rate + '.mp4');
    const bits = Array.from({ length: 8 }, (_, bit) => 'drawbox=x=' + bit * 40 + ':y=0:w=40:h=64:color=white:t=fill:enable=bitand(n\\,' + (1 << bit) + ')');
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=black:s=320x180:r=' + rate + ':d=5',
      '-f', 'lavfi', '-i', 'aevalsrc=0.6*sin(2*PI*' + rate * 25 + '*t)*lt(mod(t\\,1)\\,0.06):s=48000:d=5',
      '-vf', [...bits, 'drawbox=x=0:y=80:w=320:h=90:color=white:t=fill:enable=eq(mod(n\\,' + rate + ')\\,0)'].join(','),
      '-c:v', 'libx264', '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709', '-ac', '2', '-c:a', 'aac', file]);
    marked['video' + rate] = { kind: 'video', path: file };
  }
  const rates = [24, 25, 30, 24];
  const mixed = {
    assets: marked, timeline: {
      ...task.timeline, clips: rates.map((rate, index) => ({
        ...clip, id: 'marker' + index, asset: 'video' + rate, start: index * 30, duration: 30, in: (index + 1) * 30
      }))
    }
  };
  const sequence = await render('marked', mixed);
  const reference = await render('original-mix', mixed);
  assert.ok(sequence.stages.includes('sequence-encode'));
  assert.match(reference.xml, /tractor/);
  const markerAudio = pcm(sequence.file);
  assert.ok(markerAudio.equals(pcm(reference.file)));
  const markers = file => execFileSync(ffmpeg, ['-v', 'error', '-i', file, '-vf', 'scale=8:2:flags=neighbor',
    '-fps_mode', 'passthrough', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1']).map(value => Number(value > 128));
  const pixels = markers(sequence.file);
  assert.equal(pixels.length, 120 * 16);
  assert.ok(pixels.equals(markers(reference.file)));
  for (let frame = 0; frame < 120; frame++) {
    const section = Math.floor(frame / 30);
    const source = (section + 1 + frame % 30 / 30) * rates[section];
    const number = pixels.subarray(frame * 16, frame * 16 + 8).reduce((sum, value, bit) => sum + (value << bit), 0);
    assert.ok(Math.abs(number - source) < 1.001, '输出帧 ' + frame + ' 对应源帧 ' + number + '，期望 ' + source);
    if (frame % 30 === 0) {
      assert.equal(number, source);
      assert.equal(pixels[frame * 16 + 8], 1);
    }
  }
  const beeps = [];
  let last = -48000;
  for (let sample = 0; sample < markerAudio.length / 4; sample++) {
    if (Math.abs(markerAudio.readInt16LE(sample * 4)) <= 3000) continue;
    if (sample - last > 5000) beeps.push(sample);
    last = sample;
  }
  assert.equal(beeps.length, rates.length);
  for (const [index, sample] of beeps.entries()) assert.ok(Math.abs(sample - index * 48000) < 480, '同步标记偏差超过 10 毫秒');
  // 源画幅比略窄或略矮时，原合成会在两侧各留一像素。必须检查实际像素，帧数相同仍可能偏移。
  for (const [width, height, sourceWidth, sourceHeight] of [[1080, 1920, 480, 854], [1920, 1080, 854, 480]]) {
    const white = join(root, 'white-' + width + '.mp4');
    execFileSync(ffmpeg, ['-v', 'error', '-f', 'lavfi', '-i', 'color=white:s=' + sourceWidth + 'x' + sourceHeight + ':r=24:d=1',
      '-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo:d=1', '-c:v', 'libx264', '-x264-params', 'colorprim=bt709:transfer=bt709:colormatrix=bt709', '-c:a', 'aac', white]);
    const output = { path: join(root, 'center-' + width + '.mp4') };
    const stages = [];
    await runTimeline({
      timeline: { ...timeline, width, height, clips: [{ ...clip, id: 'white', start: 0, duration: 15 }] },
      assets: { main: { kind: 'video', path: white } }, verifyMovie: true, output
    }, {
      preview: false, signal: new AbortController().signal, workDir: root, emit: (type, event) => stages.push(event.stage)
    });
    assert.ok(stages.includes('sequence-encode'));
    const frame = execFileSync(ffmpeg, ['-v', 'error', '-i', output.path, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'], { maxBuffer: width * height * 2 });
    const step = width < height ? 1 : width;
    const start = width < height ? height / 2 * width : width / 2;
    const end = start + (Math.min(width, height) - 1) * step;
    assert.ok(frame[start] < 32 && frame[start + step] > 210 && frame[end - step] > 210 && frame[end] < 32, '缩放后居中对称');
  }
  await render('cancel-decode', {}, 'verify-decode');
  await render('cancel-hash', {}, 'verify-hash');
  await assert.rejects(render('first'), /新的 MP4/);
});
