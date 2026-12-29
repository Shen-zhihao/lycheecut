// 用合成实录核对审片副本的原片帧、取消和确认，不打开用户工程。
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';
import { emptyTimeline } from '../src/domain/timeline/index.ts';
import { transcriptSource } from '../src/domain/multitrack/index.ts';
import { semanticWords } from '../src/domain/semanticEdit/index.ts';

const hooks = registerHooks({
  resolve(name, context, next) {
    if (!name.startsWith('@/')) return next(name, context);
    return next(new URL('../src/' + name.slice(2) + '/index.ts', import.meta.url).href, context);
  },
});
const { replanSemantic, scriptProposal } =
  await import('../src/pages/smartEdit/lib/wholeEdit/script.ts').finally(() => hooks.deregister());

function fixture() {
  const timeline = emptyTimeline();
  timeline.clips.push({
    id: 'voice',
    asset: 'main',
    track: 'v1',
    start: 0,
    in: 0,
    duration: 300,
    fade_in: 0,
    fade_out: 0,
    volume_db: 0,
  });
  const assets = { main: { kind: 'video', has_audio: true, duration: 10 } };
  timeline.transcriptSource = transcriptSource(timeline, assets);
  const captions = [
    { id: 'a', start: 1, end: 2.4, text: '嗯今天出发' },
    { id: 'b', start: 3, end: 4.4, text: '呃记得带伞' },
    { id: 'c', start: 5, end: 6.4, text: '今天今天下雨' },
    { id: 'd', start: 7, end: 8, text: '不要付三万元' },
    { id: 'e', start: 8.5, end: 9.5, text: '顺便说一句明天放晴' },
  ];
  const speech = {
    captions,
    skipped: 0,
    unverified: [],
    silence: [],
    words: [
      [1, 1.4, '嗯'],
      [1.7, 2.4, '今天出发'],
      [3, 3.4, '呃'],
      [3.7, 4.4, '记得带伞'],
      [5, 5.4, '今天'],
      [5.7, 6, '今天'],
      [6, 6.4, '下雨'],
      [7, 7.5, '不要付'],
      [7.5, 8, '三万元'],
      [8.5, 9.5, '顺便说一句明天放晴'],
    ].map(([start, end, text]) => ({ start, end, text, level: 'token' })),
    // 低能量区间单位为秒。第二处只有左侧证据，其他两处都需向词外移动两帧。
    quietEdges: [
      [26, 30],
      [42, 46],
      [86, 90],
      [146, 150],
      [162, 166],
    ].map(([start, end]) => ({
      start: start / 30,
      end: end / 30,
    })),
  };
  return {
    timeline,
    assets,
    editing: normalizeEditing({ captions }),
    speech,
    subtitles: true,
    sourceDuration: 10,
    transcript: '保留原稿',
    editorRevision: 'original',
    paramsText: '{}',
    aiSource: undefined,
  };
}

test('取消前一刀再勾回，后一刀仍用复核过的原片帧，不能退回词边界或重排编号', () => {
  const app = fixture();
  const before = structuredClone(app);
  const report = {
    sourceFrames: 300,
    semanticCaptions: app.editing.captions,
    semanticWords: semanticWords(app.speech, app.editing.captions),
    semanticProposals: [
      { index: 0, reason: 'filler', wordIds: ['w1'], start: 28, end: 44, outputFrame: 28, text: '嗯' },
      {
        index: 2,
        reason: 'repetition',
        wordIds: ['w5'],
        start: 148,
        end: 164,
        outputFrame: 132,
        text: '今天',
      },
    ],
    localCleanup: {
      ranges: new Map([
        [0, { start: 28, end: 44 }],
        [2, { start: 148, end: 164 }],
      ]),
    },
  };
  const last = replanSemantic(app, report, [2]);
  assert.deepEqual(
    last.cuts.map(({ start, end, outputFrame }) => [start, end, outputFrame]),
    [[148, 164, 148]]
  );
  assert.equal(last.frames, 284);
  assert.equal(last.plan.editing.captions[0].text, '嗯今天出发');
  const both = replanSemantic(app, report, [0, 2]);
  assert.deepEqual(both.cuts, report.semanticProposals);
  assert.equal(both.frames, 268);
  report.localCleanup.ranges.delete(2);
  assert.throws(() => replanSemantic(app, report, [2]), /切点|边界/);
  assert.deepEqual(app, before);
});

