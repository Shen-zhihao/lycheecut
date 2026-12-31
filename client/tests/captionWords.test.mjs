// 以真实的主轨投影、变速曲线和字幕渲染入口核对逐词字幕。
import assert from 'node:assert/strict';
import test from 'node:test';
import { withCaptionWords } from '../src/components/CaptionEditor/lib/captionWords/index.ts';
import { projectSpeech } from '../../packages/editor-core/src/timelineSpeech.ts';
import { cutSentences } from '../../packages/editor-core/src/multitrack.ts';
import { captionStyleChange } from '../../packages/editor-core/src/editCandidates.ts';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';
import {
  normalizeCaptions,
  normalizeEditing,
  remapCaptions,
} from '../../packages/renderer/runtime/editing.js';
import { paintCaption } from '../../packages/renderer/runtime/caption-layer.js';
import { captionASS } from '../../packages/renderer/caption-ass.cjs';

const line = { id: 'first', start: 0, end: 2, text: '你好， world!' };
const words = [
  { start: 0.1, end: 0.5, level: 'token', text: '你好，', asset: 'private' },
  { start: 0.8, end: 1.7, level: 'token', text: 'world!', asset: 'private' },
];
const speech = { words, unverified: [], captions: [line] };
const highlight = { word_mode: 'highlight', highlight_color: '#F0B010' };
function editing(style = highlight) {
  return withCaptionWords(normalizeEditing({ captions: [line], caption_style: style }), speech);
}
function layer() {
  return {
    style: {},
    ownerDocument: { createElement: () => ({ style: {} }) },
    replaceChildren(...children) {
      this.children = children;
    },
    set textContent(text) {
      this.children = [text];
    },
    get textContent() {
      return this.children.map((child) => child.textContent ?? child).join('');
    },
  };
}
const events = (input, duration = 2, width = 1080, height = 1920) =>
  captionASS(input, duration, width, height)
    .split('\n')
    .filter((row) => row.startsWith('Dialogue:'));

test('旧工程保持整句和原字段，MCP 仅修改原有样式并保留逐词选项', () => {
  const before = normalizeEditing({ captions: [line] });
  assert.deepEqual(before.captions, [line]);
  assert.deepEqual(before.caption_style, {
    font_size: 48,
    color: '#FFFFFF',
    x: 50,
    y: 88,
    outline_width: 3,
    outline_color: '#000000',
    background: false,
  });
  assert.equal(withCaptionWords(before, speech), before);
  assert.equal(events(before).length, 1);
  const enabled = editing();
  assert.deepEqual(normalizeEditing(JSON.parse(JSON.stringify(enabled))), enabled);
  assert.doesNotMatch(JSON.stringify(enabled), /private/);
  const result = captionStyleChange(enabled.caption_style, { fontSize: 37 });
  assert.equal(result.nextStyle.word_mode, 'highlight');
  assert.equal(result.nextStyle.highlight_color, '#F0B010');
  assert.equal(result.changes.length, 1);
  assert.equal(captionStyleChange(enabled.caption_style, { wordMode: 'reveal' }).code, 'invalid_input');
  assert.deepEqual(withCaptionWords({ ...enabled, caption_style: before.caption_style }, speech), before);
});

test('按句绑定原声词，缺词、重叠、分段、零长、切断和未核对区间均不猜时间', () => {
  const input = editing();
  assert.equal(input.captions[0].word_timing.words.length, 2);
  assert.equal(withCaptionWords(input, speech), input);
  for (const replacement of [
    undefined,
    { ...speech, words: [] },
    { ...speech, words: [words[0]] },
    { ...speech, unverified: [{ start: 35, end: 39, reason: 'alignment_unchecked' }] },
    ...[{ start: 0.4 }, { end: 0.8 }, { end: 2.1 }, { level: 'segment' }, { text: 'changed' }].map(
      (change) => ({ ...speech, words: [words[0], { ...words[1], ...change }] })
    ),
  ]) {
    const fallback = withCaptionWords(input, replacement);
    assert.deepEqual(fallback.captions, [line]);
    assert.equal(events(fallback).length, 1);
  }
  const refreshed = withCaptionWords(input, { ...speech, words: [words[0], { ...words[1], start: 1.2 }] });
  assert.equal(refreshed.captions[0].word_timing.words[1].start, 1.2);
  assert.equal(input.captions[0].word_timing.words[1].start, 0.8);
});

