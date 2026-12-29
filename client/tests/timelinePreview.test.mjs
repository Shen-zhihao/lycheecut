// 用隔离浏览器覆盖静态媒体、真实本机 MLT 流、预览定位和同版解码。
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    const base = name.startsWith('@/packages/') ? '../../' : '../src/';
    return next(new URL(base + name.slice(2), import.meta.url).href, context);
  },
});
const { previewProcessKey } = await import('@/lib/previewPolicy/index.ts');
const { normalizeEditing } = await import('@/packages/renderer/runtime/editing.js');
const { mltRuntime } = await import('@/packages/renderer/media-encoding.cjs');
const { runTimeline } = await import('@/packages/renderer/timeline-run.cjs');
const { emptyTimeline } = await import('@/domain/timeline/index.ts').finally(() => hooks.deregister());

const renderer = new URL('../../packages/renderer/', import.meta.url);
const browsers = fileURLToPath(new URL('../../runtime/toolchain/browsers/', import.meta.url));
if (existsSync(browsers)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= browsers;
const { chromium } = await import('playwright');

test('普通预览只复用字幕层，候选编号、轨道、速度、音量及素材变化均需重建', () => {
  const job = {
    kind: 'timeline',
    timeline: { tracks: [{ muted: false }] },
    editing: normalizeEditing(),
    subtitles: true,
    assets: { main: 'a' },
  };
  const changed = {
    ...job,
    subtitles: false,
    editing: normalizeEditing({
      captions: [{ start: 0, end: 0.5, text: '新字幕' }],
      caption_style: { color: '#000000' },
    }),
  };
  const key = previewProcessKey(job, 1);
  assert.equal(previewProcessKey(changed, 1), key);
  assert.equal(
    previewProcessKey(
      {
        ...job,
        timeline: {
          tracks: [
            { muted: false, name: '标签', syncLocked: true, locked: true, height: 84, color: '#123456' },
          ],
        },
      },
      1
    ),
    key
  );
  assert.notEqual(previewProcessKey(changed, 1, 'a'), previewProcessKey(job, 1, 'a'));
  assert.notEqual(previewProcessKey(changed, 1, 'a'), previewProcessKey(changed, 1, 'b'));
  assert.notEqual(previewProcessKey(job, 2), key);
  for (const delta of [
    { timeline: { tracks: [{ muted: true }] } },
    { assets: { main: 'b' } },
    ...[
      [2, 1],
      [1, 0.5],
    ].map(([speed, gain]) => ({
      editing: normalizeEditing({ automation: { version: 1, points: [{ at: 0, speed, gain }] } }),
    })),
  ])
    assert.notEqual(previewProcessKey({ ...job, ...delta }, 1), key);
  const template = { kind: 'template', template_id: 'example', template_hash: 'v1', assets: {} };
  assert.equal(
    previewProcessKey(template, 1),
    previewProcessKey({ ...template, editing: changed.editing }, 1)
  );
});

for (const videoFrames of [true, false]) {
  test(`多轨进度随实际帧更新，定位和出错不可确认（${videoFrames ? '视频帧回调' : '兼容模式'}）`, async (context) => {
    let browser;
    try {
      browser = await chromium.launch({ headless: true });
    } catch (error) {
      if (
        process.env.LIKEAI_REQUIRE_MEDIA_TESTS === '1' ||
        !String(error).includes("Executable doesn't exist")
      )
        throw error;
      return context.skip('需要本机 Chromium 无界面浏览器');
    }
    context.after(() => browser.close());
    const page = await browser.newPage();
    page.setDefaultTimeout(5000);
    if (!videoFrames)
      await page.addInitScript(() => {
        Object.defineProperty(HTMLVideoElement.prototype, 'requestVideoFrameCallback', {
          configurable: true,
          value: undefined,
        });
      });
    const clip = execFileSync(process.env.LIKEAI_FFMPEG || 'ffmpeg', [
      '-v',
      'error',
      '-f',
      'lavfi',
      '-i',
      'color=size=96x64:duration=1:rate=30',
      '-c:v',
      'libvpx',
      '-f',
      'webm',
      'pipe:1',
    ]);
    const editing = {
      width: 96,
      height: 64,
      sourceDuration: 2,
      automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] },
      captions: [],
      static_media: 'data:video/webm;base64,' + clip.toString('base64'),
    };
    const html = readFileSync(new URL('timeline-preview.html', renderer), 'utf8')
      .replace('__EDITING__', JSON.stringify(editing))
      .replace('__DURATION__', '30')
      .replace('__PREFIX__', '/');
    await page.route('**/*', (route) => {
      const name = new URL(route.request().url()).pathname;
      if (name === '/')
        return route.fulfill({ contentType: 'text/html', body: '<iframe src="/preview"></iframe>' });
      if (name === '/preview') return route.fulfill({ contentType: 'text/html', body: html });
      if (['/automation.js', '/caption-layer.js', '/editing.js', '/time-values.js'].includes(name)) {
        return route.fulfill({
          contentType: 'text/javascript',
          body: readFileSync(new URL('runtime' + name, renderer)),
        });
      }
      return route.abort();
    });
    await page.goto('http://127.0.0.1/');
    await page.evaluate(() => {
      window.states = [];
      window.addEventListener('message', (event) => {
        if (event.data.type === 'likeai-preview-state') window.states.push(event.data);
      });
      window.command = (action, frame) =>
        frames[0].postMessage({ type: 'likeai-preview-command', action, frame }, location.origin);
      window.command('connect');
    });
    await page.waitForFunction(() => states.length > 0);
    assert.equal(await page.evaluate(() => states[0].mediaReady), false);
    await page.waitForFunction(() => states.at(-1).mediaReady);
    await page.evaluate(() => {
      states.length = 0;
      command('play');
    });
    await page.waitForFunction(() => states.some((state) => state.playing));
    await page.waitForFunction(() => states.at(-1).frame === 29 && !states.at(-1).playing);
    const frames = await page.evaluate(() => [...new Set(states.map((state) => state.frame))]);
    assert.ok(frames.length >= 12, '30 fps 视频的播放头应跟随实际呈现帧，不能只收到稀疏的 timeupdate 回报');
    assert.equal(frames.at(-1), 29);
    await page.evaluate(() => command('seek', 12));
    await page.waitForFunction(() => states.some((state) => state.target === 12));
    assert.equal(await page.evaluate(() => states.find((state) => state.target === 12).mediaReady), false);
    await page.waitForFunction(() => states.at(-1).frame === 12 && states.at(-1).mediaReady);
    await page.evaluate(() => {
      states.length = 0;
      frames[0].postMessage(
        { type: 'likeai-preview-command', action: 'loop', frame: 3, endFrame: 15 },
        location.origin
      );
    });
    await page.waitForFunction(
      () => states.filter((state) => state.target === 3).length >= 2 && states.some((state) => state.playing)
    );
    assert.ok(
      await page.evaluate(() =>
        states.every((state) => !state.looping || !state.mediaReady || state.frame < 15)
      )
    );
    await page.evaluate(() => command('pause'));
    await page.waitForFunction(() => !states.at(-1).playing && states.at(-1).target === null);
    const paused = await page.evaluate(() => states.at(-1).frame);
    await page.waitForTimeout(180);
    assert.equal(await page.evaluate(() => states.at(-1).frame), paused, '暂停后不得继续推进播放头');
    await page.evaluate(() => command('seek', 23));
    await page.waitForFunction(() => states.at(-1).frame === 23 && states.at(-1).mediaReady);
    await page.evaluate(() =>
      frames[0].postMessage(
        {
          type: 'likeai-preview-command',
          action: 'captions',
          version: 1,
          enabled: true,
          captions: [{ id: 'fast', start: 1.51, end: 1.56, text: '快' }],
          style: {},
        },
        location.origin
      )
    );
    await page.waitForFunction(() => states.at(-1)?.captionVersion === 1);
    assert.equal(
      await page.evaluate(() => frames[0].document.querySelector('#caption').hidden),
      false,
      '变速后按原片时间定位字幕'
    );
    const update = async (version, patch) => {
      await page.evaluate(
        ({ version, patch }) =>
          frames[0].postMessage(
            {
              type: 'likeai-preview-command',
              action: 'captions',
              version,
              enabled: true,
              captions: [{ id: 'fast', start: 1.51, end: 1.56, text: '快' }],
              style: { font_size: 18, outline_width: 1, y: 95 },
              ...patch,
            },
            location.origin
          ),
        { version, patch }
      );
      await page.waitForFunction(
        (version) => Math.max(states.at(-1)?.captionVersion, states.at(-1)?.captionError) === version,
        version
      );
    };
    const visible = () =>
      page.evaluate(() =>
        [...frames[0].document.querySelector('#caption-stage').children]
          .filter((layer) => !layer.hidden)
          .map((layer) => [layer.textContent, parseInt(layer.style.top)])
      );
    const translation = {
      id: 'en',
      language: 'en',
      label: '英文',
      enabled: true,
      captions: [{ id: 'fast', start: 1.52, end: 1.6, text: 'Go' }],
    };
    await update(2, { caption_tracks: [translation] });
    const both = await visible();
    assert.deepEqual(
      both.map(([text]) => text),
      ['快', 'Go']
    );
    assert.ok(both[0][1] > both[1][1]);
    await update(3, { caption_tracks: [{ ...translation, enabled: 'on' }] });
    assert.equal(await page.evaluate(() => states.at(-1).captionError), 3);
    assert.deepEqual(await visible(), both, '无效轨道不能清掉上一版已确认画面');
    await update(4, { caption_primary_enabled: false, caption_tracks: [translation] });
    const single = await visible();
    assert.deepEqual(
      single.map(([text]) => text),
      ['Go']
    );
    assert.ok(Math.abs(single[0][1] - both[0][1]) <= 1, '关闭主轨后仅保留底行，允许整数像素取整');
    await update(5, { enabled: false, caption_tracks: [translation] });
    assert.deepEqual(await visible(), []);
    await update(6, {});
    assert.deepEqual(await visible(), [['快', single[0][1]]]);
    assert.equal(
      await page.evaluate(() => frames[0].document.querySelector('#caption-stage').childElementCount),
      1
    );
    await update(7, {
      style: { font_size: 60, background: true, x: 5, y: 5 },
      captions: [{ id: 'long', start: 0, end: 2, text: '早安，湖畔\n下一站出发' }],
      caption_tracks: [
        {
          ...translation,
          captions: [{ id: 'wide', start: 0, end: 2, text: 'Wednesday, we will walk west until morning.' }],
        },
      ],
    });
    const readBoxes = () =>
      page.evaluate(() => {
        const stage = frames[0].document.querySelector('#caption-stage');
        const bounds = stage.getBoundingClientRect();
        return [...stage.children].map((layer) => {
          const { left, top, right, bottom } = layer.getBoundingClientRect();
          return {
            left: (left - bounds.left) / bounds.width,
            right: (right - bounds.left) / bounds.width,
            top: (top - bounds.top) / bounds.height,
            bottom: (bottom - bounds.top) / bounds.height,
          };
        });
      });
    const assertSafe = (boxes, count) => {
      assert.equal(boxes.length, count);
      for (const [index, box] of boxes.entries()) {
        assert.ok(box.left >= 0.06 && box.right <= 0.94, JSON.stringify(box));
        assert.ok(box.top >= 0.04 && box.bottom <= 0.96, JSON.stringify(box));
        if (index) assert.ok(box.bottom <= boxes[index - 1].top, '缩小画幅后多轨长文与底色不能相互遮挡');
      }
    };
    assertSafe(await readBoxes(), 2);
    await update(8, {
      style: { font_size: 48, background: true, outline_width: 4, y: 95 },
      caption_tracks: ['en', 'fr', 'ja', 'es'].map((language) => ({
        ...translation,
        id: language,
        language,
        captions: [{ id: 'fast', start: 1.52, end: 1.6, text: language }],
      })),
    });
    assert.deepEqual(
      (await visible()).map(([text]) => text),
      ['快', 'en', 'fr', 'ja', 'es']
    );
    assertSafe(await readBoxes(), 5);
    await update(9, {
      style: { font_size: 48, background: true },
      captions: [{ id: 'long', start: 0, end: 2, text: '中'.repeat(2000) }],
      caption_tracks: [
        { ...translation, captions: [{ id: 'lines', start: 0, end: 2, text: '译\n'.repeat(89) + '文' }] },
      ],
    });
    assertSafe(await readBoxes(), 2);
    assert.deepEqual(
      (await visible()).map(([text]) => text.replaceAll('\n', '').length),
      [2000, 90]
    );
    await page.waitForTimeout(520);
    assert.equal(await page.evaluate(() => states.at(-1).frame), 23);
    await page.evaluate(() => {
      frames[0].document.querySelector('video').src = '/missing.webm';
    });
    await page.waitForFunction(() => states.at(-1).error);
    assert.equal(await page.evaluate(() => states.at(-1).mediaReady), false);
  });
}

