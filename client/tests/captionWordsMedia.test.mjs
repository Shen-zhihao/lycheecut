// 在独立目录烧录合成帧，通过像素核对逐词效果、换词边界和排版稳定性。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    const base = name.startsWith('@/packages/') ? '../../' : '../src/';
    return next(new URL(base + name.slice(2), import.meta.url).href, context);
  },
});
const { createTimeMap } = await import('@/packages/renderer/runtime/automation.js');
const { normalizeEditing } = await import('@/packages/renderer/runtime/editing.js');
const { withCaptionWords } = await import('@/components/CaptionEditor/lib/captionWords/index.ts');
const { captionASS } = await import('@/packages/renderer/caption-ass.cjs');
const { deliveryVideoFilters } = await import('@/packages/renderer/delivery.cjs');
const { runTimeline } = await import('@/packages/renderer/timeline-run.cjs').finally(() =>
  hooks.deregister()
);

function captionMedia(context) {
  const directory = mkdtempSync(join(tmpdir(), 'caption-words-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';
  const options = {
    cwd: directory,
    timeout: 15000,
    maxBuffer: 8 * 1024 * 1024,
    env: { ...process.env, TMPDIR: directory, XDG_CACHE_HOME: directory, HOME: directory },
  };
  if (!process.env.LIKEAI_FFMPEG && process.env.LIKEAI_REQUIRE_MEDIA_TESTS !== '1') {
    const probe = spawnSync(ffmpeg, ['-v', 'error', '-filters'], { ...options, encoding: 'utf8' });
    if (probe.error?.code === 'ENOENT' || (probe.status === 0 && !/\bass\s+V->V/.test(probe.stdout))) {
      context.skip('可通过 LIKEAI_FFMPEG 指定支持 libass 的 FFmpeg');
      return;
    }
  }
  return { directory, ffmpeg, options };
}

test('libass 在真实帧上切换高亮，显现时首词不移动、未读词不露描边', (context) => {
  const media = captionMedia(context);
  if (!media) return;
  const { directory, ffmpeg, options } = media;
  mkdirSync(join(directory, 'fonts'));
  copyFileSync(
    new URL('../../packages/templates/_shared/fonts/NotoSansSC-Variable.ttf', import.meta.url),
    join(directory, 'fonts/caption.ttf')
  );
  const captions = [{ id: 'words', start: 0, end: 0.8, text: '左 右' }];
  const speech = {
    captions,
    unverified: [],
    words: [
      { start: 2 / 30, end: 9 / 30, text: '左', level: 'token' },
      { start: 11 / 30, end: 19 / 30, text: '右', level: 'token' },
    ],
  };
  for (const [mode, background] of [
    ['highlight', false],
    ['reveal', false],
    ['reveal', true],
  ]) {
    const input = withCaptionWords(
      normalizeEditing({
        captions,
        caption_style: {
          word_mode: mode,
          background,
          highlight_color: '#FF0000',
          outline_width: 2,
          outline_color: '#00FF00',
          font_size: 46,
          y: 50,
        },
      }),
      speech
    );
    writeFileSync(join(directory, 'captions.ass'), captionASS(input, 1, 320, 144));
    const pixels = execFileSync(
      ffmpeg,
      [
        '-v',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=black:size=320x144:rate=30:duration=1',
        '-vf',
        'settb=1/1000,ass=captions.ass:fontsdir=fonts,settb=1/30',
        '-pix_fmt',
        'rgb24',
        '-f',
        'rawvideo',
        'pipe:1',
      ],
      options
    );
    assert.equal(pixels.length, 30 * 320 * 144 * 3);
    let firstColumn;
    for (let frame = 0; frame < 30; frame++) {
      const visible = [false, false],
        red = [false, false];
      let left = Infinity;
      let boxOnRight = false;
      for (let index = 0; index < 320 * 144; index++) {
        const offset = (frame * 320 * 144 + index) * 3;
        const x = index % 320;
        const side = Number(x >= 160);
        const green = pixels[offset + 1];
        if (side === 1 && green > 150) boxOnRight = true;
        if (pixels[offset] > 150 || (!background && green > 150)) {
          visible[side] = true;
          left = Math.min(left, x);
        }
        if (pixels[offset] > 170 && green < 70) red[side] = true;
      }
      const label = mode + ' 第 ' + frame + ' 帧';
      if (mode === 'highlight') {
        assert.deepEqual(red, [frame >= 2 && frame < 9, frame >= 11 && frame < 19], label);
        assert.deepEqual(visible, [frame < 24, frame < 24], label);
      } else {
        if (background) assert.equal(boxOnRight, frame >= 2 && frame < 24, '整句底色 ' + label);
        assert.deepEqual(visible, [frame >= 2 && frame < 24, frame >= 11 && frame < 24], label);
        if (visible[0]) {
          firstColumn ??= left;
          assert.equal(left, firstColumn, label);
        }
      }
    }
  }
});

function blackTimeline({ directory, ffmpeg, options }) {
  const width = 320;
  const height = 180;
  const fps = 30;
  const source = join(directory, 'black.mp4');
  execFileSync(
    ffmpeg,
    [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=black:size=320x180:rate=30:duration=2',
      '-c:v',
      'libx264',
      source,
    ],
    options
  );
  return {
    kind: 'timeline',
    preferFfmpeg: true,
    assets: { main: { kind: 'video', path: source } },
    timeline: {
      version: 1,
      width,
      height,
      fps,
      tracks: [{ id: 'v1', kind: 'video' }],
      clips: [
        {
          id: 'first',
          asset: 'main',
          track: 'v1',
          in: 0,
          start: 0,
          duration: 60,
          volume_db: 0,
          fade_in: 0,
          fade_out: 0,
        },
      ],
    },
    subtitles: true,
  };
}

test('只有启用的副字幕也进入烧录，保留副轨原时基和全局变速', async (context) => {
  const media = captionMedia(context);
  if (!media) return;
  const { directory, ffmpeg, options } = media;
  const output = join(directory, 'translated.mp4');
  const job = {
    ...blackTimeline(media),
    output: { path: output },
    editing: {
      caption_style: { font_size: 28 },
      automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] },
      caption_tracks: [
        {
          id: 'en',
          language: 'en',
          label: 'English',
          enabled: true,
          captions: [{ id: 'line', start: 0.4, end: 1.2, text: 'Only English' }],
        },
        {
          id: 'ja',
          language: 'ja',
          label: '日本語',
          enabled: false,
          captions: [{ id: 'line', start: 0, end: 2, text: '非表示' }],
        },
      ],
    },
  };
  let result;
  await runTimeline(job, {
    preview: false,
    cacheBase: false,
    workDir: directory,
    signal: AbortSignal.timeout(15000),
    emit(type, value) {
      if (type === 'result') result = value;
    },
  });
  assert.equal(result.subtitle_pass, true);
  const script = readFileSync(join(directory, 'captions.ass'), 'utf8');
  assert.match(script, /Dialogue: 0,0:00:00\.20,0:00:00\.60,.*Only English/);
  assert.doesNotMatch(script, /非表示/);
  assert.deepEqual(
    deliveryVideoFilters({ ...job, subtitles: false }, { work: directory, sourceTotal: 60, total: 30 }),
    []
  );
  const pixels = execFileSync(
    ffmpeg,
    ['-v', 'error', '-i', output, '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'],
    options
  );
  const frameSize = job.timeline.width * job.timeline.height;
  assert.equal(pixels.length, frameSize * 30);
  for (let frame = 0; frame < 30; frame++) {
    assert.equal(
      pixels.subarray(frame * frameSize, (frame + 1) * frameSize).some((value) => value > 160),
      frame >= 6 && frame < 18,
      `第 ${frame} 帧`
    );
  }
});

