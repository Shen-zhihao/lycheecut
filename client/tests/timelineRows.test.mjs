// 通过可编辑轨道的投影核对原声联动，不修改原工程。
import assert from 'node:assert/strict';
import test from 'node:test';
import { createTimeMap } from '../../packages/renderer/runtime/automation.js';
import { emptyTimeline, splitClip } from '../src/domain/timeline/index.ts';
import { timelineRows } from '../src/pages/smartEdit/lib/timelineRows/index.ts';

const assets = {
  main: { kind: 'video', name: '演讲', duration: 10, has_audio: true },
  silent: { kind: 'video', name: '静音视频', duration: 8, has_audio: false },
  still: { kind: 'image', name: '插图' },
  music: { kind: 'audio', name: '配乐', duration: 8 },
};
const timeMap = createTimeMap({ version: 1, points: [{ at: 0, speed: 2, gain: 1 }] }, 8);
const clip = { id: 'speech', track: 'v1', asset: 'main', start: 30, in: 60, duration: 120, volume_db: 0, fade_in: 0, fade_out: 0 };

test('只收起未使用的默认轨，手动添加及静音的空轨保留', () => {
  const timeline = emptyTimeline();
  assert.deepEqual(timelineRows(timeline, assets, timeMap, ''), []);
  timeline.tracks.push({ ...timeline.tracks[0], id: 'extra', name: '旁白' });
  assert.deepEqual(timelineRows(timeline, assets, timeMap, '').map(row => row.id), ['extra']);
  timeline.tracks[0].muted = true;
  assert.deepEqual(timelineRows(timeline, assets, timeMap, '').map(row => row.id), ['extra', 'a1']);
});

test('带声视频共用选择、入点和变速时间，配乐独立，投影不增加工程轨道', () => {
  const timeline = { ...emptyTimeline(), clips: [clip, { ...clip, track: 'a1', asset: 'music', id: 'song' }] };
  const before = structuredClone(timeline);
  const rows = timelineRows(timeline, assets, timeMap, 'speech');
  assert.deepEqual(rows.map(row => row.badge), ['V1', 'A1', 'A2']);
  const [video, voice, music] = rows;
  assert.equal(voice.linked, true);
  assert.equal(voice.track.id, 'v1');
  assert.equal(voice.items[0], video.items[0]);
  assert.equal(voice.items[0].selected, true);
  assert.equal(music.items[0].selected, false);
  assert.equal(music.items[0].originalAudio, false);
  assert.deepEqual(voice.items.map(item => [item.start, item.end, item.offset]), [[0.5, 2.5, 2]]);
  assert.deepEqual(timeline, before);
  const split = splitClip(timeline, 'speech', 90);
  const after = timelineRows(split, assets, timeMap, '');
  assert.deepEqual(after[1].items.map(item => [item.start, item.end, item.offset]), [[0.5, 1.5, 2], [1.5, 2.5, 4]]);
  assert.deepEqual(after[1].items.map(item => item.id), split.clips.slice(0, 2).map(item => item.id));
});

test('图片、无声视频和缺失素材不伪造原声，混剪只投影有声片段', () => {
  const timeline = {
    ...emptyTimeline(), clips: ['silent', 'still', 'missing'].map((asset, index) => ({
      ...clip, id: asset, asset, start: index * 30, duration: 30,
    }))
  };
  assert.deepEqual(timelineRows(timeline, assets, timeMap, '').map(row => row.badge), ['V1']);
  timeline.clips.push({ ...clip, start: 90 });
  const rows = timelineRows(timeline, assets, timeMap, '');
  assert.deepEqual(rows[1].items.map(item => item.id), ['speech']);
  assert.equal(rows[1].items[0].start, 1.5);
});

test('原声随所属轨排序和静音，八条工程轨道仍可各自显示原声', () => {
  const timeline = emptyTimeline();
  const video = timeline.tracks.find(track => track.kind === 'video');
  timeline.tracks = Array.from({ length: 8 }, (_, i) => ({ ...video, id: 'video' + i, muted: i === 7 }));
  timeline.clips = timeline.tracks.map(track => ({ ...clip, track: track.id, id: track.id + '_clip' }));
  const rows = timelineRows(timeline, assets, timeMap, '');
  assert.equal(rows.length, 16);
  assert.equal(rows[1].track.muted, true);
  assert.equal(rows[1].track.id, 'video7');
  assert.equal(rows[15].track.id, 'video0');
  assert.equal(timeline.tracks.length, 8);
  assert.equal(timeline.clips.length, 8);
});
