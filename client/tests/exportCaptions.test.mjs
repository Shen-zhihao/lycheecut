// 验证独立字幕与工程时钟、原字幕排版及选区半开边界一致。
import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    const base = name.startsWith('@/packages/') ? '../../' : '../src/';
    return next(new URL(base + name.slice(2), import.meta.url).href, context);
  },
});
// CJS 排版器也会同步加载共享 ESM，先完成时钟与模型初始化。
const { createTimeMap } = await import('@/packages/renderer/runtime/automation.js');
const { normalizeEditing } = await import('@/packages/renderer/runtime/editing.js');
const { captionASS } = await import('@/packages/renderer/caption-ass.cjs');
const { subtitleText } = await import('@/packages/renderer/exportCaptions.cjs');
const { readSrtFile } = await import('@/components/CaptionEditor/lib/srtImport/index.ts').finally(() =>
  hooks.deregister()
);

function job(format, start, end, captions, options = {}) {
  return {
    subtitles: false,
    editing: normalizeEditing({ captions, ...options }),
    delivery: { width: 640, height: 360, x: 0.5, y: 0.5, start, end, profile: { kind: 'subtitles', format } },
  };
}

const doubleSpeed = { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] };
const spoken = {
  id: 'line',
  start: 0,
  end: 4,
  text: '你好，世界!',
  word_timing: {
    start: 0,
    end: 4,
    words: [
      { level: 'token', start: 0.2, end: 1, text: '你' },
      { level: 'token', start: 1, end: 2, text: '好，' },
      { level: 'token', start: 2.2, end: 3.6, text: '世界!' },
    ],
  },
};
const dialogue = (text) => text.split('\n').filter((row) => row.startsWith('Dialogue:'));

test('SRT 先变速再裁选区，保留多行标点，整句编号不受烧录开关影响', () => {
  const input = job(
    'srt',
    15,
    60,
    [
      { start: 0, end: 1, text: '前' },
      { start: 1, end: 3.2, text: '第一句，📷！\r\nSecond, line...' },
      { start: 2.05, end: 2.06, text: '不占一帧' },
      { start: 2.4, end: 5, text: '第三句？' },
      { start: 4, end: 6, text: '后' },
    ],
    { automation: doubleSpeed, caption_style: { word_mode: 'highlight' } }
  );
  const original = structuredClone(input);
  assert.equal(
    subtitleText(input, 180),
    [
      '1',
      '00:00:00,000 --> 00:00:00,533',
      '第一句，📷！',
      'Second, line...',
      '',
      '2',
      '00:00:00,700 --> 00:00:01,500',
      '第三句？',
      '',
    ].join('\n')
  );
  assert.deepEqual(input, original);
});

test('SRT 不拆词、不加样式，空行不能提前结束条目，最后一帧不越过选区', () => {
  const input = job('srt', 29, 61, [spoken], { caption_style: { word_mode: 'reveal' } });
  assert.equal(subtitleText(input, 120), '1\n00:00:00,000 --> 00:00:01,066\n你好，世界!\n');
  const lines = job('srt', 0, 30, [{ start: 0.001, end: 0.04, text: '\n甲\r\n\r\n乙\r丙\n' }]);
  assert.equal(subtitleText(lines, 30), '1\n00:00:00,033 --> 00:00:00,066\n甲\n乙\n丙\n');
});

test('ASS 复用目标画幅与逐词样式，切在第二个词中间保留当前高亮和后续间隙', () => {
  const input = job('ass', 17, 42, [spoken], {
    automation: doubleSpeed,
    caption_style: { word_mode: 'highlight', highlight_color: '#F0B010', x: 40, y: 50, font_size: 40 },
  });
  const original = structuredClone(input);
  const text = subtitleText(input, 120);
  assert.match(text, /PlayResX: 640\nPlayResY: 360/);
  const rows = dialogue(text);
  assert.equal(rows.length, 3);
  assert.match(rows[0], /^Dialogue: 0,0:00:00\.00,0:00:00\.43,.*\\pos\(256,180\).*你\{\\1c&H10B0F0&\}好，/);
  assert.match(rows[1], /^Dialogue: 0,0:00:00\.43,0:00:00\.53,.*你好，世界!$/);
  assert.match(rows[2], /^Dialogue: 0,0:00:00\.53,0:00:00\.83,.*你好，\{\\1c&H10B0F0&\}世界!/);
  assert.deepEqual(input, original);
});