test('选区只剩译文仍保留全片行位，关闭主轨后才下移，缓存和自定义视频均遵从', async (context) => {
  const media = captionMedia(context);
  if (!media) return;
  const { directory, ffmpeg, options } = media;
  const previousCache = process.env.LIKEAI_MEDIA_CACHE_DIR;
  process.env.LIKEAI_MEDIA_CACHE_DIR = join(directory, 'cache');
  context.after(() => {
    if (previousCache === undefined) delete process.env.LIKEAI_MEDIA_CACHE_DIR;
    else process.env.LIKEAI_MEDIA_CACHE_DIR = previousCache;
  });
  const job = blackTimeline(media);
  const delivery = { start: 30, end: 60, width: 320, height: 180, x: 0.5, y: 0.5 };
  const profile = { kind: 'video', codec: 'h264', container: 'mp4', fps: 30, audio: 'none', encoder: 'cpu' };
  const editing = {
    captions: [{ id: 'one', start: 0, end: 1, text: '中文' }],
    caption_style: { font_size: 28, y: 80, outline_width: 0 },
    caption_tracks: [
      {
        id: 'en',
        language: 'en',
        label: '英文',
        enabled: true,
        captions: [{ id: 'one', start: 1, end: 2, text: 'English' }],
      },
    ],
  };
  for (const [name, primary, format] of [
    ['both', true, delivery],
    ['one', false, delivery],
    ['custom', true, { ...delivery, profile }],
  ]) {
    const output = join(directory, name + '.mp4');
    await runTimeline(
      {
        ...job,
        output: { path: output },
        delivery: format,
        editing: { ...editing, caption_primary_enabled: primary },
      },
      { workDir: directory, preview: false, signal: AbortSignal.timeout(15000), emit() {} }
    );
    const frame = execFileSync(
      ffmpeg,
      ['-v', 'error', '-i', output, '-frames:v', '1', '-pix_fmt', 'gray', '-f', 'rawvideo', 'pipe:1'],
      options
    );
    const split = 320 * 124;
    assert.equal(
      frame.subarray(0, split).some((value) => value > 160),
      primary,
      name + ' 上行'
    );
    assert.equal(
      frame.subarray(split).some((value) => value > 160),
      !primary,
      name + ' 下行'
    );
  }
});

