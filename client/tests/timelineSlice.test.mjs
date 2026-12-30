// 核对选区和分段渲染的半开帧区间、字幕显示和保守回退。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/packages/')) return next(name, context);
    return next(new URL('../../' + name.slice(2), import.meta.url).href, context);
  },
});
const { sliceTimeline } = await import('@/packages/renderer/timelineSlice.cjs');
const { normalizeEditing } = await import('@/packages/renderer/runtime/editing.js');
const { timelineProjection } = await import('@/packages/renderer/timeline.cjs');
const { captionASS } = await import('@/packages/renderer/caption-ass.cjs');
const { buildAudioGraph } = await import('@/packages/renderer/clipRender.cjs');
const { validateGraphics, graphicEnd } = await import('@/packages/renderer/runtime/graphics.js');
hooks.deregister();

const video = { codec_type: 'video', start_time: '0', avg_frame_rate: '30/1', r_frame_rate: '30/1' };
const audio = { codec_type: 'audio', start_time: '0', sample_rate: '48000' };
const probes = new Map([
  ['movie', [video, audio]],
  ['music', [audio]],
]);
const clip = {
  id: 'main',
  asset: 'movie',
  track: 'v',
  in: 7,
  start: 0,
  duration: 120,
  fade_in: 0,
  fade_out: 0,
  volume_db: -6,
};
function project(clips = [clip], editing = {}) {
  return {
    kind: 'timeline',
    subtitles: true,
    preferFfmpeg: true,
    delivery: { start: 30, end: 90 },
    output: { path: 'unused.mp4' },
    assets: {
      movie: { kind: 'video', path: 'movie.mp4', duration: 10, has_audio: true },
      music: { kind: 'audio', path: 'music.wav', duration: 10 },
      still: { kind: 'image', path: 'still.png' },
      unused: { kind: 'image', path: 'unused.png' },
    },
    timeline: {
      version: 1,
      fps: 30,
      width: 320,
      height: 180,
      tracks: [
        { id: 'v', kind: 'video' },
        { id: 'top', kind: 'video' },
        { id: 'a', kind: 'audio', gainDb: -3, pan: 10 },
      ],
      clips: structuredClone(clips),
    },
    editing: normalizeEditing(editing),
  };
}

test('按半开区间裁多轨，保留轨道顺序、音量和图片，原工程与结果互相独立', () => {
  const job = project([
    { ...clip, id: 'before', duration: 30, asset: 'unused', in: 0 },
    { ...clip, start: 30, duration: 60 },
    { ...clip, id: 'after', start: 90, duration: 30 },
    { ...clip, id: 'bed', track: 'a', asset: 'music', sourceDuration: 120, fade_in: 10, fade_out: 10 },
    {
      ...clip,
      id: 'logo',
      track: 'top',
      asset: 'still',
      in: 0,
      start: 15,
      duration: 45,
      effects: { opacity: 60, scale: 50 },
    },
  ]);
  job.timeline.markers = [29, 30, 89, 90].map((frame) => ({ frame, id: String(frame) }));
  job.timeline.inFrame = 30;
  job.timeline.outFrame = 90;
  const original = structuredClone(job);
  const part = sliceTimeline(job, 30, 90, probes);
  assert.equal(part.kind, 'timeline');
  assert.equal(part.preferFfmpeg, true);
  assert.equal(part.subtitles, true);
  assert.ok(!('delivery' in part) && !('output' in part));
  assert.deepEqual(Object.keys(part.assets).sort(), ['movie', 'music', 'still']);
  assert.deepEqual(part.timeline.tracks, job.timeline.tracks);
  assert.deepEqual(part.timeline.clips, [
    { ...clip, duration: 60 },
    { ...clip, id: 'bed', track: 'a', asset: 'music', in: 37, duration: 60, sourceDuration: 60 },
    {
      ...clip,
      id: 'logo',
      track: 'top',
      asset: 'still',
      in: 0,
      duration: 30,
      effects: { opacity: 60, scale: 50 },
    },
  ]);
  assert.deepEqual(
    part.timeline.markers.map((marker) => marker.frame),
    [0, 59]
  );
  assert.ok(!('inFrame' in part.timeline) && !('outFrame' in part.timeline));
  const { total, map } = timelineProjection(part.timeline, part.assets, part.editing);
  assert.equal(total, 60);
  const { graph } = buildAudioGraph(part, probes, map, total);
  assert.match(graph.join('\n'), /atrim=end_sample=96000/);
  assert.doesNotMatch(graph.join('\n'), /afade=/);
  part.timeline.clips[2].effects.scale = 90;
  part.timeline.tracks[2].pan = 80;
  part.assets.movie.duration = 1;
  part.editing.caption_style.x = 10;
  assert.deepEqual(job, original);
});