test('原有 MCP cut_words 没有本地试剪证据表时仍按已指定的词重算', () => {
  const app = fixture();
  delete app.speech.quietEdges;
  const transcriptId = crypto.randomUUID();
  const report = scriptProposal(
    app,
    crypto.randomUUID(),
    [{ startFrame: 0, endFrame: 300, sourceStartFrame: 0 }],
    [{ type: 'cut_words', transcriptId, wordIds: ['w1'], reason: 'filler' }],
    app.speech,
    app.editing.captions,
    transcriptId
  );
  assert.equal(report.frames, 288);
  assert.deepEqual(replanSemantic(app, report, [0]).cuts, report.semanticCuts);
});

// 只模拟桌面 IPC、媒体就绪和异步识别。面板、确认框、勾选、时间线及撤销栈均运行真实代码。
async function mountReview() {
  window.__TAURI__ = {
    core: {
      invoke: async (name, args) => {
        window.calls.push([name, args]);
        if (name !== 'check_editor_revision') throw Error('本地试剪不应调用其他服务');
      },
    },
  };
  const { createElement, useState, createRoot } = await import('/desktop-review.js');
  const { default: ConfirmProvider } = await import('/src/components/Confirm/index.tsx');
  const { default: WholeEdit } = await import('/src/pages/smartEdit/components/WholeEdit/index.tsx');
  const { useWholeEdit } = await import('/src/pages/smartEdit/hooks/useWholeEdit.ts');
  const { useMultitrackHistory } = await import('/src/pages/smartEdit/hooks/useMultitrackHistory.ts');
  await import('/src/styles/tokens.css');
  await import('/src/styles/base.css');
  await import('/src/pages/smartEdit/components/TranscriptPanel/style.css');
  await import('/src/pages/smartEdit/studio.css');
  const root = createRoot(document.getElementById('root'));
  let key = 0;
  function Panel({ source }) {
    const [project, setProject] = useState(source);
    const [plan, preview] = useState();
    const patch = (changes) => setProject((old) => ({ ...old, ...changes }));
    const app = {
      ...project,
      page: 'edit',
      timelineActive: true,
      timelineBook: { activeId: 'main', tabs: [{}] },
      editorProject: {
        id: 'project',
        revision: 'r1',
        workspaceId: 'workspace',
        generation: 1,
        confirmCandidate: (id) => window.accepted.push(id),
      },
      activeTask: 'preview',
      renderMode: 'preview',
      canTranscribe: true,
      timeMap: { toOutput: (second) => second },
      analyzeSpeech: (...args) =>
        new Promise((resolve) => {
          window.analysis = { args, resolve };
        }),
      cancelTranscription: () => {
        window.cancelled = true;
      },
      setNotice() {},
    };
    for (const name of [
      'Timeline',
      'Editing',
      'Subtitles',
      'Assets',
      'Transcript',
      'ParamsText',
      'AiSource',
    ]) {
      app['set' + name] = (value) => patch({ [name[0].toLowerCase() + name.slice(1)]: value });
    }
    const playback = {
      state: { ready: true },
      mediaReady: !project.loading,
      url: 'preview',
      command() {},
      seek(frame) {
        window.frame = frame;
      },
      manualAction: { current: 0 },
      loop: (...range) => {
        window.loop = range;
      },
    };
    const history = useMultitrackHistory(app, playback, false, Boolean(plan));
    const editor = useWholeEdit(app, playback, plan, preview, false, () => {});
    Object.assign(window, {
      editor,
      project,
      patch,
      plan,
      preview,
      undo: history.undo,
      undoCount: history.undoCount,
    });
    return createElement(WholeEdit, { key: editor.result?.id, app, editor, busy: false });
  }
  window.openReview = (source) => {
    window.calls = [];
    window.accepted = [];
    window.cancelled = false;
    window.analysis = undefined;
    root.render(createElement(ConfirmProvider, { key: ++key }, createElement(Panel, { source })));
  };
}

