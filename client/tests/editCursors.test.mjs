// 光标只读取已提交的剪辑差异，不产生编辑命令或回执。
import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyTimeline } from '../../packages/editor-core/src/timeline.ts';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import {
  cursorSteps,
  cursorAgent,
  readCursorSettings,
  scheduleCursors,
  sampleCursor,
  exampleSteps,
} from '../src/pages/smartEdit/lib/editCursors/index.ts';
const clip = {
  id: 'original',
  track: 'v1',
  asset: 'v',
  start: 0,
  in: 0,
  duration: 300,
  volume_db: 0,
  fade_in: 0,
  fade_out: 0,
};
const captions = [
  { id: 'ab', start: 1, end: 3, text: '原句' },
  { id: 'cd', start: 4, end: 6, text: '原文' },
];
const before = {
  timeline: { ...emptyTimeline(), clips: [clip] },
  editing: normalizeEditing({ captions }),
  subtitles: true,
};
const copy = () => structuredClone(before);
test('只演示生效的变化，跳过无差异，标签不包含字幕原文、文件名和本地路径', () => {
  const original = copy();
  const after = copy();
  assert.deepEqual(cursorSteps(before, after), []);
  after.timeline.clips[0].volume_db = -5;
  after.editing.captions[1].text = '隐私台词';
  const steps = cursorSteps(before, after);
  assert.deepEqual(steps.map((s) => s.kind).sort(), ['caption', 'volume']);
  assert.equal(steps.find((s) => s.kind === 'caption').start, 120);
  assert.equal(steps.find((s) => s.kind === 'volume').clipId, 'original');
  assert.doesNotMatch(JSON.stringify(steps), /隐私|原文|原句/);
  assert.deepEqual(before, original);
});
test('删句及同步剪切只生成一次剪辑动作，变短后仍能定位', () => {
  const after = copy();
  after.editing.captions = [{ ...captions[1], start: 2, end: 4 }];
  after.timeline.clips = [
    { ...clip, duration: 30 },
    { ...clip, id: 'right', start: 30, in: 90, duration: 210 },
  ];
  const steps = cursorSteps(before, after);
  assert.deepEqual(
    steps.map((s) => s.kind),
    ['cut']
  );
  assert.equal(steps[0].start, 30);
  assert.equal(steps[0].span, 60);
  const pair = scheduleCursors(steps, false);
  assert.deepEqual(
    pair.slots.map((item) => item.edge),
    ['left', 'right']
  );
  assert.equal(scheduleCursors(steps, true).count, 1);
});
test('区分空镜、调色、分割、停顿、真实导入和字幕样式', () => {
  const after = copy();
  after.timeline.clips[0].effects = { exposure: 1 };
  after.timeline.clips.push({ ...clip, id: 'over', track: 'v2', asset: 'b', start: 120, duration: 30 });
  after.subtitles = false;
  assert.deepEqual(
    cursorSteps(before, after)
      .map((s) => s.kind)
      .sort(),
    ['effects', 'overlay', 'style']
  );
  const split = copy();
  split.timeline.clips = [
    { ...clip, duration: 90 },
    { ...clip, id: 'second', start: 90, duration: 210, in: 90 },
  ];
  assert.deepEqual(
    cursorSteps(before, split).map((s) => s.kind),
    ['split']
  );
  assert.deepEqual(
    cursorSteps(before, split, { cuts: [{ outputFrame: 90, start: 90, end: 108 }] }).map((s) => s.kind),
    ['cut']
  );
  assert.deepEqual(
    cursorSteps(before, split, { imported: true }).map((s) => s.kind),
    ['import']
  );
});
test('连接名与显示偏好只接受预定义值', () => {
  assert.equal(cursorAgent('Claude Desktop'), 'Claude');
  assert.equal(cursorAgent('/private/user.key'), 'MCP');
  assert.equal(cursorAgent('x <script>'), 'MCP');
  assert.deepEqual(readCursorSettings('{'), { enabled: true, speed: 1 });
  assert.deepEqual(readCursorSettings('{"enabled":false,"speed":2}'), { enabled: false, speed: 2 });
  assert.deepEqual(readCursorSettings('{"enabled":"0","speed":-3}'), { enabled: true, speed: 1 });
});
test('内置剪辑错峰并行，从同一入口出发，点击后回到入口', () => {
  const tasks = exampleSteps();
  const schedule = scheduleCursors(tasks, false);
  assert.ok(schedule.count >= 3);
  assert.ok(schedule.duration > 0 && schedule.duration <= 6200);
  assert.equal(new Set(schedule.slots.map((s) => s.begin)).size, tasks.length);
  const slot = schedule.slots[0];
  assert.equal(sampleCursor(slot, slot.begin - 1), undefined);
  assert.equal(sampleCursor(slot, slot.finish + 1), undefined);
  assert.equal(sampleCursor(slot, slot.grab + 1).stage, 'drag');
  assert.equal(sampleCursor(slot, slot.release + 1).stage, 'return');
});
test('大批量有界，MCP 串行使用同一光标，最后一项停在终点', () => {
  const actions = Array.from({ length: 300 }, (_, i) => exampleSteps()[i % 4]);
  const bulk = scheduleCursors(actions, false);
  assert.ok(bulk.count <= 64);
  assert.ok(bulk.duration <= 6200);
  assert.ok(bulk.slots.length <= actions.length);
  const mcp = scheduleCursors(exampleSteps(), true);
  assert.equal(mcp.count, 1);
  assert.equal(mcp.slots.length, 4);
  assert.ok(mcp.slots.every((s, i, all) => i === 0 || s.begin >= all[i - 1].finish));
  assert.equal(sampleCursor(mcp.slots.at(-1), mcp.duration).stage, 'park');
});

test('语义剪辑以核对后的输出帧落点为准，不重复动画联动删句', () => {
  const after = copy();
  after.editing.captions = [];
  const changes = cursorSteps(before, after, {
    cuts: [
      { start: 27, end: 40, outputFrame: 27 },
      { start: 75, end: 95, outputFrame: 62 },
    ],
  });
  assert.deepEqual(
    changes.map((step) => [step.kind, step.start, step.span]),
    [
      ['cut', 27, 13],
      ['cut', 62, 20],
    ]
  );
});
test('MCP 单次导入只标识本批新上轨片段，单轨空导入没有动画', () => {
  const after = copy();
  assert.deepEqual(cursorSteps(before, after, { imported: true }), []);
  after.timeline.clips.push({ ...clip, id: 'new', start: 300, asset: 'lib_2' });
  assert.deepEqual(cursorSteps(before, after, { imported: true }), [
    { kind: 'import', clipId: 'new', start: 300, span: 300 },
  ]);
});

test('右键识别局部字幕时，多光标只定位到选段内第一句，保留的字幕不计入动画', () => {
  const after = {
    ...before,
    editing: normalizeEditing({
      captions: [captions[0], { id: 'segment', start: 4.5, end: 6, text: '选段实录' }],
    }),
  };
  const steps = cursorSteps(before, after, { transcript: true, transcriptIds: ['segment'] });
  assert.deepEqual(steps, [{ kind: 'transcript', captionId: 'segment', start: 135, span: 45, count: 1 }]);
});