test('原片头尾保留淡变，切掉的淡变及独立音频淡变不会在新边界重放', () => {
  const job = project([
    { ...clip, fade_in: 8, fade_out: 10, effects: { audioIn: 12, audioOut: 15, audioCurve: 'smooth' } },
  ]);
  const first = sliceTimeline(job, 0, 105, probes).timeline.clips[0];
  assert.deepEqual(
    [first.in, first.fade_in, first.fade_out, first.effects.audioIn, first.effects.audioOut],
    [7, 8, 0, 12, 0]
  );
  const last = sliceTimeline(job, 12, 120, probes).timeline.clips[0];
  assert.deepEqual(
    [last.in, last.fade_in, last.fade_out, last.effects.audioIn, last.effects.audioOut],
    [19, 0, 10, 0, 15]
  );
  for (const [start, end] of [
    [5, 90],
    [10, 90],
    [0, 108],
    [0, 113],
    [109, 120],
    [0, 7],
  ])
    assert.equal(sliceTimeline(job, start, end, probes), null);
});

test('同轨叠化保留完整重叠及隐式声音淡出，边界不能切入或恰好只剩叠化', () => {
  const job = project([
    { ...clip, duration: 60 },
    { ...clip, id: 'next', start: 50, duration: 60, fade_in: 10 },
  ]);
  const part = sliceTimeline(job, 40, 70, probes);
  const { map, total } = timelineProjection(part.timeline, part.assets, part.editing);
  assert.equal(total, 30);
  assert.match(buildAudioGraph(part, probes, map, total).graph.join('\n'), /afade=t=out:ss=16000:ns=16000/);
  for (const [start, end] of [
    [50, 90],
    [55, 90],
    [30, 55],
    [30, 60],
  ])
    assert.equal(sliceTimeline(job, start, end, probes), null);
  assert.equal(sliceTimeline(job, 60, 80, probes).timeline.clips[0].fade_in, 0);
});

test('完整片段的局部变速和关键帧照搬，静态调色层与区间取交集', () => {
  const effect = {
    ...clip,
    id: 'fx',
    start: 40,
    duration: 30,
    sourceDuration: 45,
    effects: { motion: 'in', scale: 125, keyframes: { x: [{ frame: 0, value: 10 }] } },
  };
  const job = project([
    { ...clip, track: 'top', sourceDuration: 120, effects: { fit: 'cover', look: 'warm', opacity: 85 } },
    effect,
  ]);
  job.timeline.adjustments = [
    { start: 0, duration: 45, effects: { exposure: 1 } },
    { start: 90, duration: 10, effects: { grain: 50 } },
  ];
  const part = sliceTimeline(job, 30, 90, probes);
  assert.deepEqual(part.timeline.clips[1], { ...effect, start: 10 });
  assert.deepEqual(part.timeline.adjustments, [{ start: 0, duration: 15, effects: { exposure: 1 } }]);
  assert.equal(part.timeline.clips[0].in, 37);
  assert.equal(part.timeline.clips[0].sourceDuration, 60);
  assert.equal(sliceTimeline(job, 41, 90, probes), null);
});