test('真实 MLT 流按同版缓冲定位，核对切点两侧、末帧、同步短音和导出', { timeout: 60000 }, async (context) => {
  let browser;
  try {
    mltRuntime();
    browser = await chromium.launch({ headless: true });
  } catch (error) {
    if (process.env.LIKEAI_REQUIRE_MEDIA_TESTS === '1') throw error;
    return context.skip('需要本机 MLT 和 Chromium');
  }
  context.after(() => browser.close());
  const { mkdtempSync, realpathSync, rmSync, writeFileSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(realpathSync(tmpdir()), 'timeline-clock-'));
  const source = join(dir, 'source.mp4'),
    output = join(dir, 'output.mp4');
  const ffmpeg = process.env.LIKEAI_FFMPEG || 'ffmpeg';
  const controller = new AbortController();
  let preview;
  context.after(async () => {
    controller.abort();
    try {
      await preview;
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
  // 顶部十个黑白块以二进制写入原片帧号，下面每秒一次闪光，与 60 毫秒短音同时开始。
  const bits = Array.from(
    { length: 10 },
    (_, i) => 'drawbox=x=' + i * 32 + ':y=0:w=32:h=64:color=white:t=fill:enable=bitand(n\\,' + (1 << i) + ')'
  );
  execFileSync(ffmpeg, [
    '-v',
    'error',
    '-f',
    'lavfi',
    '-i',
    'color=black:s=320x180:r=30:d=30',
    '-f',
    'lavfi',
    '-i',
    'aevalsrc=0.6*sin(2*PI*660*t)*lt(mod(t\\,1)\\,0.06):s=48000:d=30',
    '-vf',
    [...bits, 'drawbox=x=0:y=80:w=320:h=90:color=white:t=fill:enable=eq(mod(n\\,30)\\,0)'].join(','),
    '-pix_fmt',
    'yuv420p',
    '-c:v',
    'libx264',
    '-c:a',
    'aac',
    '-ac',
    '2',
    source,
  ]);
  const clip = { track: 'v1', asset: 'main', volume_db: 0, fade_in: 0, fade_out: 0 };
  const job = {
    timeline: {
      ...emptyTimeline(),
      width: 320,
      height: 180,
      clips: [
        { ...clip, id: 'one', in: 0, start: 0, duration: 420 },
        { ...clip, id: 'two', in: 480, start: 420, duration: 420 },
      ],
    },
    assets: { main: { kind: 'video', path: source, has_audio: true, duration: 30 } },
    output: { path: output },
  };
  const options = { workDir: join(dir, 'mlt'), signal: controller.signal, cacheBase: false, emit: () => {} };
  await runTimeline(job, { ...options, preview: false });
  const opened = Promise.withResolvers();
  const initialEditing = normalizeEditing({
    captions: [{ start: 0, end: 0.5, text: '不显示' }],
    caption_primary_enabled: false,
    caption_tracks: [
      {
        id: 'en',
        language: 'en',
        label: '英文',
        enabled: true,
        captions: [{ id: 'start', start: 0, end: 0.5, text: 'Go $& <b>' }],
      },
    ],
    caption_style: { font_size: 24 },
  });
  preview = runTimeline(
    { ...job, editing: initialEditing, subtitles: true },
    {
      ...options,
      preview: true,
      emit: (type, value) => {
        if (type === 'preview') opened.resolve(value.url);
      },
    }
  );
  const url = await Promise.race([opened.promise, preview]);
  const stream = join(dir, 'preview.mp4');
  const response = await fetch(url + 'stream?frame=419');
  assert.ok(response.ok);
  writeFileSync(stream, Buffer.from(await response.arrayBuffer()));
  for (const [file, start, total] of [
    [source, 0, 900],
    [output, 0, 840],
    [stream, 419, 421],
  ]) {
    const decode = (args) =>
      execFileSync(ffmpeg, ['-v', 'error', '-i', file, ...args, 'pipe:1'], { maxBuffer: 5000000 });
    const frames = decode([
      '-vf',
      'scale=10:2:flags=neighbor',
      '-fps_mode',
      'passthrough',
      '-pix_fmt',
      'gray',
      '-f',
      'rawvideo',
    ]);
    const audio = decode(['-ac', '1', '-ar', '48000', '-f', 's16le']);
    assert.equal(frames.length, total * 20);
    const flashes = [],
      beeps = [];
    for (let i = 0; i < total; i++) {
      const id = [...frames.subarray(i * 20, i * 20 + 10)].reduce(
        (n, value, bit) => n + (value > 128 ? 1 << bit : 0),
        0
      );
      assert.equal(id, start + i + (file !== source && start + i >= 420 ? 60 : 0));
      if (frames[i * 20 + 10] > 128) flashes.push(i * 1600);
    }
    let last = -48000;
    for (let i = 0; i < audio.length / 2; i++) {
      if (Math.abs(audio.readInt16LE(i * 2)) <= 3000) continue;
      if (i - last > 5000) beeps.push(i);
      last = i;
    }
    assert.equal(flashes.length, Math.floor(total / 30));
    assert.equal(beeps.length, flashes.length);
    for (const [i, frame] of flashes.entries())
      assert.ok(Math.abs(beeps[i] - frame) <= 480, '同步标记偏差超过 10 毫秒');
  }

  const page = await browser.newPage();
  page.setDefaultTimeout(6500);
  const requests = [];
  page.on('request', (request) => {
    if (request.url().includes('stream?frame=')) requests.push(request.url());
  });
  await page.goto(url + '?hostControls=1');
  await page.evaluate(() => {
    window.states = [];
    window.onmessage = (event) => {
      if (event.data.type === 'likeai-preview-state') states.push(event.data);
    };
    window.send = (action, frame, seekId) =>
      postMessage({ type: 'likeai-preview-command', action, frame, seekId }, location.origin);
    window.sample = () => {
      const video = document.querySelector('video'),
        canvas = document.createElement('canvas');
      canvas.width = 320;
      canvas.height = 180;
      const context = canvas.getContext('2d');
      context.drawImage(video, 0, 0, 320, 180);
      return Array.from({ length: 10 }, (_, i) => context.getImageData(i * 32 + 15, 30, 1, 1).data[0]).reduce(
        (n, value, bit) => n + (value > 128 ? 1 << bit : 0),
        0
      );
    };
    send('connect');
  });
  async function landed(frame) {
    await page.waitForFunction(
      (expected) => states.at(-1)?.mediaReady && states.at(-1).frame === expected,
      frame
    );
    assert.equal(await page.evaluate(() => sample()), frame + (frame >= 420 ? 60 : 0));
  }
  await landed(0);
  assert.equal(await page.locator('#caption-stage').innerText(), 'Go $& <b>');
  await page.waitForFunction(() => document.querySelector('video').buffered.end(0) > 0.5);
  for (const [frame, step] of [
    [1, 1],
    [2, 1],
    [3, 1],
    [2, -1],
  ]) {
    await page.evaluate((step) => send('step', step), step);
    await landed(frame);
  }
  assert.equal(requests.length, 1, '连续逐帧应命中缓冲');
  await page.evaluate(() => {
    send('scrub', 10);
    send('seek', 10);
  });
  await landed(10);
  await page.evaluate(() => {
    for (let frame = 110; frame <= 390; frame++) send('scrub', frame);
  });
  await page.waitForFunction(() => states.at(-1).target === 390);
  assert.equal(await page.evaluate(() => states.at(-1).mediaReady), false);
  assert.equal(requests.length, 1);
  await page.evaluate(() => {
    send('seek', 419, 1);
    send('play');
    send('pause');
  });
  await landed(419);
  assert.equal(await page.evaluate(() => states.at(-1).playing), false);
  assert.equal(requests.length, 2, '定位中播放或暂停不得重复开流');
  await page.evaluate(() => send('step', 1, 2));
  await landed(420);
  await page.waitForFunction(() => document.querySelector('video').buffered.end(0) > 0.5);
  await page.evaluate(() => {
    window.stream = document.querySelector('video');
    window.patch = (version, text, enabled = true, color = '#ff0000') =>
      postMessage(
        {
          type: 'likeai-preview-command',
          action: 'captions',
          version,
          enabled,
          captions: [{ id: 'one', text, start: 14, end: 15 }],
          style: { color },
        },
        location.origin
      );
    patch(1, '切点后');
  });
  await page.waitForFunction(() => states.at(-1).captionVersion === 1);
  assert.equal(await page.locator('#caption').textContent(), '切点后');
  assert.equal(
    await page.evaluate(
      () => stream.paused && stream === document.querySelector('video') && sample() === 480
    ),
    true
  );
  await page.evaluate(() => {
    patch(2, '新版', true, '#0000ff');
    patch(1, '旧版');
  });
  await page.waitForFunction(() => states.at(-1).captionVersion === 2);
  assert.deepEqual(
    await page.locator('#caption').evaluate((layer) => [layer.textContent, layer.style.color]),
    ['新版', 'rgb(0, 0, 255)']
  );
  await page.evaluate(() => {
    states.length = 0;
    postMessage(
      { type: 'likeai-preview-command', action: 'loop', frame: 420, endFrame: 428, seekId: 3 },
      location.origin
    );
  });
  await page.waitForFunction(() => states.at(-1)?.playing && states.at(-1).frame > 420);
  await page.evaluate(() => patch(3, '隐藏', false));
  await page.waitForFunction(() => states.at(-1).captionVersion === 3 && states.at(-1).playing);
  assert.equal(await page.locator('#caption').isHidden(), true);
  await page.evaluate(() => patch(4, '播放中修改'));
  await page.waitForFunction(() => states.at(-1).captionVersion === 4 && states.at(-1).playing);
  await page.waitForFunction(
    () => states.filter((row, i) => row.frame === 420 && states[i - 1]?.frame > 420).length >= 3
  );
  assert.equal(
    await page.evaluate(() =>
      states.every((row) => !row.mediaReady || (row.frame >= 420 && row.frame < 428))
    ),
    true
  );
  assert.equal(await page.evaluate(() => stream === document.querySelector('video')), true);
  assert.equal(requests.length, 2, '同一非零流首帧的循环及改字幕不能重启 MLT');
  await page.evaluate(() => {
    send('pause');
    patch(5, '非法样式', true, 'bad');
  });
  await page.waitForFunction(() => states.at(-1).captionError && !states.at(-1).mediaReady);
  assert.equal(await page.locator('#caption').textContent(), '播放中修改');
  await page.evaluate(() => patch(6, '恢复'));
  await page.waitForFunction(() => states.at(-1).captionVersion === 6 && states.at(-1).mediaReady);
  // 两轨各有一段独显时间。逐帧对比预览和实际烧录结果，避开样片原有的帧号区。
  const caption = { id: 'mark', start: 421 / 30, end: 426 / 30, text: '同步' };
  const translation = {
    id: 'en',
    language: 'en',
    label: '英文',
    enabled: true,
    captions: [{ id: 'mark', start: 423 / 30, end: 428 / 30, text: 'Sync' }],
  };
  const style = { x: 50, y: 70, font_size: 30, color: '#ffffff', outline_width: 0 };
  const burned = join(dir, 'burned.mp4');
  await runTimeline(
    {
      ...job,
      subtitles: true,
      editing: normalizeEditing({ captions: [caption], caption_tracks: [translation], caption_style: style }),
      output: { path: burned },
    },
    { ...options, workDir: join(dir, 'burn') }
  );
  await page.evaluate(
    ({ caption, style, translation }) =>
      postMessage(
        {
          type: 'likeai-preview-command',
          action: 'captions',
          version: 7,
          enabled: true,
          captions: [caption],
          caption_tracks: [translation],
          style,
        },
        location.origin
      ),
    { caption, style, translation }
  );
  await page.waitForFunction(() => states.at(-1).captionVersion === 7 && states.at(-1).mediaReady);
  const pixels = execFileSync(ffmpeg, [
    '-v',
    'error',
    '-i',
    burned,
    '-vf',
    'trim=start_frame=421:end_frame=429,crop=130:88:94:64',
    '-fps_mode',
    'passthrough',
    '-pix_fmt',
    'gray',
    '-f',
    'rawvideo',
    'pipe:1',
  ]);
  const size = 130 * 88;
  assert.equal(pixels.length, 8 * size);
  for (let i = 0; i < 8; i++) {
    const frame = 421 + i;
    await page.evaluate((frame) => send('seek', frame), frame);
    await landed(frame);
    const split = i * size + 130 * 40;
    const lower = pixels.subarray(split, (i + 1) * size).some((value) => value > 160);
    const upper = pixels.subarray(i * size, split).some((value) => value > 160);
    assert.deepEqual([lower, upper], [frame < 426, frame >= 423 && frame < 428], '烧录字幕帧 ' + frame);
    const layers = page.locator('#caption-stage > div');
    assert.equal(await layers.nth(0).isVisible(), lower, '预览主字幕帧 ' + frame);
    assert.equal(await layers.nth(1).isVisible(), upper, '预览副字幕帧 ' + frame);
  }
  await page.evaluate(() => {
    send('seek', 42, 3);
    send('seek', 325, 4);
    send('seek', 839, 5);
    send('seek', 0, 4);
  });
  await landed(839);
  await page.waitForTimeout(180);
  assert.equal(await page.evaluate(() => sample()), 899);
  await page.evaluate(() => send('seek', 0, 6));
  await landed(0);
  await page.evaluate(() => {
    const video = document.querySelector('video');
    video.play = () => Promise.reject(new DOMException('需要手势', 'NotAllowedError'));
    send('play');
  });
  await page.getByRole('button', { name: '点击播放' }).waitFor();
  await page.waitForFunction(() => !states.at(-1).playing && !states.at(-1).mediaReady);
  await page.evaluate(() => {
    delete document.querySelector('video').play;
  });
  await page.getByRole('button', { name: '点击播放' }).click();
  await page.waitForFunction(() => states.at(-1).playing && states.at(-1).frame >= 4);
  await page.evaluate(() => {
    send('pause');
    send('seek', 0, 7);
  });
  await landed(0);
  await page.evaluate(() => {
    HTMLVideoElement.prototype.requestVideoFrameCallback = () => 0;
    send('play');
  });
  await page.waitForFunction(() => states.at(-1).error.includes('停滞'));
  assert.deepEqual(
    await page.evaluate(() => [
      states.at(-1).frame,
      states.at(-1).mediaReady,
      document.querySelector('video').paused,
    ]),
    [0, false, true]
  );
});