test('ASS 先保留逐词显现阶段再重定位，百分秒不能直接相减', () => {
  const input = job('ass', 29, 34, [spoken], { caption_style: { word_mode: 'reveal', background: true } });
  const rows = dialogue(subtitleText(input, 120));
  assert.equal(rows.length, 2);
  assert.match(rows[0], /^Dialogue: 0,0:00:00\.00,0:00:00\.03,.*你\{\\1a&HFF&\}好，世界!$/);
  assert.match(rows[1], /^Dialogue: 0,0:00:00\.03,0:00:00\.16,.*你好，\{\\1a&HFF&\}世界!$/);
});

test('非线性变速的整段 ASS 与原工程烧录脚本逐字节一致，正文中的逗号、花括号和换行不变', () => {
  const input = job('ass', 0, 102, [spoken, { start: 4, end: 5, text: '标点, {A}\n下一行' }], {
    automation: {
      version: 1,
      points: [
        { at: 0, speed: 1, gain: 1 },
        { at: 2, speed: 2, gain: 0.5 },
      ],
    },
    caption_style: { word_mode: 'reveal', background: true },
  });
  assert.equal(subtitleText(input, 180), captionASS(input.editing, 6, 640, 360));
});

test('慢速输出超过一小时，SRT 和 ASS 均保留小时数与帧边界', () => {
  const options = { automation: { version: 1, points: [{ at: 0, speed: 0.25, gain: 1 }] } };
  const captions = [{ start: 900, end: 900.5, text: '跨小时' }];
  assert.equal(
    subtitleText(job('srt', 0, 108030, captions, options), 27030),
    '1\n01:00:00,000 --> 01:00:01,000\n跨小时\n'
  );
  assert.match(
    subtitleText(job('ass', 0, 108030, captions, options), 27030),
    /Dialogue: 0,1:00:00\.00,1:00:01\.00,/
  );
});

test('两种格式均遵循后句截断、同起点后句优先和半开选区，空内容给中文提示', () => {
  for (const format of ['srt', 'ass']) {
    const captions = [
      { start: 0, end: 4, text: '被截断' },
      { start: 1, end: 4, text: '被替代' },
      { start: 1, end: 2, text: '保留' },
    ];
    const text = subtitleText(job(format, 30, 60, captions), 120);
    assert.match(text, /保留/);
    assert.doesNotMatch(text, /被截断|被替代/);
    for (const input of [
      job(format, 0, 120, []),
      job(format, 60, 120, captions),
      job(format, 30, 30, captions),
      job(format, 0, 60, [{ start: 2, end: 3, text: '从选区末帧才开始' }]),
      job(format, 0, 60, [{ start: 0.001, end: 0.002, text: '零帧' }]),
      job(format, 0, 120, [{ start: 4, end: 5, text: '超过工程时长' }]),
    ])
      assert.throws(() => subtitleText(input, 120), /字幕/);
  }
  const beforeFirstWord = job('ass', 0, 6, [spoken], { caption_style: { word_mode: 'reveal' } });
  assert.throws(() => subtitleText(beforeFirstWord, 120), /字幕/);
});

test('整帧边界的浮点尾差不延迟显示，选区起点到首句的空白仍然保留', () => {
  const captions = [{ start: 10 / 30 + 1e-10, end: 17 / 30, text: '只此一句' }];
  assert.equal(subtitleText(job('srt', 9, 17, captions), 30), '1\n00:00:00,033 --> 00:00:00,266\n只此一句\n');
  assert.match(subtitleText(job('ass', 9, 17, captions), 30), /Dialogue: 0,0:00:00\.03,0:00:00\.26,/);
});

test('语言轨与主轨分开存档，旧工程不增加默认字段，主轨逐词信息保持原样', () => {
  const primary = normalizeEditing({ captions: [spoken] });
  assert.equal(Object.hasOwn(primary, 'caption_tracks'), false);
  assert.equal(Object.hasOwn(primary, 'caption_primary_enabled'), false);
  const captions = [{ id: 'line', start: 3601, end: 3602, text: 'Today\n明日' }];
  const tracks = [{ id: 'english', language: 'en-US', label: '英文', enabled: false, captions }];
  const editing = normalizeEditing({ ...primary, caption_tracks: tracks, caption_primary_enabled: false });
  assert.deepEqual(editing.caption_tracks, tracks);
  assert.equal(editing.caption_primary_enabled, false);
  assert.deepEqual(editing.captions, [spoken]);
  assert.deepEqual(normalizeEditing(JSON.parse(JSON.stringify(editing))), editing);
});