test('逐词字幕平移句、词和样式，保留整句排版，不能丢词或重播入场', () => {
  const words = [
    { start: 1.25, end: 1.75, text: '甲', level: 'token' },
    { start: 2, end: 2.75, text: '乙', level: 'token' },
  ];
  for (const mode of ['highlight', 'reveal']) {
    const job = project([clip], {
      caption_style: { word_mode: mode, highlight_color: '#AA7700', background: true },
      captions: [
        { id: 'first', start: 0, end: 1, text: '前' },
        { id: 'line', start: 1, end: 3, text: '甲乙', word_timing: { start: 1, end: 3, words } },
        { id: 'last', start: 3, end: 4, text: '后' },
      ],
    });
    const part = sliceTimeline(job, 30, 90, probes);
    assert.deepEqual(part.editing.caption_style, job.editing.caption_style);
    assert.deepEqual(part.editing.captions, [
      {
        id: 'line',
        text: '甲乙',
        start: 0,
        end: 2,
        word_timing: {
          start: 0,
          end: 2,
          words: [
            { ...words[0], start: 0.25, end: 0.75 },
            { ...words[1], start: 1, end: 1.75 },
          ],
        },
      },
    ]);
    const ass = captionASS(part.editing, 2, 320, 180);
    assert.match(ass, mode === 'highlight' ? /\\1c&H0077AA&/ : /\\1a&HFF&/);
    assert.equal(sliceTimeline(job, 60, 90, probes), null);
    assert.equal(sliceTimeline(job, 30, 59, probes), null);
  }
});

test('普通字幕跨界截短，后一条已经压掉的字幕不会重新显示', () => {
  const job = project([clip], {
    captions: [
      { id: 'old', text: '旧', start: 0, end: 4 },
      { id: 'short', text: '短', start: 0.5, end: 1 },
      { id: 'tail', text: '尾', start: 1.5, end: 4 },
    ],
  });
  assert.deepEqual(sliceTimeline(job, 30, 90, probes).editing.captions, [
    { id: 'tail', text: '尾', start: 0.5, end: 2 },
  ]);
  assert.deepEqual(sliceTimeline(job, 60, 90, probes).editing.captions, [
    { id: 'tail', text: '尾', start: 0, end: 1 },
  ]);
});

test('拒绝重启跨界的时变效果、混音状态、全局时间或音量曲线', () => {
  for (const effects of [
    { reverse: true },
    { freeze: 0 },
    { ramp: 'slowMiddle' },
    { motion: 'pulse', scale: 150 },
    { keyframes: { opacity: [{ frame: 0, value: 35 }] } },
    { grain: 5 },
    { voice: true },
    { duck: 5 },
  ]) {
    assert.equal(
      sliceTimeline(project([{ ...clip, effects }]), 30, 90, probes),
      null,
      JSON.stringify(effects)
    );
  }
  for (const point of [
    { speed: 2, gain: 1 },
    { speed: 1, gain: 0.8 },
  ]) {
    const job = project([clip], { automation: { version: 1, points: [{ at: 0, ...point }] } });
    assert.equal(sliceTimeline(job, 10, 50, probes), null);
  }
  const job = project();
  job.timeline.tracks[0].reverb = 10;
  assert.equal(sliceTimeline(job, 30, 90, probes), null);
  job.timeline.tracks[0].bypass = true;
  assert.ok(sliceTimeline(job, 30, 90, probes));
  job.timeline.master = { compressor: { thresholdDb: -20, ratio: 3 } };
  assert.equal(sliceTimeline(job, 30, 90, probes), null);
});

test('跨界视频入点必须能对齐源帧，相邻音轨和静帧不要求视频探测信息', () => {
  const slower = new Map([['movie', [{ ...video, avg_frame_rate: '25/1', r_frame_rate: '25/1' }]]]);
  assert.equal(sliceTimeline(project(), 1, 60, slower), null);
  assert.ok(sliceTimeline(project(), 30, 90, slower));
  // 原片段末尾本就不是整数源帧，左侧整秒平移仍能保持原采样相位。
  assert.ok(sliceTimeline(project([{ ...clip, duration: 119 }]), 30, 119, slower));
  assert.equal(sliceTimeline(project(), 30, 119, slower), null);
  assert.equal(sliceTimeline(project(), 30, 90, new Map()), null);
  assert.equal(
    sliceTimeline(project(), 30, 90, new Map([['movie', [{ ...video, avg_frame_rate: '29/1' }]]])),
    null
  );
  assert.ok(sliceTimeline(project([{ ...clip, asset: 'still', in: 0 }]), 1, 2, new Map()));
  assert.ok(sliceTimeline(project([{ ...clip, asset: 'music', track: 'a' }]), 1, 2, probes));
});

