// 验证自由输入只识别明确的上轨要求，候选复用当前素材且整批生效。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test, { after } from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return {
      shortCircuit: true,
      url: new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href,
    };
  },
});
after(() => hooks.deregister());

const { emptyTimeline } = await import('@/domain/timeline');
const { normalizeEditing } = await import('../../packages/renderer/runtime/editing.js');
const { appendImportedMedia } = await import('@/lib/editorMedia');

test('自由输入支持不同语序，不接管否定、咨询、指定素材、改排序或组合操作', async () => {
  const { isOrderedAppend } = await import('@/pages/smartEdit/lib/orderedAppend');
  for (const text of [
    '把我导入的素材都加入到轨道，按顺序',
    '请帮我把全部素材按导入顺序放到时间线上',
    '按顺序把导入的素材都添加到轨道',
    '素材库里的素材依次上轨',
    '把还没上轨的素材顺序追加到时间轴末尾。',
    '所有素材按顺序上轨，先给我预览',
    '将工程素材依次加入轨道',
    '请将已经导入的素材按顺序加入时间线',
    '把导入的素材按顺序加入轨道，预览确认后再应用。',
    '帮我把刚导入的所有素材按照导入的先后顺序排到时间轴上',
    '把素材库的素材一个接一个放上轨道',
    '把我导入的素材全部按顺序放到轨道里，先预览',
  ])
    assert.equal(isOrderedAppend(text), true, text);
  for (const text of [
    '不要把素材加入轨道',
    '怎么把素材按顺序加入轨道？',
    '帮我按顺序把第二个素材加入轨道',
    '把所有素材按文件名倒序加入轨道',
    '把素材放在第二条轨道',
    '把所有素材加入轨道再剪掉开头',
    '给原片加空镜',
    '把导入的素材都加入轨道吗',
    '删掉所有素材',
    '把素材按顺序上轨并导出',
    '按顺序排列时间线上的素材',
    '把音频素材按顺序上轨',
    '素材已上轨',
    '我已经把素材加入轨道',
    '不要上轨，只想看看素材',
  ])
    assert.equal(isOrderedAppend(text), false, text);
});

function project() {
  const files = [
    { kind: 'video', path: 'Z.mp4', name: 'Z.mp4', duration: 2 },
    { kind: 'video', path: 'A.mp4', name: 'A.mp4', duration: 1.5 },
    { kind: 'audio', path: 'B.wav', name: 'B.wav', duration: 6 },
    { kind: 'image', path: 'C.png', name: 'C.png' },
  ];
  const { timeline, assets } = appendImportedMedia(emptyTimeline(), {}, files, false);
  return { timeline, assets, editing: normalizeEditing(), subtitles: true };
}

test('只追加未使用的素材，按各轨末尾排布，保留原声、字幕和所有旧片段', async () => {
  const { planOrderedAppend } = await import('@/pages/smartEdit/lib/orderedAppend');
  const app = project();
  Object.assign(app, appendImportedMedia(app.timeline, app.assets, [app.assets.lib_1]));
  app.timeline.clips[0].start = 10;
  app.timeline.clips[0].volume_db = -5;
  app.assets.asset_alias = { ...app.assets.lib_2 };
  const before = structuredClone(app);
  const { plan, skipped } = planOrderedAppend(app);
  assert.deepEqual(app, before);
  assert.equal(skipped, 1);
  assert.deepEqual(plan.timeline.clips[0], before.timeline.clips[0]);
  assert.deepEqual(
    plan.timeline.clips.slice(1).map(({ asset, track, start, duration }) => [asset, track, start, duration]),
    [
      ['lib_2', 'v1', 70, 45],
      ['lib_3', 'a1', 0, 180],
      ['lib_4', 'v1', 115, 150],
    ]
  );
  assert.equal(plan.sourceDuration, 265 / 30);
  assert.equal(plan.editing, app.editing);
  assert.equal(plan.subtitles, true);
  assert.throws(() => planOrderedAppend({ ...app, timeline: plan.timeline }), /已全部上轨/);
});

test('空库、素材缺失、不可用轨道或超限都不生成半份方案', async () => {
  const { planOrderedAppend } = await import('@/pages/smartEdit/lib/orderedAppend');
  for (const [change, reason] of [
    [
      (app) => {
        app.assets = {};
      },
      /导入/,
    ],
    [
      (app) => {
        app.assets.lib_3.missing = true;
      },
      /缺失/,
    ],
    [
      (app) => {
        app.timeline.tracks[0].muted = true;
      },
      /音频轨道/,
    ],
    [
      (app) => {
        app.assets.lib_2.duration = 3600;
      },
      /60 分钟/,
    ],
    [
      (app) => {
        app.assets.lib_2.duration = 0;
      },
      /时长/,
    ],
    [
      (app) => {
        app.timeline.clips = [{ asset: 'missing', track: 'v1', start: 0, duration: 12 }];
      },
      /缺失/,
    ],
  ]) {
    const app = project();
    change(app);
    const before = structuredClone(app);
    assert.throws(() => planOrderedAppend(app), reason);
    assert.deepEqual(app, before);
  }
});