test('语言轨最多四条，标识唯一且保留 primary，语言、标签、开关和时码均须有效', () => {
  const track = { id: 'fr', language: 'fr-CA', label: '法语', enabled: true, captions: [spoken] };
  const tracks = Array.from({ length: 4 }, (_, index) => ({ ...track, id: 'track_' + index }));
  assert.equal(normalizeEditing({ caption_tracks: tracks }).caption_tracks.length, 4);
  for (const invalid of [
    null,
    {},
    [null],
    [...tracks, track],
    [track, track],
    ...[
      { id: 'primary' },
      { id: '../path' },
      { id: 1 },
      { language: 'bad_lang' },
      { language: 'en-1234-bad-' },
      { language: 'zh\n' },
      { label: '   ' },
      { label: '标签\n英文' },
      { label: '长'.repeat(65) },
      { enabled: 'false' },
      { captions: undefined },
      { captions: [{ ...spoken, end: 7200.001 }] },
      { captions: [{ ...spoken, text: '长'.repeat(2001) }] },
    ].map((patch) => [{ ...track, ...patch }]),
  ]) {
    assert.throws(() => normalizeEditing({ caption_tracks: invalid }), /字幕|语言/);
  }
  assert.throws(() => normalizeEditing({ caption_primary_enabled: 1 }), /字幕/);
});

test('独立字幕按稳定标识导出，忽略可见性，不混入主轨、其他同语言轨或逐词特效', () => {
  const english = {
    id: 'alternate',
    language: 'en',
    label: '英文定稿',
    enabled: false,
    captions: [{ id: 'line', start: 1, end: 3, text: 'Final\nEnglish' }],
  };
  for (const format of ['srt', 'ass']) {
    const input = job(format, 15, 40, [spoken], {
      automation: doubleSpeed,
      caption_style: { word_mode: 'highlight' },
      caption_primary_enabled: false,
      caption_tracks: [
        {
          ...english,
          id: 'draft',
          label: '英文初稿',
          enabled: true,
          captions: [{ ...spoken, text: 'Draft' }],
        },
        english,
      ],
    });
    input.timeline = { fps: 25 };
    const primary = subtitleText(input, 100);
    assert.match(primary, /你/);
    assert.doesNotMatch(primary, /Draft|Final/);
    input.delivery.profile.trackId = 'primary';
    assert.equal(subtitleText(input, 100), primary);
    input.delivery.profile.trackId = 'alternate';
    const before = structuredClone(input);
    const result = subtitleText(input, 100);
    assert.deepEqual(input, before);
    if (format === 'srt') assert.equal(result, '1\n00:00:00,000 --> 00:00:00,920\nFinal\nEnglish\n');
    else {
      assert.equal(dialogue(result).length, 1);
      assert.match(result, /Dialogue: 0,0:00:00\.00,0:00:00\.92,.*Final\\NEnglish/);
    }
    assert.doesNotMatch(result, /你|Draft|\\1c/);
    input.editing.captions = [];
    assert.equal(subtitleText(input, 100), result);
    for (const id of ['deleted', '', null, 2]) {
      input.delivery.profile.trackId = id;
      assert.throws(() => subtitleText(input, 100), /字幕轨/);
    }
  }
});

test('显式选择 SRT 文件后按成片时钟入轨，保留多行、空格、标点与非拉丁文字', async () => {
  const input =
    '\uFEFF1\r\n00:00:00,500 --> 00:00:01,250\r\n  Ça va ?  \r\nはい！🎧\r\n\r\n' +
    '2\r\n00:00:02,000 --> 00:00:03,000\r\n123\r\n';
  const file = new File([input], '字幕.SRT');
  const captions = await readSrtFile(file, createTimeMap(doubleSpeed, 6), 30);
  assert.deepEqual(
    captions.map(({ start, end, text }) => ({ start, end, text })),
    [
      { start: 1, end: 2.5, text: '  Ça va ?  \nはい！🎧' },
      { start: 4, end: 6, text: '123' },
    ]
  );
  assert.equal(new Set(captions.map(({ id }) => id)).size, 2);
});

test('UTF-8 与带 BOM 的 UTF-16 大小端均可导入，乱码、二进制、超大文件与非 SRT 文件明确拒绝', async () => {
  const map = createTimeMap(undefined, 2);
  const input = '1\r00:00:00,000 --> 00:00:01,000\r正體中文🌏';
  const littleEndian = Buffer.from('\uFEFF' + input, 'utf16le');
  const read = (bytes, name = '原文.srt') => readSrtFile(new File([bytes], name), map, 30);
  for (const encoded of [input, littleEndian, Buffer.from(littleEndian).swap16()]) {
    assert.equal((await read(encoded))[0].text, '正體中文🌏');
  }
  for (const broken of [
    Buffer.from([0xff, 0xfe, 0x00, 0x00, 0x30, 0, 0, 0]),
    littleEndian.subarray(0, -1),
    Buffer.from(input, 'utf16le'),
    Buffer.concat([Buffer.from(input), Buffer.from([0xc3, 0x28])]),
    input + '\0',
    input + '\uFFFD',
  ]) {
    await assert.rejects(read(broken), /编码|UTF-8/);
  }
  await assert.rejects(read(input, '原文.srt.exe'), /SRT/);
  await assert.rejects(read(new Uint8Array(16 * 1024 * 1024 + 1)), /16 MB/);
  await assert.rejects(read(' \n\t'), /没有.*字幕/);
});