test('桌面审片在隔离副本中试剪，保留未核实的原声', async (context) => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const browsers = join(root, '../runtime/toolchain/browsers');
  const previous = process.env.PLAYWRIGHT_BROWSERS_PATH;
  const work = mkdtempSync(join(tmpdir(), 'desktop-speech-cleanup-'));
  let server, browser;
  try {
    if (existsSync(browsers)) process.env.PLAYWRIGHT_BROWSERS_PATH ??= browsers;
    const { chromium } = await import('playwright');
    if (
      !existsSync(chromium.executablePath()) &&
      !existsSync(process.env.PLAYWRIGHT_BROWSERS_PATH ?? '') &&
      process.env.LIKEAI_REQUIRE_MEDIA_TESTS !== '1'
    )
      return context.skip('需要本机 Chromium');
    browser = await chromium.launch({
      headless: true,
      env: { ...process.env, HOME: work, TMPDIR: work, XDG_CACHE_HOME: work },
    });
    server = await createServer({
      root,
      configFile: false,
      envFile: false,
      publicDir: false,
      cacheDir: join(work, 'vite'),
      resolve: { alias: { '@': join(root, 'src') } },
      esbuild: { jsx: 'automatic' },
      optimizeDeps: {
        noDiscovery: true,
        include: [
          'react',
          'react-dom/client',
          'react-dom',
          'react/jsx-runtime',
          'react/jsx-dev-runtime',
          'react-day-picker',
        ],
      },
      server: { host: '127.0.0.1', port: 0, hmr: false, watch: null },
      plugins: [
        {
          name: 'desktop-review',
          resolveId(name) {
            if (name === '/desktop-review.js') return name;
          },
          load(name) {
            if (name === '/desktop-review.js')
              return "export {createElement,useState} from 'react';export {createRoot} from 'react-dom/client';";
          },
        },
      ],
    });
    await server.listen();
    const origin = 'http://127.0.0.1:' + server.httpServer.address().port;
    const page = await browser.newPage({ viewport: { width: 380, height: 720 } });
    page.setDefaultTimeout(4000);
    const errors = [];
    page.on('pageerror', (error) => errors.push(error.message));
    await page.route('**/*', (route) => {
      const url = new URL(route.request().url());
      if (url.origin !== origin) return route.abort();
      if (url.pathname !== '/') return route.continue();
      return route.fulfill({
        contentType: 'text/html',
        body: '<!doctype html><meta charset="utf-8"><div class="standalone-content"><div class="studio-editor editor-workbench"><div class="workbench-library"><div id="root" class="workbench-scroll" style="width:260px"></div></div></div></div>',
      });
    });
    await page.goto(origin);
    await page.evaluate(mountReview);
    const button = (name) => page.getByRole('button', { name, exact: true });
    const trial = button('本地语义试剪');
    const apply = button('应用所选语义剪辑');
    const open = async (source) => {
      await page.evaluate((value) => window.openReview(value), source);
      await button('开始自动剪辑').waitFor();
      assert.equal(await trial.count(), 1, '停顿压缩之外应有单独的本地语义试剪入口');
    };
    const original = fixture();
    await open(original);
    await context.test('不把单边证据、否定金额和题外话列入删除，逐处勾选可恢复原片', async () => {
      await trial.click();
      await apply.waitFor();
      const panel = page.locator('.whole-review');
      assert.doesNotMatch(await panel.innerText(), /外部提出/);
      assert.match(await panel.innerText(), /保留.*(低能量|声学|原声边界)/);
      assert.match(await panel.innerText(), /题外话/);
      assert.match(await panel.innerText(), /否定/);
      assert.deepEqual(
        await page.evaluate(() =>
          window.editor.result.semanticCuts.map(({ text, start, end }) => [text, start, end])
        ),
        [
          ['嗯', 28, 44],
          ['今天', 148, 164],
        ]
      );
      assert.deepEqual(await page.evaluate(() => window.plan.editing.captions.map((line) => line.text)), [
        '今天出发',
        '呃记得带伞',
        '今天下雨',
        '不要付三万元',
        '顺便说一句明天放晴',
      ]);
      assert.deepEqual(await page.evaluate(() => window.project), original);
      const second = panel.getByRole('checkbox', { name: '采用第 2 处语义剪辑' });
      assert.equal(await second.count(), 1, '跳过不安全的剪点后，列表编号应与可勾选数量一致');
      assert.equal(await panel.evaluate((node) => node.scrollWidth <= node.clientWidth), true);
      const rows = panel.locator('.transcript-line');
      await button('循环候选').first().click();
      assert.deepEqual(await page.evaluate(() => window.loop), [10, 46]);
      await button('对照原片').click();
      assert.ok(await apply.isDisabled());
      await rows.last().getByRole('button', { name: '循环原片' }).click();
      assert.deepEqual(await page.evaluate(() => window.loop), [130, 182]);
      await button('试听候选').click();
      const checks = panel.getByRole('checkbox');
      assert.equal(await checks.count(), 2);
      await checks.last().uncheck();
      await rows.last().getByText('今天', { exact: true }).click();
      assert.equal(
        await page.evaluate(() => window.frame),
        114,
        '保留位置要扣除前刀的 16 帧，再提前 18 帧试听'
      );
      await checks.last().check();
      await checks.first().uncheck();
      assert.equal(await page.evaluate(() => window.editor.result.frames), 284);
      await checks.last().uncheck();
      assert.equal(await page.evaluate(() => window.plan), undefined);
      assert.equal(await apply.isDisabled(), true);
      await checks.last().check();
      await button('重新选择').click();
      await trial.waitFor();
      assert.deepEqual(
        await page.evaluate(() => [window.project, window.undoCount, window.accepted, window.calls]),
        [original, 0, [], []]
      );
    });
    await context.test('缺少声学证据时只提示保留，普通静音不能补作切口', async () => {
      const source = fixture();
      source.speech.silence = source.speech.quietEdges;
      delete source.speech.quietEdges;
      await open(source);
      await trial.click();
      assert.match(await page.getByRole('alert').innerText(), /保留.*(低能量|声学|原声边界)/);
      assert.deepEqual(await page.evaluate(() => [window.editor.result, window.plan, window.project]), [
        undefined,
        undefined,
        source,
      ]);
    });
    await context.test('即使两端都有低能量，含否定和金额的表达也不能误删或生成空候选', async () => {
      const source = fixture();
      const caption = { ...source.editing.captions[0], text: '嗯不要付三万元' };
      source.editing.captions = [caption];
      source.speech.captions = [caption];
      source.speech.words = source.speech.words.slice(0, 2);
      source.speech.words[1].text = '不要付三万元';
      await open(source);
      await trial.click();
      assert.match(await page.getByRole('alert').innerText(), /否定.*保留/);
      assert.deepEqual(await page.evaluate(() => [window.editor.result, window.plan, window.project]), [
        undefined,
        undefined,
        source,
      ]);
    });
    await context.test('取消本地识别后迟到的成功结果不能生成候选', async () => {
      const source = fixture();
      delete source.speech;
      await open(source);
      await trial.click();
      await button('取消精剪').click();
      await page.evaluate((speech) => window.analysis.resolve(speech), original.speech);
      await trial.waitFor();
      assert.deepEqual(await page.evaluate(() => [window.cancelled, window.editor.result, window.project]), [
        true,
        undefined,
        source,
      ]);
    });
    await context.test('主轨指纹、复核时码不匹配或有配乐时不生成副本', async () => {
      for (const change of [
        (source) => {
          source.timeline.transcriptSource = 'stale';
        },
        (source) => {
          source.editing.captions[0].start = 0.5;
        },
        (source) => {
          source.sourceDuration = 7;
        },
        (source) => {
          source.timeline.tracks[1].locked = true;
        },
        (source) => {
          source.timeline.clips[0].effects = { reverse: true };
        },
        (source) => {
          source.assets.bed = { kind: 'audio', duration: 10 };
          source.timeline.clips.push({ ...source.timeline.clips[0], id: 'bed', track: 'a1', asset: 'bed' });
        },
      ]) {
        const source = fixture();
        change(source);
        await open(source);
        await trial.click();
        await page.waitForFunction(() => window.editor.error || window.editor.result);
        assert.ok(await page.getByRole('alert').count());
        assert.deepEqual(await page.evaluate(() => [window.editor.result, window.plan, window.project]), [
          undefined,
          undefined,
          source,
        ]);
      }
    });
    await context.test('同一素材在主轨连续拆分，仍能按原片时码核对', async () => {
      const source = fixture();
      const first = source.timeline.clips[0];
      first.duration = 90;
      source.timeline.clips.push({ ...first, id: 'second', start: 90, in: 90, duration: 210 });
      await open(source);
      await trial.click();
      await page.waitForFunction(() => window.editor.error || window.editor.result);
      assert.equal(await page.evaluate(() => window.editor.result?.frames), 268);
    });
    await context.test('识别期间出现其他预览，迟到的本地结果不可覆盖它', async () => {
      const source = fixture();
      delete source.speech;
      await open(source);
      await trial.click();
      await page.waitForFunction(() => window.analysis);
      await page.evaluate(() => window.preview({ title: '其他预览' }));
      await page.waitForFunction(() => window.plan?.title);
      await page.evaluate((speech) => window.analysis.resolve(speech), original.speech);
      await page.waitForFunction(() => !window.editor.progress);
      assert.deepEqual(await page.evaluate(() => [window.editor.result?.id, window.plan?.title]), [
        undefined,
        '其他预览',
      ]);
    });
    await context.test('识别期间更新实录，旧实录不能再生成候选', async () => {
      const source = fixture();
      delete source.speech;
      await open(source);
      await trial.click();
      await page.waitForFunction(() => window.analysis);
      const { speech } = fixture();
      speech.quietEdges = [];
      await page.evaluate((speech) => window.patch({ speech }), speech);
      await page.waitForFunction(() => window.project.speech);
      await page.evaluate((speech) => window.analysis.resolve(speech), original.speech);
      await page.waitForFunction(() => !window.editor.progress);
      assert.equal(await page.evaluate(() => window.editor.result?.frames), undefined);
    });
    await context.test('换回原片并未放弃候选，试剪和外部提案均不可覆盖，换实录后不得再确认', async () => {
      await open(original);
      await trial.click();
      await button('对照原片').click();
      const id = await page.evaluate(() => window.editor.result.id);
      await page.evaluate(() => window.editor.startLocalCleanup());
      await assert.rejects(page.evaluate(() => window.editor.propose({ plan: {} }, async () => {})));
      assert.equal(await page.evaluate(() => window.editor.result.id), id);
      await button('试听候选').click();
      await apply.click();
      const changed = fixture().speech;
      changed.words[0].end = 1.55;
      await page.evaluate((speech) => window.patch({ speech }), changed);
      await page.waitForFunction(() => window.project.speech.words[0].end === 1.55);
      await button('确认').click();
      assert.deepEqual(await page.evaluate(() => [window.accepted, window.calls, window.project.editing]), [
        [],
        [],
        original.editing,
      ]);
    });
    await context.test('无字幕时临时识别，待核对区间原样保留，工程变化使待确认候选失效', async () => {
      const source = fixture();
      source.editing.captions = [];
      delete source.speech;
      await open(source);
      await trial.click();
      await page.waitForFunction(() => window.analysis);
      const { speech } = fixture();
      speech.unverified.push({ start: 31, end: 36, reason: 'alignment_unchecked', clipId: 'voice' });
      await page.evaluate((speech) => window.analysis.resolve(speech), speech);
      await apply.waitFor();
      assert.deepEqual(
        await page.evaluate(() => [
          window.analysis.args,
          window.editor.result.semanticCuts.map((cut) => cut.text),
          window.project,
        ]),
        [[false, true], ['今天'], source]
      );
      await apply.click();
      await page.evaluate(() => window.patch({ editorRevision: 'changed' }));
      await page.waitForFunction(() => !window.editor.result);
      await button('确认').click();
      await trial.waitFor();
      assert.deepEqual(
        await page.evaluate(() => [window.accepted, window.calls, window.project.editing.captions]),
        [[], [], []]
      );
    });
    await context.test('取消确认保留预览，确认只应用所选改动一次，可一步撤销', async () => {
      await open(original);
      await trial.click();
      await page.getByRole('checkbox').first().uncheck();
      await apply.click();
      const dialog = page.getByRole('alertdialog');
      assert.match(await dialog.innerText(), /「今天」/);
      assert.doesNotMatch(await dialog.innerText(), /「嗯」/);
      await button('取消').click();
      assert.deepEqual(await page.evaluate(() => [window.project, window.accepted, window.calls]), [
        original,
        [],
        [],
      ]);
      const id = await page.evaluate(() => window.editor.result.id);
      await apply.click();
      await button('确认').click();
      await trial.waitFor();
      assert.deepEqual(await page.evaluate(() => [window.accepted, window.calls, window.undoCount]), [
        [id],
        [['check_editor_revision', { workspaceId: 'workspace', id: 'project', revision: 'r1' }]],
        1,
      ]);
      assert.deepEqual(await page.evaluate(() => window.project.editing.captions.map((line) => line.text)), [
        '嗯今天出发',
        '呃记得带伞',
        '今天下雨',
        '不要付三万元',
        '顺便说一句明天放晴',
      ]);
      assert.equal(await page.evaluate(() => window.project.transcript), '保留原稿');
      await page.evaluate(() => window.undo());
      await page.waitForFunction(() => window.undoCount === 0);
      assert.deepEqual(await page.evaluate(() => window.project), original);
    });
    assert.deepEqual(errors, []);
  } finally {
    if (previous === undefined) delete process.env.PLAYWRIGHT_BROWSERS_PATH;
    else process.env.PLAYWRIGHT_BROWSERS_PATH = previous;
    try {
      await Promise.all([browser?.close(), server?.close()]);
    } finally {
      rmSync(work, { recursive: true, force: true });
    }
  }
});
