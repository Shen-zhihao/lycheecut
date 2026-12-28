import assert from 'node:assert/strict';
import test from 'node:test';
import { emptyTimeline } from '../../packages/editor-core/src/timeline.ts';
import { transcriptSource } from '../../packages/editor-core/src/multitrack.ts';
import { chooseGaps } from '../../packages/renderer/runtime/wholeEdit.js';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import { makeCandidate, selectGaps } from '../../packages/renderer/headlessEdit.cjs';

function fixture() {
  const timeline = emptyTimeline();
  const assets = { main: { kind: 'video', has_audio: true, duration: 9, asset_id: 'fixture', path: 'local' } };
  timeline.clips.push({ id: 'voice', track: 'v1', asset: 'main', start: 0, in: 0, duration: 270, volume_db: 0, fade_in: 0, fade_out: 0 });
  timeline.transcriptSource = transcriptSource(timeline, assets);
  const captions = [0, 2, 4, 6].map((start, index) => ({ id: 'line_' + index, start, end: start + 1, text: '手校 ' + index }));
  return { timeline, assets, subtitles: true, editing: normalizeEditing({ captions }) };
}

test('后台与桌面使用相同停顿区间，选择第 1 和 3 处时保留中间停顿', () => {
  const source = fixture();
  const selected = selectGaps(source, 400, [0, 2]);
  assert.deepEqual(selected.chosen, chooseGaps(source.editing.captions, 12, undefined, 99, [0, 2]).chosen);
  assert.deepEqual(selected.chosen.map(row => row.index), [0, 2]);
  assert.throws(() => selectGaps(source, 400, [1, 1]));
  assert.throws(() => selectGaps(source, 400, []));
});

test('主轨静音、片段缺失、叠化或变速时不扩大精剪范围', () => {
  for (const change of [
    source => { source.timeline.tracks[1].muted = true; },
    source => { source.assets.main.missing = true; },
    source => { source.timeline.clips[0].fade_out = 5; },
    source => { source.editing.automation.points[0].speed = 2; },
  ]) {
    const source = fixture();
    change(source);
    assert.throws(() => selectGaps(source, 400));
  }
});

test('只改指定字幕，保持其余手校文字与时间，原草稿不变', () => {
  const source = fixture();
  const before = structuredClone(source);
  const candidate = makeCandidate(source, 'preview_timeline', { changes: [{ type: 'caption', captionId: 's2', text: '修正第二句' }] });
  before.editing.captions[1].text = '修正第二句';
  assert.deepEqual(candidate.editing.captions, before.editing.captions);
  assert.equal(source.editing.captions[1].text, '手校 1');
  assert.throws(() => makeCandidate(source, 'preview_timeline', { changes: [{ type: 'caption', captionId: 's8', text: '无效' }] }));
  assert.throws(() => makeCandidate(source, 'preview_caption_style', { style: { fontSize: 121 } }));
});

test('实录候选显式生成，主轨变化后旧字幕不能直接应用', () => {
  const source = fixture();
  source.speech = { captions: [{ id: 'speech', start: 1, end: 2, text: '本机实录' }], words: [], unverified: [] };
  const proposal = makeCandidate(source, 'preview_transcript_edits', { style: { fontSize: 36 } });
  assert.equal(proposal.editing.caption_style.font_size, 36);
  assert.deepEqual(proposal.editing.captions, source.speech.captions);
  source.timeline.clips[0].in++;
  assert.throws(() => makeCandidate(source, 'preview_caption_style', { visible: true }));
});