test('改字、移动或拉长时码和损坏的词证据在规范化边界失效，保留有效字幕', () => {
  const [caption] = editing().captions;
  for (const change of [{ text: '你好世界' }, { start: 0.05 }, { end: 3 }, { text: '你好，world!' }]) {
    assert.deepEqual(normalizeCaptions([{ ...caption, ...change }]), [{ ...line, ...change }]);
  }
  for (const change of [
    { start: -1 },
    { end: Infinity },
    { level: 'segment' },
    { text: null },
    { end: 0.9 },
  ]) {
    const copy = structuredClone(caption);
    Object.assign(copy.word_timing.words[0], change);
    assert.deepEqual(normalizeCaptions([copy]), [line]);
  }
  assert.throws(() => normalizeCaptions([{ ...caption, text: '中'.repeat(2001) }]));
  assert.throws(() => normalizeEditing({ caption_style: { ...highlight, highlight_color: '{\\pos(1,2)}' } }));
});

test('当前词只在真实起止点间点亮，间隙和结尾显示原色，ASS 与图层一致', () => {
  const input = editing();
  const target = layer();
  for (const [time, lit] of [
    [0, undefined],
    [0.1, '你好，'],
    [0.5, undefined],
    [0.8, 'world!'],
    [1.7, undefined],
  ]) {
    paintCaption(target, input.captions, time, input.caption_style, true);
    assert.equal(target.textContent, line.text);
    assert.equal(
      target.children.find((child) => child.style?.color === highlight.highlight_color)?.textContent.trim(),
      lit
    );
  }
  paintCaption(target, input.captions, 2, input.caption_style, true);
  assert.equal(target.hidden, true);
  const rows = events(input);
  assert.equal(rows.length, 5);
  assert.match(rows[1], /0:00:00\.10,0:00:00\.50,.*\{\\1c&H10B0F0&\}你好，/);
  assert.match(rows[3], /0:00:00\.80,0:00:01\.70,.*\{\\1c&H10B0F0&\} *world!/);
  assert.doesNotMatch(rows[2], /10B0F0/);
});

test('逐词显现保持整句分行、字号和位置，空白换行、表情和 ASS 字符按原文显示', () => {
  const text = '打开📷\r\n{A} 再继续';
  const input = withCaptionWords(
    normalizeEditing({
      captions: [{ ...line, text }],
      caption_style: { word_mode: 'reveal', font_size: 42, y: 95 },
    }),
    {
      ...speech,
      words: [
        { ...words[0], text: '打开📷' },
        { ...words[1], text: '{A}', end: 1 },
        { ...words[1], text: '再继续', start: 1.2 },
      ],
    }
  );
  const target = layer();
  target.parentElement = { clientWidth: 184, clientHeight: 220 };
  const paint = (time) => paintCaption(target, input.captions, time, input.caption_style, true);
  paint(0);
  assert.equal(target.hidden, true);
  paint(0.1);
  assert.equal(target.hidden, false);
  const layout = target.textContent;
  const position = { ...target.style };
  assert.equal(layout.replaceAll('\n', ''), '打开📷{A} 再继续');
  assert.ok(layout.split('\n').length >= 3);
  assert.equal(target.children[0], '打开📷');
  assert.equal(target.children[1].style.visibility, 'hidden');
  paint(1.1);
  assert.equal(target.children[0].replaceAll('\n', ''), '打开📷{A}');
  paint(1.2);
  assert.deepEqual(target.children, [layout]);
  assert.deepEqual(target.style, position);
  const rows = events(input, 2, 184, 220);
  assert.equal(rows.length, 3);
  assert.match(rows[0], /0:00:00\.10,0:00:00\.80,.*打开📷\{\\alpha&HFF&\}\\N\\\{A\\\}/);
  assert.doesNotMatch(rows[2], /alpha/);
  for (const row of rows) {
    assert.ok(
      row.includes(
        '\\pos(' +
          parseInt(position.left) +
          ',' +
          parseInt(position.top) +
          ')\\fs' +
          parseInt(position.fontSize)
      )
    );
    assert.ok(
      row.replace('{\\alpha&HFF&}', '').endsWith(layout.replaceAll('\n', '\\N').replace('{A}', '\\{A\\}'))
    );
  }
});