test('双语烧录按本轨截断重叠区间，译文换句不截断主轨高亮，空轨与隐藏轨不占行', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'caption-stack-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const caption = {
    id: 'one',
    start: 0,
    end: 2,
    text: '左边右边',
    word_timing: {
      start: 0,
      end: 2,
      words: [
        { start: 0.1, end: 0.8, text: '左边', level: 'token' },
        { start: 1, end: 1.8, text: '右边', level: 'token' },
      ],
    },
  };
  const english = {
    id: 'en',
    language: 'en',
    label: '英文',
    enabled: true,
    captions: [
      { id: 'one', start: 0.3, end: 1.5, text: 'First' },
      { id: 'two', start: 0.6, end: 1.2, text: 'Second' },
      {
        id: 'three',
        start: 1.4,
        end: 2,
        text: 'Last',
        word_timing: {
          start: 1.4,
          end: 2,
          words: [
            { start: 1.4, end: 1.6, text: 'La', level: 'token' },
            { start: 1.65, end: 2, text: 'st', level: 'token' },
          ],
        },
      },
    ],
  };
  const editing = normalizeEditing({
    captions: [caption],
    caption_style: { font_size: 38, y: 95, word_mode: 'highlight', highlight_color: '#FF0000' },
    caption_tracks: [
      { ...english, id: 'unused', enabled: false },
      { ...english, id: 'empty', captions: [] },
      english,
    ],
  });
  const render = (editing) => {
    const job = { timeline: { width: 640, height: 360, fps: 30 }, editing, subtitles: true };
    const filters = deliveryVideoFilters(job, { work: directory, sourceTotal: 60, total: 60 });
    assert.ok(filters.includes('ass=captions.ass:fontsdir=fonts'));
    return readFileSync(join(directory, 'captions.ass'), 'utf8')
      .split('\n')
      .filter((row) => row.startsWith('Dialogue:'));
  };
  const rows = render(editing);
  assert.equal(rows.length, 8);
  assert.deepEqual(rows, render({ ...editing, caption_tracks: [english] }));
  const primary = rows.filter((row) => row.includes('左边'));
  const translations = rows.filter((row) => !row.includes('左边'));
  assert.match(primary[1], /0:00:00\.10,0:00:00\.80,.*\{\\1c&H0000FF&\}左边/);
  assert.match(primary[3], /0:00:01\.00,0:00:01\.80,.*\{\\1c&H0000FF&\}右边/);
  assert.match(translations[0], /0:00:00\.30,0:00:00\.60,.*First$/);
  assert.match(translations[1], /0:00:00\.60,0:00:01\.20,.*Second$/);
  assert.match(translations[2], /0:00:01\.40,0:00:02\.00,.*Last$/);
  const center = (row) => Number(/\\pos\(\d+,(\d+)\)/.exec(row)[1]);
  const lower = center(primary[0]);
  const upper = center(translations[0]);
  assert.ok(primary.every((row) => center(row) === lower));
  assert.ok(translations.every((row) => center(row) === upper));
  assert.ok(lower - upper >= 54 && lower <= 313 && upper >= 47);
  const englishOnly = render({ ...editing, caption_primary_enabled: false });
  assert.equal(englishOnly.length, 3);
  assert.ok(englishOnly.every((row) => !row.includes('左边')));
  assert.ok(englishOnly.every((row) => center(row) === lower));
  const hidden = {
    ...editing,
    caption_primary_enabled: false,
    caption_tracks: editing.caption_tracks.slice(0, 2),
  };
  assert.deepEqual(deliveryVideoFilters({ editing: hidden, subtitles: true }, { work: directory }), []);
  const defaults = render({ captions: [caption], caption_tracks: [english] });
  assert.equal(defaults.length, 4);
  assert.ok(defaults.every((row) => row.includes('\\fs48}')));
});