test('无法识别的标记或调整图层时间不会让提前裁切抛错或改变无效参数', () => {
  const job = project();
  job.timeline.markers = {};
  assert.equal(sliceTimeline(job, 10, 60, probes), null);
  job.timeline.markers = [null];
  assert.equal(sliceTimeline(job, 10, 60, probes), null);
  delete job.timeline.markers;
  for (const fps of [24, 25, 30, 50, 60]) {
    job.timeline.fps = fps;
    const layer = { start: fps, duration: 7200 * fps - fps, effects: { contrast: 10 } };
    job.timeline.adjustments = [layer];
    const part = sliceTimeline(job, fps, 2 * fps, probes);
    assert.deepEqual(part?.timeline.adjustments, [{ start: 0, duration: fps, effects: { contrast: 10 } }]);
    layer.duration++;
    assert.equal(sliceTimeline(job, fps, 2 * fps, probes), null);
  }
});

test('保留开头空隙和一帧选区，拒绝非法范围、全空及不能表示准确末帧的区间', () => {
  const job = project([
    { ...clip, duration: 20 },
    { ...clip, id: 'later', start: 60, duration: 60 },
  ]);
  for (const [start, end] of [
    [-1, 3],
    [0.5, 2],
    [1, 1],
    [90, 89],
    [0, 121],
    [20, 60],
    [5, 40],
  ])
    assert.equal(sliceTimeline(job, start, end, probes), null);
  const part = sliceTimeline(job, 35, 61, probes);
  assert.equal(part.timeline.clips[0].start, 25);
  assert.equal(timelineProjection(part.timeline, part.assets, part.editing).total, 26);
  assert.equal(sliceTimeline(job, 119, 120, probes).timeline.clips[0].duration, 1);
});

test('关闭字幕的分段不受半句逐字显示限制，保留字幕样式与开关', () => {
  const words = [
    { start: 0, end: 1, text: '起', level: 'token' },
    { start: 1, end: 2, text: '止', level: 'token' },
  ];
  const job = project([clip], {
    caption_style: { word_mode: 'reveal', x: 40 },
    captions: [{ start: 0, end: 2, text: '起止', word_timing: { start: 0, end: 2, words } }],
  });
  job.subtitles = false;
  const part = sliceTimeline(job, 30, 60, probes);
  assert.ok(part);
  assert.equal(part.subtitles, false);
  assert.deepEqual(part.editing.caption_style, job.editing.caption_style);
  assert.deepEqual(part.editing.captions, []);
  assert.equal(job.editing.captions.length, 1);
});

test('等速等增益的多余控制点按选区重定位，分离原声可独立跨越画面边界', () => {
  const points = [0, 1.5, 2, 3].map((at) => ({ at, speed: 1, gain: 1 }));
  const job = project(
    [
      { ...clip, audioDetached: true, duration: 30 },
      { ...clip, id: 'sound', track: 'a', detachedFrom: 'main', start: 15, duration: 90 },
    ],
    { automation: { version: 1, points } }
  );
  const part = sliceTimeline(job, 30, 60, probes);
  assert.deepEqual(part.editing.automation.points, [
    { at: 0, speed: 1, gain: 1 },
    { at: 0.5, speed: 1, gain: 1 },
  ]);
  assert.deepEqual(part.timeline.clips, [
    { ...clip, id: 'sound', track: 'a', detachedFrom: 'main', in: 22, duration: 30 },
  ]);
  assert.equal(timelineProjection(part.timeline, part.assets, part.editing).total, 30);
});

test('只裁到词内部时高亮时间仍有效，整句时码与词表边界一致', () => {
  const words = [
    { start: 0, end: 1, text: '起', level: 'token' },
    { start: 1, end: 2, text: '止', level: 'token' },
  ];
  const job = project([clip], {
    caption_style: { word_mode: 'highlight' },
    captions: [{ start: 0, end: 2, text: '起止', word_timing: { start: 0, end: 2, words } }],
  });
  const part = sliceTimeline(job, 15, 45, probes);
  const [caption] = normalizeEditing(part.editing).captions;
  assert.deepEqual(caption.word_timing, {
    start: 0,
    end: 1,
    words: [
      { ...words[0], start: 0, end: 0.5 },
      { ...words[1], start: 0.5, end: 1 },
    ],
  });
});