test('主轨叠化按奇数帧中点换句，源起点偏移只投影一次，跨切点残词整句回退', () => {
  const timeline = {
    fps: 30,
    tracks: [{ id: 'v1', kind: 'video' }],
    clips: [
      { id: 'c1', track: 'v1', asset: 'left', start: 0, duration: 90, in: 0, fade_out: 15 },
      { id: 'c2', track: 'v1', asset: 'right', start: 75, duration: 90, in: 30, fade_in: 15 },
    ],
  };
  const assets = { left: { kind: 'video', path: 'left' }, right: { kind: 'video', path: 'right' } };
  const sources = new Map([
    [
      'left',
      {
        captions: [{ id: 'a', start: 2, end: 3, text: '左边' }],
        silence: [],
        words: [
          { level: 'token', text: '左', start: 2, end: 2.4 },
          { level: 'token', text: '边', start: 2.4, end: 2.75 },
        ],
      },
    ],
    [
      'right',
      {
        captions: [{ id: 'b', start: 1.2, end: 2, text: '右边' }],
        silence: [],
        words: [
          { level: 'token', text: '右', start: 38 / 30, end: 1.6 },
          { level: 'token', text: '边', start: 1.6, end: 2 },
        ],
      },
    ],
  ]);
  const projected = projectSpeech(timeline, assets, sources);
  const input = withCaptionWords(
    normalizeEditing({ captions: projected.captions, caption_style: highlight }),
    projected
  );
  const [left, right] = input.captions;
  assert.equal(left.end, 83 / 30);
  assert.equal(right.word_timing.words[0].start, 83 / 30);
  assert.equal(right.word_timing.words[1].end, 3.5);
  const target = layer();
  paintCaption(target, input.captions, 82 / 30, input.caption_style, true);
  assert.equal(target.textContent, '左边');
  paintCaption(target, input.captions, 83 / 30, input.caption_style, true);
  assert.equal(target.textContent, '右边');
  assert.equal(target.children[1].textContent, '右');
  assert.match(events(input, 5.5).join('\n'), /0:00:02\.76,0:00:03\.10,.*右/);
  sources.get('right').words[0].start = 1.2;
  const cut = withCaptionWords(input, projectSpeech(timeline, assets, sources));
  assert.equal(cut.captions[0], left);
  assert.equal(cut.captions[1].word_timing, undefined);
  const rearranged = projectSpeech({ ...timeline, clips: [timeline.clips[0]] }, assets, sources);
  assert.equal(withCaptionWords(input, rearranged).captions[1].word_timing, undefined);
});

test('重叠显示截断点亮和显现事件，同起点后句优先，结束后前句不恢复', () => {
  for (const mode of ['highlight', 'reveal']) {
    const input = editing({ ...highlight, word_mode: mode });
    input.captions.push({ id: 'next', text: '下一句', start: 1.1, end: 1.3 });
    const target = layer();
    paintCaption(target, input.captions, 1.1, input.caption_style, true);
    assert.deepEqual(target.children, ['下一句']);
    paintCaption(target, input.captions, 1.5, input.caption_style, true);
    assert.equal(target.hidden, true);
    assert.match(events(input).at(-2), /0:00:00\.80,0:00:01\.10,/);
    assert.match(events(input).at(-1), /0:00:01\.10,0:00:01\.30,.*下一句/);
    input.captions[1].start = 0.7;
    const earlier = withCaptionWords(input, speech);
    paintCaption(target, earlier.captions, 0.2, earlier.caption_style, true);
    assert.equal(
      target.children[1]?.style[mode === 'highlight' ? 'color' : 'visibility'],
      mode === 'highlight' ? highlight.highlight_color : 'hidden'
    );
    assert.ok(events(earlier).every((row) => !row.includes('0:00:00.80')));
    input.captions[1].start = 0;
    assert.equal(events(input).length, 1);
    assert.equal(input.captions[0].end, 2);
  }
});