test('坏条目整批报错并指明字幕序号，校验空行、时码、片尾、最短显示时间与 2000 句及单句 2000 字边界', async () => {
  const map = createTimeMap(undefined, 7200);
  const read = (text) => readSrtFile(new File([text], '示例.srt'), map, 30);
  const first = '1\n00:00:00,000 --> 00:00:01,000\n原文';
  const range = '00:00:01,000 --> 00:00:02,000';
  const original = '🎧'.repeat(1000);
  const result = await read(first + '\n\n' + range + '\n' + original);
  assert.equal(result[1].text, original);
  for (const [invalid, detail] of [
    ['2\n' + range + '\n' + original + '长', /2000/],
    ['2\n' + range + '\n    ', /正文/],
    ['2\n00:00:60,000 --> 00:01:02,000\n错秒', /时码/],
    ['2\n00:60:00,000 --> 01:01:00,000\n错分', /时码/],
    ['2\n00:00:01,1 --> 00:00:02,000\n错精度', /时码/],
    ['2\n00:00:01,000 --> 00:00:02,000 X1:23\n附带未知字段', /时码/],
    ['2\n01:59:59,999 --> 02:00:00,001\n越界', /片尾/],
    ['2\n00:00:02,000 --> 00:00:02,000\n零时长', /结束/],
    ['2\n00:00:02,001 --> 00:00:02,012\n零帧', /一帧/],
    ['2\n00:00:00,000 --> 00:00:01,000\n同一帧同时起句', /顺序|同一帧/],
    ['2\n并非时间轴\n坏行', /时码/],
    ['3', /时码/],
  ]) {
    await assert.rejects(read(first + '\n\n' + invalid), (error) => {
      assert.match(error.message, /第 2 句/);
      assert.match(error.message, detail);
      return true;
    });
  }
  await assert.rejects(read(first + '\n2\n' + range + '\n缺少空行'), /空行/);
  const stamp = (n) => new Date(n * 1000).toISOString().slice(11, 23).replace('.', ',');
  const entries = Array.from({ length: 2001 }, (_, index) =>
    [index + 1, stamp(index) + ' --> ' + stamp(index + 1), '第 ' + (index + 1) + ' 句'].join('\n')
  );
  assert.equal((await read(entries.slice(0, 2000).join('\n\n'))).length, 2000);
  await assert.rejects(read(entries.join('\n\n')), /2000 句/);
});

test('片尾不足半帧的余量不能容纳整句，导入时指出实际无法显示的字幕', async () => {
  const map = createTimeMap({ version: 1, points: [{ at: 0, speed: 3, gain: 1 }] }, 31 / 30, 30);
  const last = new File(['1\n00:00:00,330 --> 00:00:00,344\n余量内'], '片尾.srt');
  await assert.rejects(readSrtFile(last, map, 30), /第 1 句.*一帧/);
  const visible = new File(['1\n00:00:00,300 --> 00:00:00,344\n最后一帧'], '片尾.srt');
  assert.equal((await readSrtFile(visible, map, 30))[0].text, '最后一帧');
});

test('非线性变速后按工程帧率往返，25 和 50 fps 的 ASS 与 SRT 在同一帧起句', async () => {
  const automation = {
    version: 1,
    points: [
      { at: 0, speed: 0.25, gain: 1 },
      { at: 0.5, speed: 4, gain: 1 },
    ],
  };
  for (const fps of [25, 50]) {
    const original = '1\n00:00:00,200 --> 00:00:00,400\nHello\n';
    const captions = await readSrtFile(
      new File([original], '原文.srt'),
      createTimeMap(automation, 5, fps),
      fps
    );
    const input = job('srt', 0, fps, [], {
      automation,
      caption_tracks: [{ id: 'en', language: 'en', label: '英语', enabled: false, captions }],
    });
    input.timeline = { fps };
    input.delivery.profile.trackId = 'en';
    assert.equal(subtitleText(input, 5 * fps), original);
    input.delivery.profile.format = 'ass';
    assert.match(subtitleText(input, 5 * fps), /Dialogue: 0,0:00:00\.20,0:00:00\.40,.*Hello/);
  }
});