const graphic = {
  id: 'graphic',
  kind: 'shape',
  shape: 'rectangle',
  color: '#00FF00',
  start: 100,
  duration: 50,
  x: 50,
  y: 50,
  width: 40,
  height: 20,
  opacity: 80.5,
};
const graphicImage = {
  id: 'logo',
  kind: 'image',
  asset: 'still',
  start: 100,
  duration: 50,
  x: 50,
  y: 50,
  width: 40,
  height: 20,
  opacity: 100,
};

test('共享图文校验保留顺序和小数，拒绝非法输入并以工程帧计时', () => {
  const text = {
    id: 'text_2',
    kind: 'text',
    start: 0,
    duration: 2,
    x: 0,
    y: 100,
    width: 100,
    height: 1,
    opacity: 0,
    text: '片'.repeat(199) + '𠮷',
    color: '#a1b2c3',
    fontSize: 3.5,
    align: 'center',
    background: '#000000',
    entrance: 'fade',
    exit: 'rise',
    motionFrames: 1,
  };
  assert.deepEqual(validateGraphics(undefined, 24), []);
  assert.equal(graphicEnd(), 0);
  assert.deepEqual(validateGraphics([graphic, text, graphicImage], 24), [graphic, text, graphicImage]);
  assert.equal(graphicEnd([{ ...graphic, disabled: true }, text]), 150);
  const limit = 7200 * 24;
  assert.equal(graphicEnd(validateGraphics([{ ...graphic, start: limit - 1, duration: 1 }], 24)), limit);
  for (const invalid of [
    null,
    {},
    Array(1),
    Array.from({ length: 65 }, (_, index) => ({ ...graphic, id: 'layer_' + index })),
    [graphic, { ...graphic }],
    [{ ...graphic, id: '../graphic' }],
    [{ ...graphic, duration: 0 }],
    [{ ...graphic, start: 1.5 }],
    [{ ...graphic, start: limit - 1 }],
    [{ ...graphic, x: NaN }],
    [{ ...graphic, width: 0 }],
    [{ ...graphic, opacity: -1 }],
    [{ ...graphic, disabled: 0 }],
    [{ ...graphic, shape: 'line' }],
    [{ ...graphic, color: '#000000ff' }],
    [{ ...graphic, entrance: 'spin' }],
    [{ ...graphic, entrance: 'fade', motionFrames: 1.5 }],
    [{ ...graphic, duration: 250, entrance: 'fade', motionFrames: 121 }],
    [{ ...text, motionFrames: 2 }],
    [{ ...text, text: text.text + '字' }],
    [{ ...text, text: '1\n2\n3\n4\n5' }],
    [{ ...text, text: '文字\u0000' }],
    [{ ...text, align: 'justify' }],
    [{ ...graphicImage, asset: 'file:../local.png' }],
    [{ ...graphicImage, path: '/local.png' }],
  ]) {
    assert.throws(() => validateGraphics(invalid, 24), /图文/);
  }
});

test('图文父级不能挂在普通轨、片段或调整层，错误视觉属性不得进入存档', async () => {
  const { readTimeline } = await import('../src/domain/timelineBook/index.ts');
  const data = project();
  const timeline = {
    ...data.timeline,
    tracks: data.timeline.tracks.map((item) => ({ ...item, hidden: false, muted: false, name: item.id })),
    adjustments: [{ id: 'adj', name: '统一调色', start: 0, duration: 30, effects: { exposure: 0 } }],
  };
  assert.doesNotThrow(() => readTimeline(timeline));
  for (const group of ['clips', 'tracks', 'adjustments']) {
    for (const patch of [{ parentId: 'layer' }, { parentAnchor: { x: 0, y: 1 } }]) {
      const broken = structuredClone(timeline);
      Object.assign(broken[group][0], patch);
      assert.throws(() => readTimeline(broken));
      assert.throws(() => timelineProjection(broken, data.assets, data.editing));
    }
  }
  timeline.adjustments[0].effects.blend = 'unknown';
  assert.throws(() => readTimeline(timeline));
  assert.throws(() => timelineProjection(timeline, data.assets, data.editing));
});