test('删句后同文同标识的后句不能复用旧时钟，只能绑定收拢后的实际原声', () => {
  const timeline = {
    fps: 30,
    tracks: [{ id: 'v1', kind: 'video' }],
    clips: [
      { id: 'voice', track: 'v1', asset: 'main', start: 0, in: 0, duration: 120, fade_in: 0, fade_out: 0 },
    ],
  };
  const assets = { main: { kind: 'video', path: 'voice' } };
  const sources = new Map([
    [
      'voice',
      {
        captions: [line, { ...line, id: 'second', start: 2, end: 4 }],
        words: [...words, ...words.map((word) => ({ ...word, start: word.start + 2, end: word.end + 2 }))],
        silence: [],
      },
    ],
  ]);
  const original = projectSpeech(timeline, assets, sources);
  const before = withCaptionWords(
    normalizeEditing({ captions: original.captions, caption_style: highlight }),
    original
  );
  const cut = cutSentences(timeline, before, [before.captions[0].id]);
  assert.equal(before.captions[1].word_timing.words[0].start, 2.1);
  assert.equal(cut.editing.captions[0].word_timing, undefined);
  const current = withCaptionWords(cut.editing, projectSpeech(cut.timeline, assets, sources));
  assert.ok(Math.abs(current.captions[0].word_timing.words[0].start - 0.1) < 1e-9);
  assert.equal(current.captions[0].id, before.captions[1].id);
  assert.equal(current.captions[0].text, line.text);
  assert.match(events(current)[1], /0:00:00\.10,0:00:00\.50,/);
});

test('变速逐边界映射，逐帧对照 iframe 数据路径与 ASS，并跳过帧间瞬时词', () => {
  const automation = {
    version: 1,
    points: [
      { at: 0, speed: 0.5, gain: 1 },
      { at: 1.8, speed: 2.4, gain: 1 },
    ],
  };
  const input = { ...editing(), automation };
  const identity = createTimeMap(undefined, 2);
  const map = createTimeMap(input.automation, 2);
  const normalized = normalizeEditing({
    captions: structuredClone(input.captions),
    caption_style: input.caption_style,
  });
  const mapped = remapCaptions(normalized.captions, identity, map);
  const projected = mapped[0].word_timing.words;
  assert.equal(projected[0].start, map.toOutput(words[0].start));
  assert.equal(projected[1].end, map.toOutput(words[1].end));
  assert.equal(mapped[0].word_timing.end, map.duration);
  assert.equal(input.captions[0].word_timing.words[0].start, 0.1);
  const rows = events(input);
  const seconds = (value) => Number(value.split(':').at(-1));
  const target = layer();
  for (let frame = 0; frame <= Math.ceil(map.duration * 30); frame++) {
    const time = frame / 30;
    paintCaption(target, mapped, time, normalized.caption_style, true);
    const visible = rows.filter((row) => {
      const [, start, end] = row.split(',');
      return seconds(start) <= time && seconds(end) > time;
    });
    assert.equal(visible.length, Number(!target.hidden), '帧 ' + frame);
    if (!visible.length) continue;
    const word = target.children.find((child) => child.style?.color === highlight.highlight_color);
    assert.equal(visible[0].includes('10B0F0'), Boolean(word), '帧 ' + frame);
    if (word) assert.ok(visible[0].includes('{\\1c&H10B0F0&}' + word.textContent));
  }
  const brief = withCaptionWords(editing(), {
    ...speech,
    words: [{ ...words[0], start: 0.003, end: 0.009 }, words[1]],
  });
  assert.ok(events(brief).every((row) => row.split(',')[1] !== row.split(',')[2]));
  assert.ok(!events(brief).some((row) => row.includes('10B0F0&}你好')));
});

test('容器尾差可收紧最后一句，不能生成零时长或结束早于开始的字幕', () => {
  const tail = { id: 'last', start: 9.9, end: 10.04, text: '尾句' };
  assert.deepEqual(normalizeCaptions([tail], 10), [{ ...tail, end: 10 }]);
  for (const start of [10, 10.02])
    assert.throws(() => normalizeCaptions([{ ...tail, start }], 10), /起止时间/);
});
