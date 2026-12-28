// 在独立目录烧录合成帧，通过像素核对逐词效果、换词边界和排版稳定性。
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { withCaptionWords } from '../src/components/CaptionEditor/lib/captionWords/index.ts';
import { captionASS } from '../../packages/renderer/caption-ass.cjs';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';

test('libass 在真实帧上切换高亮，显现时首词不移动、未读词不露描边', (context) => {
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
      return context.skip('可通过 LIKEAI_FFMPEG 指定支持 libass 的 FFmpeg');
    }
  }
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