test('合成参数与工程快照共用约束，老色键和混合仍可用', async () => {
  const { readTimeline } = await import('../src/domain/timelineBook/index.ts');
  const data = project();
  const source = {
    ...data.timeline,
    tracks: data.timeline.tracks.map((item) => ({ ...item, hidden: false, muted: false, name: item.id })),
  };
  const check = (effects) => {
    const timeline = { ...source, clips: [{ ...clip, effects }] };
    return [() => readTimeline(timeline), () => timelineProjection(timeline, data.assets, data.editing)];
  };
  for (const effects of [
    { similarity: 25 },
    { chroma: '#00ff00', similarity: 1, blend: 'screen' },
    {
      chroma: '#1359BC',
      chromaSoftness: 32,
      spillSuppression: 46,
      alphaMode: 'straight',
      invertKey: true,
      blend: 'hardlight',
    },
  ]) {
    for (const accept of check(effects)) assert.doesNotThrow(accept);
  }
  for (const effects of [
    { chroma: 'green' },
    { alphaMode: 'rgba' },
    { chromaSoftness: -1 },
    { invertKey: 'false' },
    { spillSuppression: Infinity },
    { similarity: 0 },
    { blend: 'normal:bad' },
    { chromaSoftness: 101 },
  ]) {
    for (const reject of check(effects)) assert.throws(reject);
  }
});
test('图文父层跨起点采样，保留子路径和层叠顺序，拒绝循环、孤儿与过深层级', async () => {
  const { graphicPose, bindGraphic } = await import('../../packages/renderer/runtime/graphics.js');
  const parent = {
    ...graphic,
    id: 'base',
    start: 10,
    duration: 60,
    x: 20,
    y: 30,
    opacity: 50,
    motionPath: [
      { frame: 0, x: 0, y: 0 },
      { frame: 40, x: 20, y: 10 },
    ],
  };
  const top = {
    ...graphic,
    id: 'child',
    x: 50,
    y: 60,
    opacity: 80,
    start: 20,
    duration: 60,
    motionPath: [
      { frame: 0, x: 0, y: 0 },
      { frame: 10, x: 5, y: -2 },
    ],
  };
  const child = bindGraphic([top, parent], top, 'base', 20);
  const layers = validateGraphics([child, parent], 30);
  assert.deepEqual(graphicPose(layers, child, 20), { x: 50, y: 60, opacity: 40, disabled: false });
  assert.deepEqual(graphicPose(layers, child, 30), { x: 60, y: 60.5, opacity: 40, disabled: false });
  assert.equal(graphicPose([{ ...parent, x: 45 }, child], child, 30).x, 85);
  assert.equal(graphicPose([{ ...parent, disabled: true }, child], child, 30).disabled, true);
  assert.throws(() => validateGraphics([child], 30), /父级/);
  assert.throws(() => validateGraphics([{ ...child, parentId: top.id }, parent], 30), /循环/);
  assert.throws(
    () => validateGraphics([child, { ...parent, parentId: child.id, parentAnchor: { x: 0, y: 0 } }], 30),
    /循环/
  );
  assert.throws(() => validateGraphics([{ ...child, parentAnchor: { x: 0, y: NaN } }, parent], 30), /参照/);
  const tree = Array.from({ length: 10 }, (_, index) => ({
    ...graphic,
    id: 'g' + index,
    ...(index && { parentId: 'g' + (index - 1), parentAnchor: { x: 50, y: 50 } }),
  }));
  assert.doesNotThrow(() => validateGraphics(tree.slice(0, 9), 30));
  assert.throws(() => validateGraphics(tree, 30), /8/);
});