test('非线性变速的双语字幕与工程帧对齐，逐词显现不影响副轨起止帧', (context) => {
  const directory = mkdtempSync(join(tmpdir(), 'caption-clock-'));
  context.after(() => rmSync(directory, { recursive: true, force: true }));
  const automation = {
    version: 1,
    points: [
      { at: 0, speed: 0.25, gain: 1 },
      { at: 0.5, speed: 4, gain: 1 },
    ],
  };
  for (const fps of [25, 30, 50, 60]) {
    const map = createTimeMap(automation, 5, fps);
    const start = map.toSource(0.2);
    const middle = map.toSource(0.4);
    const end = map.toSource(0.6);
    const editing = normalizeEditing({
      automation,
      captions: [
        {
          id: 'word',
          start,
          end,
          text: '你好',
          word_timing: {
            start,
            end,
            words: [
              { start, end: middle, text: '你', level: 'token' },
              { start: middle, end, text: '好', level: 'token' },
            ],
          },
        },
      ],
      caption_style: { word_mode: 'reveal' },
      caption_tracks: [
        {
          id: 'en',
          label: '英文',
          language: 'en',
          enabled: true,
          captions: [{ id: 'word', start, end, text: 'Hello' }],
        },
      ],
    });
    deliveryVideoFilters(
      { timeline: { width: 640, height: 360, fps }, editing, subtitles: true },
      { work: directory, sourceTotal: fps * 5, total: Math.round(map.duration * fps) }
    );
    const script = readFileSync(join(directory, 'captions.ass'), 'utf8');
    assert.match(script, /0:00:00\.20,0:00:00\.40,.*你\{\\alpha&HFF&\}好/, String(fps));
    assert.match(script, /0:00:00\.40,0:00:00\.60,.*你好/, String(fps));
    assert.match(script, /0:00:00\.20,0:00:00\.60,.*Hello/, String(fps));
  }
});