test('删除或剪掉父级后保留子层的独立位移和透明度，裁切不留下无效引用', async () => {
  const { cutGraphics } = await import('../../packages/renderer/runtime/overlayTiming.js');
  const { bindGraphic, graphicPose } = await import('../../packages/renderer/runtime/graphics.js');
  const base = {
    ...graphic,
    id: 'base',
    start: 20,
    duration: 12,
    x: 50,
    y: 50,
    opacity: 60,
    motionPath: [
      { frame: 0, x: 0, y: 0 },
      { frame: 11, x: 22, y: -4 },
    ],
  };
  const layer = { ...graphic, id: 'note', start: 0, duration: 90, x: 85, y: 40, opacity: 50 };
  const child = bindGraphic([base, layer], layer, 'base', 0);
  const detached = bindGraphic([base, child], child, undefined, 12);
  assert.equal(detached.parentId, undefined);
  for (let i = 0; i < 90; i++) {
    const before = graphicPose([base, child], child, i),
      after = graphicPose([detached], detached, i);
    assert.ok(Math.abs(before.x - after.x) < 0.00001 && Math.abs(before.y - after.y) < 0.00001);
    assert.equal(after.opacity, 30);
  }
  const cut = cutGraphics([base, child], [{ start: 20, end: 32 }]);
  validateGraphics(cut, 30);
  assert.equal(cut.length, 1);
  assert.equal(cut[0].parentId, undefined);
  assert.equal(graphicPose(cut, cut[0], 19).x, 85);
  assert.equal(graphicPose(cut, cut[0], 20).x, 107);
});

test('工程投影延长到图文末帧，图片须绑定已有图片素材', () => {
  const job = project();
  job.timeline.graphics = [{ ...graphicImage }];
  const projected = () => timelineProjection(job.timeline, job.assets, job.editing);
  assert.equal(projected().sourceTotal, 150);
  assert.equal(projected().total, 150);
  job.timeline.graphics[0].asset = 'movie';
  assert.throws(projected, /图文.*图片素材/);
  job.timeline.graphics[0].asset = 'missing';
  assert.throws(projected, /图文.*图片素材/);
});

test('选区只带入参与合成的图文和图片资产，并保留超出媒体的片尾', () => {
  const job = project();
  job.timeline.graphics = [
    { ...graphic, id: 'earlier', start: 20, duration: 10 },
    graphicImage,
    { ...graphic, id: 'overlay', start: 112, duration: 20 },
    { ...graphicImage, id: 'later', asset: 'unused', start: 145 },
  ];
  const part = sliceTimeline(job, 110, 140, probes);
  assert.deepEqual(Object.keys(part.assets).sort(), ['movie', 'still']);
  assert.deepEqual(
    part.timeline.graphics.map(({ id, start, duration }) => [id, start, duration]),
    [
      ['logo', 0, 30],
      ['overlay', 2, 20],
    ]
  );
  assert.equal(timelineProjection(part.timeline, part.assets, part.editing).total, 30);
  assert.deepEqual(
    job.timeline.graphics.map(({ start }) => start),
    [20, 100, 112, 145]
  );
});

test('图文选区完整保留动画或移除切掉的动画，遇到部分斜坡回退', () => {
  const job = project();
  job.timeline.graphics = [{ ...graphic, start: 20, duration: 40, entrance: 'fade', exit: 'rise' }];
  assert.equal(sliceTimeline(job, 21, 70, probes), null);
  assert.equal(sliceTimeline(job, 0, 59, probes), null);
  assert.equal(sliceTimeline(job, 0, 30, probes), null);
  assert.equal(sliceTimeline(job, 50, 70, probes), null);
  const tail = sliceTimeline(job, 32, 70, probes).timeline.graphics[0];
  assert.deepEqual(
    [tail.start, tail.duration, tail.entrance, tail.exit, tail.motionFrames],
    [0, 28, undefined, 'rise', 12]
  );
  const middle = sliceTimeline(job, 32, 48, probes).timeline.graphics[0];
  assert.deepEqual(
    [middle.start, middle.duration, middle.entrance, middle.exit],
    [0, 16, undefined, undefined]
  );
});

test('纯图文窗口仍由图文定长，空工程保持拒绝', () => {
  const job = project([]);
  assert.throws(() => timelineProjection(job.timeline, {}, job.editing));
  job.timeline.graphics = [graphic];
  assert.equal(timelineProjection(job.timeline, {}, job.editing).sourceTotal, 150);
  const slice = sliceTimeline(job, 120, 146, probes);
  assert.deepEqual(slice.timeline.clips, []);
  assert.deepEqual(slice.assets, {});
  assert.equal(timelineProjection(slice.timeline, {}, slice.editing).total, 26);
});
