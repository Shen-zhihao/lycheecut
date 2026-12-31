// 用实际选区、时间线转换和请求处理器回归整片工具，不写入用户工程。
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import catalog from '../../contracts/mcp/v1/tools.json' with { type: 'json' };
import examples from '../../contracts/mcp/v1/examples.json' with { type: 'json' };
import { registerHooks } from 'node:module';
import test from 'node:test';
import { emptyTimeline } from '../src/domain/timeline/index.ts';
import { transcriptSource } from '../src/domain/multitrack/index.ts';
import { captureMcpSelection } from '../src/pages/smartEdit/lib/mcpSelection/index.ts';
import { normalizeEditing } from '../../packages/renderer/runtime/editing.js';

const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/'))
      return next(new URL('../src/' + specifier.slice(2) + '/index.ts', import.meta.url).href, context);
    if (specifier === './script') return next('./script.ts', context);
    return next(specifier, context);
  },
});
const { createEditingSession, createOperationReceiptSession } =
  await import('../src/pages/smartEdit/lib/wholeEdit/commands.ts');
hooks.deregister();
const ajv = addFormats(new Ajv({ strict: false, allErrors: true }));
const schemas = new Map(catalog.map((tool) => [tool.name, ajv.compile(tool.outputSchema)]));

function fixture(script = false, previous = {}, confirm = async () => true, empty = false, direct = false) {
  const timeline = {
    ...emptyTimeline(),
    clips: [
      {
        id: 'private_name',
        asset: 'main',
        track: 'v1',
        start: 0,
        in: 120,
        duration: 240,
        volume_db: 0,
        fade_in: 0,
        fade_out: 0,
      },
    ],
  };
  const assets = {
    main: { path: '/private/secret.mp4', kind: 'video', duration: 12, has_audio: true, name: 'secret.mp4' },
  };
  timeline.transcriptSource = transcriptSource(timeline, assets);
  const editing = normalizeEditing({
    captions: [
      { start: 0, end: 1, text: '嗯' },
      { start: 2, end: 3, text: '私密' },
      { start: 4, end: 5, text: '私密' },
    ],
  });
  const app = { timeline, assets, editing, subtitles: false, editorRevision: 'private' };
  if (empty) Object.assign(app, { timeline: emptyTimeline(), assets: {}, editing: normalizeEditing() });
  const editor = {
    ready: true,
    propose(report) {
      this.result = report;
    },
    discard() {
      this.result = undefined;
    },
  };
  const access = {
    receipts: new Map(),
    caller: 'host-one',
    project: 'project-one',
    workspace: 'account-one',
    ...previous,
    direct,
    script,
    clips: captureMcpSelection(app, { kind: 'all' }).clips,
    check: async () => {},
  };
  const snapshotId = crypto.randomUUID();
  const session = createEditingSession(
    snapshotId,
    () => ({ app, editor, busy: false, confirm }),
    () => true,
    access
  );
  const call = (name, args = {}) => {
    const result = session.call({ name, arguments: { snapshotId, ...args } });
    const check = schemas.get(name);
    if (!result.code) assert.ok(check(result), name + ' ' + ajv.errorsText(check.errors));
    return result;
  };
  return { call, editor, app, access, snapshotId, refresh: session.refresh, close: session.close };
}
test('重复到达的已领取导出只确认和写入一次，核对原号不再执行', async () => {
  let confirmations = 0,
    writes = 0;
  const { app, call, close } = fixture(false, {}, async () => {
    confirmations++;
    return true;
  });
  app.exportMovie = async (live, check, beforeStart) => {
    await check();
    assert.ok(live());
    beforeStart();
    writes++;
    return crypto.randomUUID();
  };
  const operationId = crypto.randomUUID();
  const job = call('request_export', { operationId });
  assert.equal(call('request_export', { operationId }).jobId, job.jobId);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_operation', { operationId }).status, 'succeeded');
  assert.equal(call('request_export', { operationId }).jobId, job.jobId);
  assert.deepEqual([confirmations, writes], [1, 1]);
  close();
});
test('本机直连模式直接导出并接受目标路径，不弹桌面确认', async () => {
  let confirmations = 0;
  let outputPath;
  const { app, call, close } = fixture(
    false,
    {},
    async () => {
      confirmations++;
      return true;
    },
    false,
    true
  );
  app.exportMovie = async (_live, check, beforeStart, path) => {
    await check();
    outputPath = path;
    beforeStart();
    return crypto.randomUUID();
  };
  const job = call('request_export', {
    operationId: crypto.randomUUID(),
    outputPath: '/tmp/likeai-direct.mp4',
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(job.status, 'running');
  assert.equal(call('get_job', { jobId: job.jobId }).status, 'succeeded');
  assert.equal(confirmations, 0);
  assert.equal(outputPath, '/tmp/likeai-direct.mp4');
  close();
});
test('导出选址仍待桌面确认，提交渲染时才进入运行中', async () => {
  const activity = [];
  const { app, call, close } = fixture(false, { onActivity: (value) => activity.push(value) });
  const operationId = crypto.randomUUID();
  let submit, finish;
  app.exportMovie = (_live, _check, beforeStart) =>
    new Promise((resolve) => {
      submit = beforeStart;
      finish = resolve;
    });
  const { jobId } = call('request_export', { operationId });
  assert.deepEqual(activity, ['confirming']);
  await new Promise((resolve) => setImmediate(resolve));
  const lookup = () => call('get_job', { jobId });
  assert.equal(lookup().status, 'awaiting_confirmation');
  assert.equal(lookup().stage, '等待桌面选择保存位置');
  assert.equal(call('get_operation', { operationId }).status, 'awaiting_confirmation');
  assert.equal(call('list_jobs').items[0].status, 'awaiting_confirmation');
  assert.deepEqual(activity, ['confirming', 'selecting']);
  submit();
  assert.equal(activity.at(-1), 'running');
  assert.equal(lookup().status, 'running');
  assert.equal(lookup().stage, 'running');
  finish(crypto.randomUUID());
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(lookup().status, 'succeeded');
  assert.deepEqual(activity, ['confirming', 'selecting', 'running', 'connected']);
  close();
});
test('独立历史授权仅核对用户指定的同工作区同工程回执', () => {
  const operationId = crypto.randomUUID();
  const receipts = new Map([
    [
      operationId,
      {
        caller: 'previous-host',
        workspace: 'account-one',
        project: 'project-one',
        name: 'request_export',
        status: 'needs_reconciliation',
        expires: Date.now() + 60_000,
      },
    ],
  ]);
  const session = createOperationReceiptSession(() => true, {
    receipts,
    workspace: 'account-one',
    project: 'project-one',
  });
  assert.deepEqual(session.call({ name: 'get_operation_receipt', arguments: { operationId } }), {
    operationId,
    name: 'request_export',
    historical: true,
    status: 'needs_reconciliation',
  });
  assert.deepEqual(
    session.call({
      name: 'get_operation_receipt',
      arguments: { operationId, snapshotId: crypto.randomUUID() },
    }),
    { code: 'invalid_input' }
  );
  assert.deepEqual(
    session.call({ name: 'get_operation_receipt', arguments: { operationId: crypto.randomUUID() } }),
    { code: 'snapshot_stale' }
  );
  const otherProject = createOperationReceiptSession(() => true, {
    receipts,
    workspace: 'account-one',
    project: 'project-two',
  });
  assert.deepEqual(otherProject.call({ name: 'get_operation_receipt', arguments: { operationId } }), {
    code: 'snapshot_stale',
  });
  const otherWorkspace = createOperationReceiptSession(() => true, {
    receipts,
    workspace: 'account-two',
    project: 'project-one',
  });
  assert.deepEqual(otherWorkspace.call({ name: 'get_operation_receipt', arguments: { operationId } }), {
    code: 'snapshot_stale',
  });
  const expiredReceipts = new Map([[operationId, { ...receipts.get(operationId), expires: Date.now() - 1 }]]);
  const expired = createOperationReceiptSession(() => true, {
    receipts: expiredReceipts,
    workspace: 'account-one',
    project: 'project-one',
  });
  assert.deepEqual(expired.call({ name: 'get_operation_receipt', arguments: { operationId } }), {
    code: 'snapshot_stale',
  });
  const unauthorized = createOperationReceiptSession(() => false, {
    receipts,
    workspace: 'account-one',
    project: 'project-one',
  });
  assert.deepEqual(unauthorized.call({ name: 'get_operation_receipt', arguments: { operationId } }), {
    code: 'permission_denied',
  });
  assert.deepEqual(session.call({ name: 'list_jobs', arguments: { operationId } }), {
    code: 'permission_denied',
  });
  assert.deepEqual(
    session.call({ name: 'get_operation_receipt', arguments: { operationId, path: '/private' } }),
    { code: 'invalid_input' }
  );
  assert.deepEqual(
    session.call({ name: 'get_operation_receipt', arguments: { operationId: [operationId] } }),
    { code: 'invalid_input' }
  );
  assert.deepEqual(
    session.call({ name: 'get_operation_receipt', arguments: { operationIds: [operationId] } }),
    { code: 'invalid_input' }
  );
  for (const name of [
    'get_edit_context',
    'read_timeline',
    'list_assets',
    'read_script',
    'find_transcript',
    'verify_export',
  ]) {
    assert.deepEqual(session.call({ name, arguments: { operationId } }), { code: 'permission_denied' }, name);
  }
  session.close();
  assert.deepEqual(session.call({ name: 'get_operation_receipt', arguments: { operationId } }), {
    code: 'permission_denied',
  });
});
test('预演区分工程未就绪、共享片段变化和参数无效，不对外传递本机诊断', () => {
  const { call, app, access } = fixture(true);
  const { clipId } = access.clips[0];
  const split = (frames = [15], id = clipId) =>
    call('preview_splits', { operationId: crypto.randomUUID(), clipId: id, frames });
  const preview = (change = { type: 'cut', captionId: 's2' }) =>
    call('preview_timeline', { operationId: crypto.randomUUID(), changes: [change] });
  const both = (code) => {
    assert.deepEqual(split(), { code });
    assert.deepEqual(preview(), { code });
  };
  app.captionProblem = '/private/secret.mp4';
  both('not_ready');
  app.captionProblem = undefined;
  const original = app.timeline;
  app.timeline = undefined;
  both('not_ready');
  app.timeline = original;
  original.clips[0].fade_in = 2;
  both('not_ready');
  original.clips[0].fade_in = 0;
  access.clips[0].sourceStartFrame++;
  both('snapshot_stale');
  access.clips[0].sourceStartFrame--;
  access.clips.push({ ...access.clips[0], clipId: crypto.randomUUID() });
  both('snapshot_stale');
  access.clips.pop();
  assert.equal(split([15], crypto.randomUUID()).code, 'snapshot_stale');
  assert.equal(preview({ type: 'volume', clipId: crypto.randomUUID(), volumeDb: -1 }).code, 'snapshot_stale');
  assert.equal(preview({ type: 'cut', captionId: 's4' }).code, 'snapshot_stale');
  for (const frames of [[0], [240], [12, 12], [0.5]]) assert.equal(split(frames).code, 'invalid_input');
  for (const change of [
    { type: 'cut', captionId: 'S1' },
    { type: 'volume', clipId: 'bad', volumeDb: -1 },
    { type: 'volume', clipId, volumeDb: 50 },
    { type: 'overlay', captionId: 's1', clipId, extra: true },
  ]) {
    assert.equal(preview(change).code, 'invalid_input');
  }
  app.assets.music = { ...app.assets.main, path: '/private/music.wav', kind: 'audio' };
  original.clips.push({ ...original.clips[0], asset: 'music', track: 'a1', id: 'music' });
  original.transcriptSource = transcriptSource(original, app.assets);
  access.clips.splice(0, access.clips.length, ...captureMcpSelection(app, { kind: 'all' }).clips);
  assert.deepEqual(preview(), { code: 'not_ready' });
  assert.equal(call('list_jobs').total, 0);
});
test('UUID 大小写不影响快照、片段、候选和幂等比较，字幕正文保持原样', () => {
  const { call, snapshotId, access, editor } = fixture(true);
  const { clipId } = access.clips[0];
  const operationId = crypto.randomUUID();
  const text = operationId.toUpperCase();
  const changes = [
    { type: 'volume', clipId, volumeDb: -2 },
    { type: 'caption', captionId: 's1', text },
  ];
  const upper = { snapshotId: snapshotId.toUpperCase(), clipId: clipId.toUpperCase() };
  assert.equal(call('inspect_item', upper).clipId, clipId);
  const job = call('preview_timeline', {
    operationId: text,
    changes: [{ ...changes[0], clipId: upper.clipId }, changes[1]],
  });
  assert.equal(job.status, 'succeeded');
  assert.equal(editor.result.plan.editing.captions[0].text, text);
  assert.equal(call('preview_timeline', { operationId, changes }).jobId, job.jobId);
  assert.equal(
    call('preview_timeline', { operationId, changes: [changes[0], { ...changes[1], text: '不同正文' }] })
      .code,
    'invalid_input'
  );
  assert.equal(call('get_job', { jobId: job.jobId.toUpperCase() }).jobId, job.jobId);
  assert.equal(
    call('review_edit', { candidateId: job.candidateId.toUpperCase() }).candidateId,
    job.candidateId
  );
  assert.equal(call('get_job', { jobId: job.jobId.replaceAll('-', '') }).code, 'invalid_input');
  assert.equal(call('list_jobs').total, 1);
});
test('扩展工具在真实处理器拒绝多余的路径字段，且不启动任务', () => {
  const { call } = fixture(true);
  for (const { name } of catalog.filter((tool) => !examples.defaultTools.includes(tool.name))) {
    const { snapshotId, ...args } = examples.denied[name].arguments;
    assert.equal(call(name, args).code, 'invalid_input', name);
  }
  assert.equal(call('list_jobs').total, 0);
});
test('授权申请重复提交只写一次，过期后仅拒绝核对，异主体不能探查结果', async () => {
  const first = fixture(true);
  const { candidateId } = first.call('preview_timeline', {
    operationId: crypto.randomUUID(),
    changes: [{ type: 'caption', captionId: 's1', text: '调整' }],
  });
  let writes = 0;
  first.editor.apply = async () => {
    writes++;
    return true;
  };
  const operationId = crypto.randomUUID();
  const start = first.call('request_apply_edits', { candidateId, operationId });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(
    first.call('request_apply_edits', { candidateId: candidateId.toUpperCase(), operationId }).jobId,
    start.jobId
  );
  first.close();
  const next = fixture(false, first.access);
  const history = next.call('get_operation', { operationId });
  assert.equal(history.status, 'succeeded');
  assert.equal(history.historical, true);
  assert.equal(next.call('request_apply_edits', { operationId, candidateId }).code, 'operation_unconfirmed');
  assert.equal(writes, 1);
  first.access.receipts.get(operationId).expires = Date.now() - 1;
  assert.equal(next.call('get_operation', { operationId }).code, 'snapshot_stale');
  assert.equal(next.call('request_apply_edits', { operationId, candidateId }).code, 'snapshot_stale');
  const fresh = fixture(true, first.access);
  fresh.editor.apply = async () => {
    writes++;
    return true;
  };
  const replacement = fresh.call('preview_timeline', {
    operationId: crypto.randomUUID(),
    changes: [{ type: 'caption', captionId: 's1', text: '新候选' }],
  });
  assert.notEqual(replacement.candidateId, candidateId);
  assert.equal(
    fresh.call('request_apply_edits', { operationId, candidateId: replacement.candidateId }).code,
    'snapshot_stale'
  );
  assert.equal(writes, 1);
});
test('原导出操作过期后不能重新弹窗或执行，新候选也不能复用旧申请号', async () => {
  const first = fixture();
  const operationId = crypto.randomUUID();
  let exports = 0,
    prompts = 0;
  first.app.exportMovie = async () => {
    exports++;
    return crypto.randomUUID();
  };
  first.call('request_export', { operationId });
  await new Promise((resolve) => setImmediate(resolve));
  first.close();
  first.access.receipts.get(operationId).expires = Date.now() - 1;
  const next = fixture(true, first.access, async () => {
    prompts++;
    return true;
  });
  next.app.exportMovie = first.app.exportMovie;
  assert.equal(next.call('request_export', { operationId }).code, 'snapshot_stale');
  assert.equal(next.call('get_operation', { operationId }).code, 'snapshot_stale');
  assert.equal(next.access.receipts.get(operationId), null);
  const preview = next.call('preview_timeline', {
    operationId: crypto.randomUUID(),
    changes: [{ type: 'cut', captionId: 's1' }],
  });
  assert.ok(preview.candidateId);
  assert.equal(
    next.call('request_apply_edits', { operationId, candidateId: preview.candidateId }).code,
    'snapshot_stale'
  );
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([exports, prompts], [1, 0]);
});
test('断开立刻使挂起的确认和选址失效，迟到结果不延长历史回执', async () => {
  for (const phase of ['confirm', 'picker', 'apply']) {
    let resume, signal;
    const pending = new Promise((resolve) => {
      resume = resolve;
    });
    const activity = [];
    const first = fixture(
      true,
      { onActivity: (value) => activity.push(value) },
      async (_text, _doc, abort) => {
        signal = abort;
        return phase === 'confirm' ? pending : true;
      }
    );
    const operationId = crypto.randomUUID();
    first.app.exportMovie = async (live, _check, start) => {
      await pending;
      if (live()) {
        start();
        return crypto.randomUUID();
      }
    };
    if (phase === 'apply') {
      const { candidateId } = first.call('preview_timeline', {
        operationId: crypto.randomUUID(),
        changes: [{ type: 'cut', captionId: 's1' }],
      });
      first.editor.apply = async (_id, live, _check, abort) => {
        signal = abort;
        await pending;
        return live();
      };
      first.call('request_apply_edits', { operationId, candidateId });
    } else first.call('request_export', { operationId });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(activity.at(-1), phase === 'picker' ? 'selecting' : 'confirming');
    first.close();
    const updates = activity.length;
    assert.equal(signal?.aborted, true);
    const entry = first.access.receipts.get(operationId);
    assert.ok(Number.isFinite(entry.expires));
    assert.equal(entry.status, 'cancelled');
    const expiry = entry.expires;
    resume(true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(activity.length, updates, '已断开的操作不能让新窗口重新亮起');
    assert.equal(entry.expires, expiry);
    assert.equal(entry.status, 'cancelled');
  }
});
test('搜索按 Unicode 字符计数，与公开契约一致', () => {
  const { call } = fixture(true);
  assert.equal(call('find_transcript', { query: '😀'.repeat(120) }).status, 'succeeded');
  assert.equal(call('find_transcript', { query: '😀'.repeat(121) }).code, 'invalid_input');
});
test('转写分页、审核、重新检测与取消回执使用各自的输出契约', async () => {
  const { app, call, editor } = fixture();
  const words = Array.from({ length: 51 }, (_, index) => ({
    level: 'token',
    start: index / 60,
    end: (index + 1) / 60,
    text: '私密',
  }));
  app.analyzeSpeech = async () => ({ words, captions: app.editing.captions, unverified: [], skipped: 0 });
  const before = call('detect_pauses').items[0].pauseId;
  const { jobId } = call('transcribe_media', { operationId: crypto.randomUUID() });
  await new Promise((resolve) => setImmediate(resolve));
  const { transcriptId } = call('get_job', { jobId });
  const first = call('read_word_timings', { transcriptId: transcriptId.toUpperCase(), limit: 50 });
  assert.equal(first.nextOffset, 50);
  assert.equal(call('read_word_timings', { transcriptId, offset: first.nextOffset }).items.length, 1);
  assert.doesNotMatch(JSON.stringify(first), /私密/);
  assert.equal(
    call('preview_edits', {
      operationId: crypto.randomUUID(),
      operations: [{ type: 'compress_pause', pauseId: before }],
    }).code,
    'invalid_input'
  );
  let finish;
  editor.start = () =>
    new Promise((resolve) => {
      finish = resolve;
    });
  editor.cancel = () => finish(undefined);
  const running = call('auto_edit', { operationId: crypto.randomUUID() });
  assert.equal(call('cancel_job', { jobId: running.jobId.toUpperCase() }).status, 'cancelling');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_job', { jobId: running.jobId }).status, 'cancelled');
});
test('重新配对只核对已确认操作的最小结果，不能复用旧权限或读取其他账号、工程、调用方的回执', async () => {
  const first = fixture();
  const operationId = crypto.randomUUID();
  const outputId = crypto.randomUUID();
  let complete;
  first.app.exportMovie = (_live, _check, beforeStart) =>
    new Promise((resolve) => {
      beforeStart();
      complete = resolve;
    });
  first.call('request_export', { operationId });
  await new Promise((resolve) => setImmediate(resolve));
  first.close();
  const next = fixture(false, first.access);
  const lookup = () => next.call('get_operation', { operationId });
  assert.equal(lookup().status, 'needs_reconciliation');
  assert.equal(next.call('request_export', { operationId }).code, 'operation_unconfirmed');
  assert.equal(
    next.call('request_export', { operationId: operationId.toUpperCase() }).code,
    'operation_unconfirmed'
  );
  complete(outputId);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(lookup(), { operationId, name: 'request_export', status: 'succeeded', historical: true });
  assert.equal(next.call('list_jobs').total, 0);
  assert.equal(
    next.call('verify_export', { outputId, operationId: crypto.randomUUID() }).code,
    'snapshot_stale'
  );
  for (const change of [{ caller: 'host-two' }, { workspace: 'account-two' }, { project: 'project-two' }]) {
    const other = fixture(false, { ...first.access, ...change });
    assert.equal(other.call('get_operation', { operationId }).code, 'snapshot_stale');
  }
  assert.equal(JSON.stringify([...first.access.receipts.values()]).includes(outputId), false);
});
test('断开后未确认的导出不会启动，申请失败不泄漏内部错误', async () => {
  const first = fixture();
  let started = false;
  first.app.exportMovie = async () => {
    started = true;
  };
  const operationId = crypto.randomUUID();
  first.call('request_export', { operationId });
  first.close();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(started, false);
  const next = fixture(false, first.access);
  assert.equal(next.call('get_operation', { operationId }).status, 'cancelled');
  next.app.exportMovie = async () => {
    throw Error('/private/user/video.mp4');
  };
  const job = next.call('request_export', { operationId: crypto.randomUUID() });
  await new Promise((resolve) => setImmediate(resolve));
  const result = next.call('get_job', { jobId: job.jobId });
  assert.equal(result.reason, 'export_unconfirmed');
  assert.doesNotMatch(JSON.stringify(result), /private|mp4/);
});
test('整片授权隔离正文，独立客户端的临时编号和任意新增字段均不可用', () => {
  const { call, close } = fixture();
  assert.equal(call('read_script').code, 'permission_denied');
  assert.equal(
    call('preview_timeline', { operationId: crypto.randomUUID(), changes: [] }).code,
    'permission_denied'
  );
  assert.equal(call('review_video', { path: '/tmp' }).code, 'invalid_input');
  const flags = call('review_video');
  assert.deepEqual(
    flags.items.map((row) => row.kind),
    ['possible_filler', 'possible_repeat']
  );
  assert.doesNotMatch(JSON.stringify(flags), /私密|secret|private/);
  const { pauseId } = call('detect_pauses').items[0];
  assert.equal(
    fixture().call('preview_edits', {
      operationId: crypto.randomUUID(),
      keepMs: 400,
      operations: [{ type: 'compress_pause', pauseId }],
    }).code,
    'invalid_input'
  );
  close();
  assert.equal(call('list_jobs').code, 'permission_denied');
});
test('字幕、音量和空镜批量预演仅使用已上轨的引用，旧操作不重新执行，关闭共享丢弃候选', async () => {
  const { call, app, editor, access, close } = fixture(true);
  const before = JSON.stringify(app);
  const { captionId } = call('read_script').items[0];
  const { clipId } = access.clips[0];
  const operationId = crypto.randomUUID();
  const changes = [
    { type: 'caption', captionId, text: '新的台词' },
    { type: 'volume', clipId, volumeDb: -9 },
    { type: 'overlay', captionId, clipId },
  ];
  const job = call('preview_timeline', { operationId, changes });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_operation', { operationId }).status, 'succeeded');
  assert.equal(call('preview_timeline', { operationId, changes }).jobId, job.jobId);
  const permuted = changes.map((change) => Object.fromEntries(Object.entries(change).reverse()));
  assert.equal(call('preview_timeline', { operationId, changes: permuted }).jobId, job.jobId);
  assert.equal(call('preview_timeline', { operationId, changes: changes.slice(1) }).code, 'invalid_input');
  const review = call('review_edit', { candidateId: job.candidateId });
  assert.equal(review.review, 'requires_human_review');
  assert.doesNotMatch(JSON.stringify(review), /私密|secret|private|新的台词/);
  const { plan } = editor.result;
  assert.equal(plan.editing.captions[0].text, '新的台词');
  assert.equal(plan.timeline.clips[0].volume_db, -9);
  assert.equal(plan.timeline.clips[1].in, 120);
  assert.equal(plan.timeline.clips[1].duration, 30);
  assert.equal(plan.timeline.tracks.find((row) => row.id === plan.timeline.clips[1].track).muted, true);
  assert.equal(JSON.stringify(app), before);
  close();
  assert.equal(editor.result, undefined);
});
test('核对实录和字幕时只返回疑点类别和位置，保留人工校正与无声素材', () => {
  const { call, app } = fixture();
  assert.ok(call('review_video').unchecked.includes('number_difference'));
  app.editing.captions[0].text = '价格12';
  app.speech = {
    unverified: [{ start: 160, end: 200, reason: 'no_speech' }],
    captions: [
      { text: '价格13', start: 0, end: 1 },
      { text: '漏字', start: 1.2, end: 1.8 },
    ],
    words: [],
  };
  const report = call('review_video');
  assert.deepEqual(
    report.items.map((row) => row.kind),
    ['number_difference', 'missing_caption', 'possible_repeat', 'no_speech']
  );
  assert.doesNotMatch(JSON.stringify(report), /价格|私密|漏字/);
  assert.equal(app.editing.captions[0].text, '价格12');
});
test('未对齐的语音与字幕不能算作已核对数字和正文', () => {
  const { app, call } = fixture();
  app.editing.captions = [{ id: 's1', start: 0, end: 3, text: '价格12' }];
  app.speech = { unverified: [], captions: [{ start: 0.5, end: 2.5, text: '价格13' }], words: [] };
  const report = call('review_video');
  assert.equal(report.compared, 0);
  assert.deepEqual(report.unchecked, [
    'number_difference',
    'wording_difference',
    'script_number_difference',
    'script_wording_difference',
  ]);
  assert.deepEqual(report.items, [{ kind: 'alignment_unchecked', startFrame: 15, endFrame: 75 }]);
});
test('停顿操作采用全批共用的留白，同参重查不再试剪', async () => {
  const { call, editor } = fixture();
  const pauses = call('detect_pauses').items;
  const operations = pauses.map(({ pauseId }) => ({ type: 'compress_pause', pauseId }));
  let calls = 0;
  editor.start = async (keep, indices) => {
    calls++;
    assert.equal(keep, 9);
    assert.deepEqual(indices, [0, 1]);
    return { id: crypto.randomUUID(), frames: 198, rows: [] };
  };
  const operationId = crypto.randomUUID();
  const job = call('preview_edits', { operationId, operations, keepMs: 300 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_job', { jobId: job.jobId }).status, 'succeeded');
  assert.equal(
    call('preview_edits', {
      operationId,
      operations: operations.map(({ type, pauseId }) => ({ pauseId: pauseId.toUpperCase(), type })),
      keepMs: 300,
    }).jobId,
    job.jobId
  );
  assert.equal(calls, 1);
});
test('审片回执透传保留原因并通过工具契约校验', async () => {
  const { call, editor } = fixture();
  const { pauseId } = call('detect_pauses').items[0];
  editor.start = async () => {
    const report = {
      id: crypto.randomUUID(),
      sourceFrames: 240,
      frames: 222,
      skipped: 0,
      aligned: false,
      visual: [],
      music: 'absent',
      expires: Date.now() + 60000,
      rows: [
        {
          index: 0,
          status: 'preserved',
          start: 30,
          end: 66,
          outputFrame: 30,
          attempts: [{ start: 36, end: 60, tail: 'clipped', head: 'clear' }],
          reason: 'audio_content',
        },
      ],
    };
    editor.result = report;
    return report;
  };
  const job = call('preview_edits', {
    operationId: crypto.randomUUID(),
    operations: [{ type: 'compress_pause', pauseId }],
  });
  await new Promise((resolve) => setImmediate(resolve));
  const current = call('get_job', { jobId: job.jobId });
  assert.equal(current.status, 'succeeded');
  assert.equal(call('review_edit', { candidateId: current.candidateId }).items[0].reason, 'audio_content');
});
test('第二次取消选址不使上次成功导出的记录失效', async () => {
  const { call, app } = fixture();
  const outputId = crypto.randomUUID();
  app.exportMovie = async () => outputId;
  app.exportReceipt = async (id) =>
    id === outputId
      ? { frames: 240, outputId, audioSamples: 384000, subtitles: true, fullDecode: true }
      : undefined;
  const run = async (name, args = {}) => {
    const { jobId } = call(name, { operationId: crypto.randomUUID(), ...args });
    await new Promise((resolve) => setImmediate(resolve));
    return call('get_job', { jobId });
  };
  assert.equal((await run('request_export')).status, 'succeeded');
  app.exportMovie = async () => undefined;
  assert.equal((await run('request_export')).status, 'cancelled');
  assert.equal((await run('verify_export', { outputId: outputId.toUpperCase() })).frames, 240);
});
test('全文检索沿用单独的正文授权，临时片段检查和按帧分割不返回工程编号', async () => {
  const simple = fixture();
  assert.equal(simple.call('find_transcript', { query: '私密' }).code, 'permission_denied');
  const { call } = fixture(true);
  assert.equal(call('find_transcript', { query: '私密' }).total, 2);
  assert.equal(call('find_transcript', { query: '私密', limit: 1 }).items[0].captionId, 's2');
  const { clipId } = simple.access.clips[0];
  const data = simple.call('inspect_item', { clipId });
  assert.equal(data.sourceStartFrame, 120);
  assert.doesNotMatch(JSON.stringify(data), /secret|private|私密/);
  assert.equal(call('inspect_item', { clipId }).code, 'snapshot_stale');
  const job = simple.call('preview_splits', { operationId: crypto.randomUUID(), clipId, frames: [160, 60] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(simple.call('get_job', { jobId: job.jobId }).status, 'succeeded');
  assert.deepEqual(
    simple.editor.result.plan.timeline.clips.map((item) => [item.start, item.in, item.duration]),
    [
      [0, 120, 60],
      [60, 180, 100],
      [160, 280, 80],
    ]
  );
  assert.equal(simple.app.timeline.clips.length, 1);
  assert.equal(
    simple.call('preview_splits', { operationId: crypto.randomUUID(), clipId, frames: [240] }).code,
    'invalid_input'
  );
});
test('同源素材重复上轨时空镜使用所选实例真实源入点，时长不超过选中范围', async () => {
  const { app } = fixture(true);
  app.timeline.clips.push({ ...app.timeline.clips[0], id: 'second', start: 240, in: 30, duration: 15 });
  app.timeline.transcriptSource = transcriptSource(app.timeline, app.assets);
  const { clips } = captureMcpSelection(app, { kind: 'all' });
  const { scriptProposal } = await import('../src/pages/smartEdit/lib/wholeEdit/script.ts');
  const proposal = scriptProposal(app, crypto.randomUUID(), clips, [
    { type: 'overlay', captionId: 's1', clipId: clips[1].clipId },
  ]);
  assert.equal(clips[0].assetId, clips[1].assetId);
  assert.equal(proposal.plan.timeline.clips.at(-1).in, 30);
  assert.equal(proposal.plan.timeline.clips.at(-1).duration, 15);
});
test('整句删减仅生成试听候选，保留相邻句和原片', async () => {
  const { call, app, editor } = fixture(true);
  const job = call('preview_timeline', {
    operationId: crypto.randomUUID(),
    changes: [{ type: 'cut', captionId: 's2' }],
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_job', { jobId: job.jobId }).frames, 210);
  assert.equal(editor.result.plan.editing.captions[1].start, 3);
  assert.equal(app.editing.captions.length, 3);
});

test('正文授权后读取词文本和保护标记，按词预演并保持人工复核与确认', async () => {
  const { call, app, editor, snapshotId, close } = fixture(true);
  const words = [
    { start: 0.1, end: 0.4, text: '嗯', level: 'token' },
    { start: 2.1, end: 2.5, text: '不要', level: 'token' },
    { start: 4.1, end: 4.5, text: '私密', level: 'token' },
  ];
  const speech = {
    words,
    captions: app.editing.captions.map((caption, index) => ({
      ...caption,
      text: ['嗯', '不要', '私密'][index],
    })),
    silence: [],
    skipped: 0,
    unverified: [],
  };
  app.editing.captions[1].text = '不要';
  app.speech = speech;
  app.analyzeSpeech = async () => speech;
  const transcribing = call('transcribe_media', { operationId: crypto.randomUUID() });
  await new Promise((resolve) => setImmediate(resolve));
  const { transcriptId } = call('get_job', { jobId: transcribing.jobId });
  const timing = call('read_word_timings', { transcriptId });
  assert.equal(timing.items[0].wordId, 'w1');
  assert.equal(timing.items[0].text, '嗯');
  assert.equal(timing.items[1].protected, 'negation');
  assert.equal(
    call('preview_timeline', {
      operationId: crypto.randomUUID(),
      changes: [{ type: 'cut_words', transcriptId, reason: 'filler', wordIds: ['w2'] }],
    }).code,
    'invalid_input'
  );
  assert.equal(
    call('preview_timeline', {
      operationId: crypto.randomUUID(),
      changes: [{ type: 'cut_words', reason: 'filler', wordIds: ['w1'] }],
    }).code,
    'invalid_input'
  );
  assert.equal(
    call('preview_timeline', {
      operationId: crypto.randomUUID(),
      changes: [{ type: 'cut_words', transcriptId: crypto.randomUUID(), reason: 'filler', wordIds: ['w1'] }],
    }).code,
    'snapshot_stale'
  );
  const operationId = crypto.randomUUID();
  const preview = call('preview_timeline', {
    operationId,
    changes: [{ type: 'cut_words', transcriptId, reason: 'filler', wordIds: ['w1'] }],
  });
  await new Promise((resolve) => setImmediate(resolve));
  const finished = call('get_job', { jobId: preview.jobId });
  assert.equal(finished.status, 'succeeded');
  assert.equal(finished.frames, 231);
  assert.equal(editor.result.semanticProposals[0].text, '嗯');
  assert.equal(app.editing.captions.length, 3);
  const review = call('review_edit', { candidateId: finished.candidateId });
  assert.equal(review.review, 'requires_human_review');
  assert.equal(review.canRequestApply, true);
  assert.deepEqual(review.items, [{ kind: 'cut', frame: 3 }]);
  editor.result = { ...editor.result, semanticCuts: [] };
  assert.deepEqual(call('review_edit', { candidateId: finished.candidateId }).items, []);
  editor.result = { ...editor.result, semanticCuts: editor.result.semanticProposals };
  editor.apply = async () => true;
  const applied = call('request_apply_edits', {
    operationId: crypto.randomUUID(),
    candidateId: finished.candidateId,
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_job', { jobId: applied.jobId }).status, 'succeeded');
  close();
  assert.equal(app.editing.captions[0].text, '嗯');
  assert.equal(snapshotId.length, 36);
});

test('按词语义预演必须单独授权正文', () => {
  const { call } = fixture(false);
  assert.deepEqual(
    call('preview_timeline', {
      operationId: crypto.randomUUID(),
      changes: [{ type: 'cut_words', transcriptId: crypto.randomUUID(), reason: 'filler', wordIds: ['w1'] }],
    }),
    { code: 'permission_denied' }
  );
});

test('按词语义预演拒绝未转写实录和时码待核对区间', async () => {
  const { call, app, editor } = fixture(true);
  app.speech = {
    words: [{ start: 0.1, end: 0.4, text: '嗯', level: 'token' }],
    captions: [{ start: 0.1, end: 0.4, text: '嗯' }],
    silence: [],
    skipped: 0,
    unverified: [],
  };
  assert.equal(
    call('preview_timeline', {
      operationId: crypto.randomUUID(),
      changes: [{ type: 'cut_words', transcriptId: crypto.randomUUID(), reason: 'filler', wordIds: ['w1'] }],
    }).code,
    'not_ready'
  );
  const speech = {
    ...app.speech,
    unverified: [{ clipId: 'private_name', start: 2, end: 12, reason: 'alignment_unchecked' }],
  };
  app.analyzeSpeech = async () => speech;
  const transcribing = call('transcribe_media', { operationId: crypto.randomUUID() });
  await new Promise((resolve) => setImmediate(resolve));
  const { transcriptId } = call('get_job', { jobId: transcribing.jobId });
  assert.equal(
    call('preview_timeline', {
      operationId: crypto.randomUUID(),
      changes: [{ type: 'cut_words', transcriptId, reason: 'filler', wordIds: ['w1'] }],
    }).code,
    'not_ready'
  );
  assert.equal(editor.result, undefined);
});

test('按口播版本独立比对中文数字，修正字幕后仍能发现原声疑点，不泄露三份文字', () => {
  const { app, call } = fixture();
  app.assets.main.sha256 = 'a'.repeat(64);
  app.timeline.originals = [
    {
      slot: 'main',
      sha256: app.assets.main.sha256,
      projectId: 'private',
      segmentId: 'private-name',
      versionId: 'v1',
      number: 1,
      text: '单价三十元',
      start: 120,
      end: 360,
    },
  ];
  app.editing.captions = [{ id: 'manual', start: 0, end: 1, text: '单价13元' }];
  app.speech = { unverified: [], captions: [{ start: 0, end: 1, text: '单价十三元' }], words: [] };
  const first = call('review_video');
  assert.deepEqual(
    first.items.map((row) => row.kind),
    ['script_number_difference']
  );
  app.editing.captions[0].text = '单价三十元';
  const second = call('review_video');
  assert.deepEqual(
    second.items.map((row) => row.kind),
    ['number_difference', 'script_number_difference']
  );
  assert.doesNotMatch(JSON.stringify(second), /单价|三十|十三|private|manual/);
  app.captionProblem = '时间待核对';
  assert.ok(call('review_video').items.some((row) => row.kind === 'script_number_difference'));
  app.assets.main.sha256 = 'b'.repeat(64);
  assert.deepEqual(
    call('review_video').items.map((row) => row.kind),
    ['script_unchecked']
  );
});

test('成片核验严格绑定工作区、工程修订、草稿、选址、字幕及解码证据', async () => {
  const { sameExport, movieEvidence } = await import('../src/domain/editReceipts/index.ts');
  const scope = { workspaceId: 'work', id: 'project', generation: 7, revision: 'rev1', draft: 'draft1' };
  assert.ok(sameExport(scope, { ...scope }));
  for (const [key, value] of Object.entries({
    workspaceId: 'another',
    id: 'other',
    generation: 8,
    revision: 'rev2',
    draft: 'draft2',
  })) {
    assert.equal(sameExport(scope, { ...scope, [key]: value }), false);
  }
  const target = { path: 'movie.mp4', frames: 240, subtitles: false };
  const event = {
    type: 'result',
    output: target.path,
    verifiedSha256: 'a'.repeat(64),
    verifiedFrames: 240,
    audioSamples: 384000,
    subtitle_pass: false,
  };
  assert.equal(movieEvidence(target, event)?.frames, 240);
  for (const [key, value] of Object.entries({
    type: 'error',
    output: 'other.mp4',
    verifiedFrames: 239,
    verifiedSha256: 'a',
    audioSamples: 382000,
    subtitle_pass: true,
  })) {
    assert.equal(movieEvidence(target, { ...event, [key]: value }), undefined);
  }
});
test('字幕样式和显隐候选只生成副本，需桌面确认后应用且不泄露正文', async () => {
  const { call, app, editor, close } = fixture(false);
  const settings = call('inspect_caption_settings');
  assert.equal(settings.visible, false);
  assert.equal(settings.captionCount, 3);
  assert.deepEqual(settings.style, {
    fontSize: 48,
    color: '#FFFFFF',
    x: 50,
    y: 88,
    outlineWidth: 3,
    outlineColor: '#000000',
    background: false,
  });
  assert.doesNotMatch(JSON.stringify(settings), /私密|嗯/);
  assert.equal(call('inspect_caption_settings', { path: '/private' }).code, 'invalid_input');

  const operationId = crypto.randomUUID();
  const input = {
    operationId,
    visible: true,
    style: {
      fontSize: 60,
      color: '#112233',
      x: 40,
      y: 60,
      outlineWidth: 2,
      outlineColor: '#000000',
      background: true,
    },
  };
  const job = call('preview_caption_style', input);
  assert.equal(job.status, 'succeeded');
  assert.equal(call('preview_caption_style', input).jobId, job.jobId);
  assert.equal(call('preview_caption_style', { ...input, visible: false }).code, 'invalid_input');
  assert.equal(app.editing.caption_style.font_size, 48);
  assert.equal(app.subtitles, false);
  assert.equal(editor.result.mode, 'caption_style');
  assert.equal(editor.result.plan.editing.caption_style.font_size, 60);
  assert.equal(editor.result.plan.editing.caption_style.y, 60);
  assert.equal(editor.result.plan.subtitles, true);
  const { candidateId } = call('get_job', { jobId: job.jobId });
  const review = call('review_edit', { candidateId });
  assert.equal(review.review, 'requires_human_review');
  assert.doesNotMatch(JSON.stringify(review), /私密|嗯/);
  for (const invalid of [
    { operationId: crypto.randomUUID() },
    { operationId: crypto.randomUUID(), style: {} },
    { operationId: crypto.randomUUID(), style: { fontSize: 121 } },
    { operationId: crypto.randomUUID(), style: { color: 'white' } },
    { operationId: crypto.randomUUID(), visible: 'yes' },
    { operationId: crypto.randomUUID(), style: settings.style },
    { operationId: crypto.randomUUID(), path: '/private', visible: true },
  ])
    assert.equal(call('preview_caption_style', invalid).code, 'invalid_input');
  let applies = 0;
  editor.apply = async () => {
    applies++;
    return true;
  };
  const apply = call('request_apply_edits', { operationId: crypto.randomUUID(), candidateId });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_job', { jobId: apply.jobId }).status, 'succeeded');
  assert.equal(applies, 1);
  close();
});

test('本地转写字幕写回无需正文授权，候选应用前不改工程且重新转写使旧实录失效', async () => {
  const { call, app, editor, close } = fixture(false);
  const speech = {
    captions: [{ id: 'speech_0_0', start: 1, end: 2, text: '本地生成' }],
    words: [],
    unverified: [],
    skipped: 0,
  };
  app.analyzeSpeech = async () => speech;
  assert.equal(
    call('preview_transcript_edits', { operationId: crypto.randomUUID(), transcriptId: crypto.randomUUID() })
      .code,
    'not_ready'
  );
  const first = call('transcribe_media', { operationId: crypto.randomUUID() });
  await new Promise((resolve) => setImmediate(resolve));
  const { transcriptId } = call('get_job', { jobId: first.jobId });
  const operationId = crypto.randomUUID();
  const job = call('preview_transcript_edits', { operationId, transcriptId });
  assert.equal(job.status, 'succeeded');
  assert.equal(
    call('preview_transcript_edits', { operationId, transcriptId: transcriptId.toUpperCase() }).jobId,
    job.jobId
  );
  assert.equal(editor.result.mode, 'transcript');
  assert.equal(editor.result.plan.editing.captions[0].text, '本地生成');
  assert.equal(editor.result.plan.subtitles, true);
  assert.equal(editor.result.plan.timeline.transcriptSource, transcriptSource(app.timeline, app.assets));
  assert.equal(app.editing.captions[0].text, '嗯');
  const { candidateId } = call('get_job', { jobId: job.jobId });
  assert.doesNotMatch(JSON.stringify(call('review_edit', { candidateId })), /本地生成|私密/);
  assert.equal(
    call('preview_transcript_edits', { operationId: crypto.randomUUID(), transcriptId: crypto.randomUUID() })
      .code,
    'snapshot_stale'
  );
  assert.equal(
    call('preview_transcript_edits', { operationId: crypto.randomUUID(), transcriptId, path: '/private' })
      .code,
    'invalid_input'
  );
  editor.result = undefined;
  const second = call('transcribe_media', { operationId: crypto.randomUUID() });
  await new Promise((resolve) => setImmediate(resolve));
  assert.notEqual(call('get_job', { jobId: second.jobId }).transcriptId, transcriptId);
  assert.equal(
    call('preview_transcript_edits', { operationId: crypto.randomUUID(), transcriptId }).code,
    'snapshot_stale'
  );
  close();
});
test('空工程共享只返回零帧，初次导入在桌面确认和选择之后才上轨', async () => {
  let approve,
    picks = 0;
  const { call, app, close } = fixture(
    false,
    {},
    () =>
      new Promise((resolve) => {
        approve = resolve;
      }),
    true
  );
  const scope = captureMcpSelection(app, { kind: 'all' });
  assert.deepEqual(scope, { kind: 'all', fps: 30, durationFrames: 0, ranges: [], clips: [], assets: [] });
  assert.throws(() => captureMcpSelection(app, { kind: 'clip', id: 'foreign' }));
  app.withLocalFiles = async (action) => action();
  app.setAssets = (value) => {
    app.assets = value;
  };
  app.setTimeline = (value) => {
    app.timeline = value;
  };
  app.setNotice = () => {};
  app.chooseLibraryMediaFiles = async () => {
    picks++;
    return [
      { path: '/private/initial.mp4', kind: 'video', duration: 2, has_audio: true, name: 'initial.mp4' },
    ];
  };
  const job = call('request_import_media', { operationId: crypto.randomUUID() });
  assert.equal(job.status, 'awaiting_confirmation');
  assert.equal(picks, 0);
  approve(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_job', { jobId: job.jobId }).status, 'succeeded');
  assert.equal(picks, 1);
  assert.deepEqual(
    app.timeline.clips.map((clip) => [clip.track, clip.start, clip.duration]),
    [['v1', 0, 60]]
  );
  close();
});
test('本地实录与字幕样式共用一个候选，无正文授权也不返回文字', async () => {
  const { call, app, editor, close } = fixture(false);
  app.analyzeSpeech = async () => ({
    captions: [{ id: 'one', start: 1, end: 2, text: '本地实录正文' }],
    words: [],
    unverified: [],
  });
  const transcription = call('transcribe_media', { operationId: crypto.randomUUID() });
  await new Promise((resolve) => setImmediate(resolve));
  const { transcriptId } = call('get_job', { jobId: transcription.jobId });
  const base = { operationId: crypto.randomUUID(), transcriptId };
  assert.equal(call('preview_transcript_edits', { ...base, style: { color: 'red' } }).code, 'invalid_input');
  const candidate = call('preview_transcript_edits', {
    ...base,
    style: { fontSize: 64, outlineColor: '#000000', outlineWidth: 5 },
  });
  await new Promise((resolve) => setImmediate(resolve));
  const { candidateId } = call('get_job', { jobId: candidate.jobId });
  const review = call('review_edit', { candidateId });
  assert.deepEqual(
    review.items.map((item) => item.kind),
    ['transcript', 'caption_style', 'caption_style']
  );
  assert.equal(JSON.stringify(review).includes('本地实录正文'), false);
  assert.equal(editor.result.plan.editing.captions[0].text, '本地实录正文');
  assert.equal(editor.result.plan.editing.caption_style.font_size, 64);
  assert.equal(editor.result.plan.editing.caption_style.outline_width, 5);
  assert.equal(app.subtitles, false);
  assert.notEqual(app.editing.captions[0].text, '本地实录正文');
  close();
});
test('刷新快照保留原写入任务，旧快照和旧片段不能继续使用', async () => {
  const { call, app, access, close, snapshotId, refresh } = fixture(false);
  app.withLocalFiles = async (action) => action();
  app.setNotice = () => {};
  app.editorProject = {
    name: '工程',
    id: null,
    draftFingerprint: 'draft',
    save: async () => ({ id: 'saved', revision: 'r1' }),
  };
  const oldClip = access.clips[0].clipId;
  const operationId = crypto.randomUUID();
  const accepted = call('request_save_project', { operationId });
  await new Promise((resolve) => setImmediate(resolve));
  const nextId = crypto.randomUUID();
  const clips = captureMcpSelection(app, { kind: 'all' }).clips;
  refresh(nextId, clips, 'saved');
  assert.notEqual(snapshotId, nextId);
  assert.equal(call('get_operation', { operationId }).code, 'snapshot_stale');
  const completed = call('get_job', { snapshotId: nextId, jobId: accepted.jobId });
  assert.equal(completed.status, 'succeeded');
  assert.equal(call('get_operation', { snapshotId: nextId, operationId }).jobId, accepted.jobId);
  assert.equal(call('inspect_item', { snapshotId: nextId, clipId: oldClip }).code, 'snapshot_stale');
  assert.equal(call('inspect_item', { snapshotId: nextId, clipId: clips[0].clipId }).sourceStartFrame, 120);
  assert.equal(call('request_save_project', { snapshotId: nextId, operationId }).code, 'invalid_input');
  close();
});
test('工程状态只回报是否有片段、保存状态及当前任务，不暴露标题、路径或修订', async () => {
  const { call, app, close } = fixture(false, {}, async () => false, true);
  app.editorProject = { id: null, name: '私密工程', revision: '私密磁盘修订', dirty: false };
  assert.deepEqual(call('get_project_status'), {
    timelineEmpty: true,
    saveState: 'unsaved',
    activeJobId: null,
  });
  app.editorProject.dirty = true;
  assert.equal(call('get_project_status').saveState, 'modified');
  const { jobId } = call('request_save_project', { operationId: crypto.randomUUID() });
  assert.equal(call('get_project_status').activeJobId, jobId);
  await new Promise((resolve) => setImmediate(resolve));
  app.editorProject.id = 'disk-project';
  app.editorProject.dirty = false;
  assert.deepEqual(call('get_project_status'), {
    timelineEmpty: true,
    saveState: 'saved',
    activeJobId: null,
  });
  assert.equal(call('get_project_status', { path: '/private' }).code, 'invalid_input');
  close();
});
test('工程操作只转交桌面选择，拒绝宿主指定路径并保留原操作回执', async () => {
  let choose,
    events = [];
  const { call, access, app, close } = fixture(false, {
    requestProject: async (action, { signal, check, beforeStart }) => {
      events.push(action);
      if (
        !(await new Promise((resolve) => {
          choose = resolve;
        })) ||
        signal.aborted
      )
        return false;
      await check();
      beforeStart();
      events.push('桌面确认');
      return true;
    },
  });
  app.editorProject = { dirty: true };
  const operationId = crypto.randomUUID();
  assert.equal(
    call('request_project_action', { operationId, action: 'open', projectId: crypto.randomUUID() }).code,
    'invalid_input'
  );
  assert.equal(
    call('request_project_action', { operationId, action: 'open', path: '/private/project' }).code,
    'invalid_input'
  );
  assert.equal(call('request_project_action', { operationId, action: 'delete' }).code, 'invalid_input');
  assert.equal(call('request_project_action', { operationId, action: 'open' }).code, 'not_ready');
  assert.deepEqual(events, []);
  app.editorProject.dirty = false;
  const accepted = call('request_project_action', { operationId, action: 'open' });
  assert.equal(accepted.status, 'awaiting_confirmation');
  assert.equal(call('request_project_action', { operationId, action: 'open' }).jobId, accepted.jobId);
  assert.deepEqual(events, ['open']);
  choose(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(events, ['open', '桌面确认']);
  const job = call('get_operation', { operationId });
  assert.deepEqual(job, { ...accepted, status: 'succeeded' });
  assert.equal(access.receipts.get(operationId).status, 'succeeded');
  const nextId = crypto.randomUUID();
  call('request_project_action', { operationId: nextId, action: 'create' });
  close();
  choose(true);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(access.receipts.get(nextId).status, 'cancelled');
  assert.deepEqual(events, ['open', '桌面确认', 'create']);
});
test('批量导入素材需确认和系统选择，复制后追加轨道并在重新配对后可核对', async () => {
  let prompts = 0,
    picks = 0,
    notices = 0;
  const { call, app, access, close } = fixture(false, {}, async (_text, _doc, signal) => {
    prompts++;
    return !signal?.aborted;
  });
  app.withLocalFiles = async (action) => action();
  app.setAssets = (value) => {
    app.assets = value;
  };
  app.setTimeline = (value) => {
    app.timeline = value;
  };
  app.setNotice = () => {
    notices++;
  };
  app.setError = () => {
    throw Error('不应出现导入错误');
  };
  const video = {
    path: '/private/imported.mp4',
    name: '导入视频.mp4',
    kind: 'video',
    duration: 2,
    has_audio: true,
    sha256: 'e'.repeat(64),
    asset_id: 'e'.repeat(64) + '.mp4',
  };
  const audio = {
    path: '/private/imported.wav',
    name: '导入音频.wav',
    kind: 'audio',
    duration: 1,
    has_audio: true,
    sha256: 'f'.repeat(64),
    asset_id: 'f'.repeat(64) + '.wav',
  };
  app.chooseLibraryMediaFiles = async () => {
    picks++;
    return [video, audio];
  };
  const operationId = crypto.randomUUID();
  const job = call('request_import_media', { operationId });
  assert.equal(job.status, 'awaiting_confirmation');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_operation', { operationId }).status, 'succeeded');
  assert.equal(call('request_import_media', { operationId }).jobId, job.jobId);
  assert.deepEqual([prompts, picks, notices], [1, 1, 1]);
  assert.equal(app.timeline.clips.length, 3);
  assert.deepEqual(
    app.timeline.clips.slice(1).map((clip) => [clip.track, clip.start, clip.duration, clip.in]),
    [
      ['v1', 240, 60, 0],
      ['a1', 0, 30, 0],
    ]
  );
  assert.equal(
    new Set(
      Object.values(app.assets)
        .filter((item) => item.name.startsWith('导入'))
        .map((item) => item.asset_id)
    ).size,
    2
  );
  assert.equal(call('request_import_media', { operationId, path: '/private' }).code, 'invalid_input');
  assert.equal(call('get_operation', { operationId }).name, 'request_import_media');
  assert.equal(access.receipts.get(operationId).status, 'succeeded');
  close();
  const next = fixture(false, access);
  assert.equal(next.call('get_operation', { operationId }).historical, true);
  assert.equal(next.call('request_import_media', { operationId }).code, 'operation_unconfirmed');
});
test('取消系统素材选择不会改动工程，完成导入的历史回执和防重放按工程隔离', async () => {
  let picks = 0;
  const first = fixture(false, {}, async () => true);
  first.app.withLocalFiles = async (action) => action();
  first.app.setAssets = (value) => {
    first.app.assets = value;
  };
  first.app.setTimeline = (value) => {
    first.app.timeline = value;
  };
  first.app.setNotice = () => {};
  first.app.setError = () => {};
  first.app.chooseLibraryMediaFiles = async () => {
    picks++;
    return null;
  };
  const cancelled = first.call('request_import_media', { operationId: crypto.randomUUID() });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(first.call('get_job', { jobId: cancelled.jobId }).status, 'cancelled');
  assert.equal(picks, 1);
  assert.equal(first.app.timeline.clips.length, 1);
  first.close();

  const originalAccess = {
    receipts: new Map(),
    caller: 'host-one',
    project: 'project-one',
    workspace: 'account-one',
    script: false,
    clips: [],
  };
  const success = fixture(false, originalAccess, async () => true);
  success.app.withLocalFiles = async (action) => action();
  success.app.setAssets = (value) => {
    success.app.assets = value;
  };
  success.app.setTimeline = (value) => {
    success.app.timeline = value;
  };
  success.app.setNotice = () => {};
  success.app.setError = () => {};
  const file = {
    path: '/private/only.mp4',
    name: '唯一素材.mp4',
    kind: 'video',
    duration: 1,
    has_audio: true,
    sha256: 'd'.repeat(64),
    asset_id: 'd'.repeat(64) + '.mp4',
  };
  success.app.chooseLibraryMediaFiles = async () => [file];
  const operationId = crypto.randomUUID();
  success.call('request_import_media', { operationId });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(success.call('get_operation', { operationId }).status, 'succeeded');
  success.close();
  const next = fixture(false, originalAccess);
  const history = next.call('get_operation', { operationId });
  assert.deepEqual(history, {
    historical: true,
    operationId,
    name: 'request_import_media',
    status: 'succeeded',
  });
  assert.equal(next.call('request_import_media', { operationId }).code, 'operation_unconfirmed');
  const receiptSession = createOperationReceiptSession(() => true, {
    receipts: originalAccess.receipts,
    workspace: 'account-one',
    project: 'project-one',
  });
  assert.equal(
    receiptSession.call({ name: 'get_operation_receipt', arguments: { operationId } }).name,
    'request_import_media'
  );
  receiptSession.close();
});
test('工程保存需确认当前工程修订，取消或断开不写盘且成功后可按原操作号核对', async () => {
  let saves = 0,
    confirmations = 0;
  const { call, app, close, access } = fixture(false, {}, async (_text, _doc, signal) => {
    confirmations++;
    return !signal?.aborted;
  });
  app.withLocalFiles = async (action) => action();
  app.setNotice = () => {};
  app.editorProject = {
    name: '私密工程',
    id: null,
    draftFingerprint: 'draft-one',
    dirty: true,
    save: async () => {
      saves++;
      return { id: 'p1', revision: 'r1', speech_incomplete: false };
    },
  };
  const operationId = crypto.randomUUID();
  const job = call('request_save_project', { operationId });
  assert.equal(job.status, 'awaiting_confirmation');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_operation', { operationId }).status, 'succeeded');
  assert.deepEqual([saves, confirmations], [1, 1]);
  assert.equal(call('request_save_project', { operationId }).jobId, job.jobId);
  assert.equal(
    call('request_save_project', { operationId: crypto.randomUUID(), path: '/private' }).code,
    'invalid_input'
  );
  close();
  const next = fixture(false, access);
  assert.equal(next.call('get_operation', { operationId }).name, 'request_save_project');
  assert.equal(next.call('request_save_project', { operationId }).code, 'operation_unconfirmed');
  const cancelled = fixture(false, { receipts: new Map() }, async () => false);
  cancelled.app.withLocalFiles = async (action) => action();
  cancelled.app.editorProject = {
    name: '工程',
    id: null,
    draftFingerprint: 'draft-two',
    dirty: true,
    save: async () => {
      saves++;
      return { id: 'p2', revision: 'r2', speech_incomplete: false };
    },
  };
  const cancelledId = crypto.randomUUID();
  cancelled.call('request_save_project', { operationId: cancelledId });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(cancelled.call('get_operation', { operationId: cancelledId }).status, 'cancelled');
  assert.equal(saves, 1);
});
test('断开时挂起的导入和保存确认立即取消且不执行，失败写入保留待核对', async () => {
  for (const phase of ['import', 'save']) {
    let resume,
      signal,
      picks = 0,
      saves = 0;
    const pending = new Promise((resolve) => {
      resume = resolve;
    });
    const first = fixture(false, {}, async (_text, _doc, abort) => {
      signal = abort;
      return pending;
    });
    first.app.withLocalFiles = async (action) => action();
    first.app.setAssets = () => {};
    first.app.setTimeline = () => {};
    first.app.setNotice = () => {};
    first.app.setError = () => {};
    first.app.chooseLibraryMediaFiles = async () => {
      picks++;
      return [];
    };
    first.app.editorProject = {
      name: '工程',
      id: null,
      draftFingerprint: 'draft',
      dirty: true,
      save: async () => {
        saves++;
        return { id: 'p', revision: 'r', speech_incomplete: false };
      },
    };
    const operationId = crypto.randomUUID();
    if (phase === 'import') first.call('request_import_media', { operationId });
    else first.call('request_save_project', { operationId });
    await new Promise((resolve) => setImmediate(resolve));
    first.close();
    assert.equal(signal?.aborted, true, phase);
    assert.equal(first.access.receipts.get(operationId).status, 'cancelled', phase);
    resume(true);
    await new Promise((resolve) => setImmediate(resolve));
    assert.deepEqual([picks, saves], [0, 0], phase);
    const next = fixture(false, first.access);
    assert.equal(next.call('get_operation', { operationId }).status, 'cancelled', phase);
  }
  for (const [name, reason] of [
    ['request_import_media', 'import_unconfirmed'],
    ['request_save_project', 'save_unconfirmed'],
  ]) {
    const failed = fixture(false);
    failed.app.withLocalFiles = async (action) => action();
    failed.app.setAssets = () => {};
    failed.app.setTimeline = () => {};
    failed.app.setNotice = () => {};
    failed.app.setError = () => {};
    failed.app.chooseLibraryMediaFiles = async () => {
      throw Error('本机读写失败');
    };
    failed.app.editorProject = {
      name: '工程',
      id: null,
      draftFingerprint: 'draft',
      dirty: true,
      save: async () => {
        throw Error('本机读写失败');
      },
    };
    const operationId = crypto.randomUUID();
    const job = failed.call(name, { operationId });
    await new Promise((resolve) => setImmediate(resolve));
    const result = failed.call('get_job', { jobId: job.jobId });
    assert.equal(result.status, 'failed', name);
    assert.equal(result.reason, reason, name);
    assert.equal(failed.access.receipts.get(operationId).status, 'needs_reconciliation', name);
    failed.close();
  }
});

test('MCP 更新开始失败时不伪造完成，也不再调用 finish', async () => {
  let begins = 0;
  let finishes = 0;
  const failed = fixture(
    false,
    {
      update: {
        begin: async () => {
          begins++;
          throw Error('桌面正在保存');
        },
        expect() {
          throw Error('不应写入预期');
        },
        finish() {
          finishes++;
        },
        finishAndWait: async () => {
          throw Error('不应等待确认');
        },
      },
    },
    async () => true
  );
  failed.app.withLocalFiles = async (action) => action();
  failed.app.setNotice = () => {};
  failed.app.editorProject = {
    name: '工程',
    id: null,
    draftFingerprint: 'draft',
    dirty: true,
    save: async () => ({ id: 'project', revision: 'r1', speech_incomplete: false }),
  };
  const job = failed.call('request_save_project', { operationId: crypto.randomUUID() });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(failed.call('get_job', { jobId: job.jobId }).status, 'failed');
  assert.deepEqual([begins, finishes], [1, 0]);
  failed.close();
});

test('只入库同号按类型集合去重，延迟确认前不报告成功，新快照能核对', async () => {
  const name = 'request_local_media_import',
    operationId = crypto.randomUUID();
  const events = [];
  let release,
    next,
    requests = 0;
  const current = fixture(
    false,
    {
      sessionId: crypto.randomUUID(),
      requestLocalMedia: async (request) => {
        requests++;
        request.running();
        request.beforeStart();
        await request.apply({ lib_1: { name: '本地视频 01' } }, () => events.push('assets'));
        return { added: 1, duplicates: 2, failed: 0, skipped: 0 };
      },
      update: {
        begin: async (saving) => {
          assert.equal(saving, false);
          events.push('begin');
        },
        expect: (change) => {
          assert.deepEqual(Object.keys(change), ['assets']);
          events.push('expect');
        },
        finish: () => events.push('unexpected'),
        finishAndWait: () =>
          new Promise((resolve) => {
            release = resolve;
            events.push('waiting');
          }),
      },
    },
    async () => true,
    true
  );
  const args = { operationId, kinds: ['video', 'image'] };
  const first = current.call(name, args);
  assert.ok(first.jobId);
  assert.equal(
    current.call(name, { operationId: operationId.toUpperCase(), kinds: ['image', 'video'] }).jobId,
    first.jobId
  );
  assert.equal(current.call(name, { operationId, kinds: ['image'] }).code, 'invalid_input');
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests, 1);
  assert.deepEqual(events, ['begin', 'expect', 'assets', 'waiting']);
  assert.equal(current.call('get_job', { jobId: first.jobId }).status, 'running');
  assert.equal(current.call('cancel_job', { jobId: first.jobId }).code, 'permission_denied');
  assert.equal(current.access.receipts.get(operationId).status, 'needs_reconciliation');
  next = crypto.randomUUID();
  current.refresh(next, [], 'project-one');
  release();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(current.call('get_operation', { operationId }).code, 'snapshot_stale');
  const result = current.call('get_operation', { operationId, snapshotId: next });
  assert.equal(result.status, 'succeeded');
  assert.deepEqual(result.summary, { added: 1, duplicates: 2, failed: 0, skipped: 0 });
  assert.equal(current.access.receipts.get(operationId).status, 'succeeded');
  assert.equal(events.includes('unexpected'), false);
  assert.equal(current.call(name, { ...args, snapshotId: next }).code, 'invalid_input');
  assert.equal(requests, 1);
});

test('只入库拒绝路径和越权参数，区分无新增、拒绝、失败、断线与结果未知', async () => {
  const name = 'request_local_media_import';
  for (const scenario of ['duplicate', 'rejected', 'failed', 'copying', 'disconnected', 'unconfirmed']) {
    const operationId = crypto.randomUUID();
    let resolve,
      count = 0;
    const current = fixture(
      false,
      {
        sessionId: crypto.randomUUID(),
        requestLocalMedia: async (request) => {
          count++;
          if (scenario === 'rejected') return null;
          request.running();
          if (scenario === 'failed') throw Error('/private/path.mov');
          if (scenario === 'duplicate') return { added: 0, duplicates: 3, skipped: 0, failed: 0 };
          if (scenario !== 'copying') request.beforeStart();
          if (scenario === 'unconfirmed') throw Error('内部信息');
          await new Promise((done) => {
            resolve = done;
          });
          return null;
        },
        update: {
          begin: async () => assert.fail(),
          expect: () => assert.fail(),
          finish: () => assert.fail(),
          finishAndWait: async () => assert.fail(),
        },
      },
      async () => true,
      true
    );
    const args = { operationId, kinds: ['video'] };
    for (const fields of [
      { kinds: [] },
      { kinds: ['video', 'video'] },
      { kinds: ['file'] },
      { path: '/tmp' },
      { approved: true },
      { recursive: true },
    ]) {
      assert.equal(current.call(name, { ...args, ...fields }).code, 'invalid_input');
    }
    const job = current.call(name, args);
    assert.ok(job.jobId);
    await new Promise((done) => setImmediate(done));
    assert.equal(count, 1);
    if (resolve) {
      current.close();
      resolve();
      await new Promise((done) => setImmediate(done));
    } else {
      const result = current.call('get_operation', { operationId });
      assert.equal(
        result.status,
        scenario === 'duplicate' ? 'succeeded' : scenario === 'rejected' ? 'cancelled' : 'failed'
      );
      if (result.status === 'failed')
        assert.equal(result.reason, scenario === 'failed' ? 'import_failed' : 'import_unconfirmed');
      assert.doesNotMatch(JSON.stringify(result), /private|内部|path|\.mov/);
      current.close();
    }
    const historical = current.access.receipts.get(operationId);
    assert.equal(
      historical.status,
      ['disconnected', 'unconfirmed'].includes(scenario)
        ? 'needs_reconciliation'
        : scenario === 'duplicate'
          ? 'succeeded'
          : 'cancelled',
      scenario
    );
    assert.ok(Number.isFinite(historical.expires));
  }
});

test('成片复核只返回本次授权可见的有界质检摘要，非核验任务不携带报告', async () => {
  for (const script of [false, true]) {
    const { app, call } = fixture(script);
    const outputId = crypto.randomUUID();
    app.exportMovie = async () => outputId;
    const report = {
      version: 1,
      score: 52,
      frames: 240,
      fps: 30,
      offset: 0,
      checks: ['audio', 'captions', 'cuts'],
      truncated: false,
      issues: [
        { kind: 'caption_bounds', severity: 'review', startFrame: 1, endFrame: 2 },
        { kind: 'cut_speech', severity: 'review', startFrame: 4, endFrame: 7 },
        ...Array.from({ length: 10 }, (_, i) => ({
          kind: 'audio_peak',
          startFrame: 10 + i * 3,
          endFrame: 11 + i * 3,
          severity: 'warning',
        })),
      ],
    };
    app.exportReceipt = async () => ({
      frames: 240,
      outputId,
      audioSamples: 384000,
      subtitles: script,
      fullDecode: true,
      quality: report,
    });
    async function run(name, args = {}) {
      const operationId = crypto.randomUUID();
      const accepted = call(name, { ...args, operationId });
      await new Promise((resolve) => setImmediate(resolve));
      const row = call('get_job', { jobId: accepted.jobId });
      assert.equal(row.status, 'succeeded');
      return row;
    }
    assert.equal((await run('request_export')).quality, undefined);
    const { quality } = await run('verify_export', { outputId });
    assert.equal(quality.issues.length, 8);
    assert.equal(quality.truncated, true);
    assert.equal(quality.checks.includes('captions'), script);
    assert.equal(
      quality.issues.some((i) => i.kind === 'cut_speech'),
      script
    );
    assert.equal(quality.score, script ? 52 : 75);
    const list = call('list_jobs');
    assert.equal(list.items.filter((row) => row.quality).length, 1);
    report.issues[0].text = 'private';
    assert.equal((await run('verify_export', { outputId })).quality, undefined);
  }
});

test('list_jobs 小回执可取 50 条，满质检按双份响应的 64 KiB 上限连续翻页', async (t) => {
  const { app, call, close } = fixture(true);
  t.after(close);
  const outputId = crypto.randomUUID();
  const receipt = { outputId, frames: 432000, audioSamples: 691200000, subtitles: true, fullDecode: true };
  app.exportMovie = async () => outputId;
  app.exportReceipt = async () => receipt;
  const operations = Array.from({ length: 100 }, () => crypto.randomUUID());
  for (const [index, operationId] of operations.entries()) {
    if (index === 50)
      receipt.quality = {
        version: 1,
        score: 75,
        frames: receipt.frames,
        fps: 30,
        offset: 0,
        checks: ['picture', 'audio', 'sync', 'captions', 'cuts', 'mix', 'crop', 'repeat'],
        issues: Array(8).fill({
          kind: 'black_frames',
          startFrame: 431999,
          endFrame: 432000,
          severity: 'warning',
        }),
        truncated: true,
      };
    if (index === 0) call('request_export', { operationId });
    else call('verify_export', { operationId, outputId });
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(call('get_operation', { operationId }).status, 'succeeded');
  }
  assert.equal(call('list_jobs', { limit: 3 }).nextOffset, 3);
  const seen = [];
  let offset = 0;
  // 最长请求 ID 下，第 27 条满额回执会令这一帧超限。
  for (const count of [50, 26, 24]) {
    const page = call('list_jobs', { offset, limit: 50 });
    const result = {
      isError: false,
      content: [{ type: 'text', text: JSON.stringify(page) }],
      structuredContent: page,
    };
    const bytes = Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id: '\x01'.repeat(256), result })) + 1;
    assert.ok(bytes <= 65536, `offset=${offset}, ${bytes} bytes`);
    assert.equal(page.total, operations.length);
    assert.equal(page.items.length, count);
    for (const item of page.items) {
      assert.deepEqual(item.quality, offset === 0 ? undefined : receipt.quality);
      seen.push(item.operationId);
    }
    assert.equal(page.nextOffset, seen.length < operations.length ? seen.length : null);
    offset = page.nextOffset;
  }
  assert.deepEqual(seen, operations);
});

test('MCP 视觉候选用临时引用且只写候选，复用操作号且回执不泄露文字', async () => {
  const { call, app, editor, access, close } = fixture(true);
  app.timeline.tracks[1].name = '内部采访标题';
  const before = JSON.stringify(app);
  const { clipId } = access.clips[0];
  const operationId = crypto.randomUUID();
  const changes = [
    { type: 'grade', clipId, look: 'warm', intensity: 70 },
    { type: 'title', clipId, text: '私有标题', preset: 'badge' },
    { type: 'keyframe', clipId, channel: 'opacity', frame: 8, value: 80 },
  ];
  const job = call('preview_timeline', { operationId, changes });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_operation', { operationId }).status, 'succeeded');
  assert.equal(call('preview_timeline', { operationId, changes }).jobId, job.jobId);
  const result = call('review_edit', { candidateId: job.candidateId });
  assert.equal(result.review, 'requires_human_review');
  assert.doesNotMatch(JSON.stringify(result), /私有标题|secret|private/);
  const summary = call('get_candidate_summary', { candidateId: job.candidateId });
  assert.deepEqual(summary.affectedTracks, ['V1', '图文']);
  assert.doesNotMatch(JSON.stringify(summary), /内部采访标题|私有标题/);
  assert.equal(editor.result.plan.timeline.graphics[0].text, '私有标题');
  assert.equal(editor.result.plan.timeline.clips[0].effects.look, 'warm');
  assert.equal(editor.result.plan.timeline.clips[0].effects.keyframes.opacity[0].frame, 8);
  assert.equal(JSON.stringify(app), before);
  close();
});

test('桌面视觉任务先生成候选，拒绝过期编号、越界区域和未授权标签，取消后丢弃迟到结果', async (t) => {
  const session = fixture(false);
  const { call, app, editor, access } = session;
  const clipId = access.clips[0].clipId;
  const base = { operationId: crypto.randomUUID(), clipId, ratio: '9:16' };
  for (const bad of [{ ratio: '9:17' }, { pace: 'ultra' }, { path: 'secret.mov' }, { allowDownload: true }])
    assert.deepEqual(call('preview_reframe', { ...base, ...bad }), { code: 'invalid_input' });
  assert.deepEqual(call('preview_reframe', { ...base, clipId: crypto.randomUUID() }), {
    code: 'snapshot_stale',
  });
  const subject = { operationId: crypto.randomUUID(), clipId, effect: 'cutout', detector: 'object' };
  assert.deepEqual(call('preview_subject', subject), { code: 'invalid_input' });
  assert.deepEqual(call('preview_subject', { ...subject, region: { x: 3, y: 30, width: 15, height: 20 } }), {
    code: 'invalid_input',
  });
  assert.deepEqual(
    call('preview_subject', { ...subject, detector: 'portrait', effect: 'track_label', text: '主角' }),
    { code: 'permission_denied' }
  );
  const requests = [];
  visualBridge(t, app, requests);
  const job = call('preview_reframe', base);
  assert.equal(job.status, 'running');
  assert.equal(call('preview_reframe', base).jobId, job.jobId);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(requests.length, 1);
  assert.equal(requests[0].job.allowDownload, false);
  assert.equal(app.timeline.clips[0].effects, undefined);
  requests[0].finish({ track: { points: [{ frame: 120, x: 0.35, y: 0.5 }] }, samples: 10, uncertain: 0 });
  await new Promise((resolve) => setImmediate(resolve));
  const receipt = call('get_job', { jobId: job.jobId });
  assert.equal(receipt.status, 'succeeded');
  assert.equal(editor.result.plan.timeline.width / editor.result.plan.timeline.height, 9 / 16);
  assert.equal(call('review_edit', { candidateId: receipt.candidateId }).items[0].kind, 'reframe');
  assert.equal(app.timeline.clips[0].effects, undefined);
  const again = call('preview_reframe', { ...base, operationId: crypto.randomUUID() });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('cancel_job', { jobId: again.jobId }).status, 'cancelling');
  requests[1].finish({ track: { points: [{ frame: 120, x: 0.75, y: 0.27 }] }, samples: 10, uncertain: 0 });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_job', { jobId: again.jobId }).status, 'cancelled');
  assert.equal(editor.result.id, receipt.candidateId);
});
function visualBridge(t, app, requests) {
  const previous = globalThis.window;
  const events = new Map();
  globalThis.window = {
    __TAURI__: {
      event: {
        listen: async (name, callback) => {
          events.set(name, callback);
          return () => events.delete(name);
        },
      },
      core: {
        invoke: async (name, args) => {
          if (name === 'cancel_render') return;
          if (name !== 'start_render') throw Error('unexpected command');
          const job = args.job;
          const id = crypto.randomUUID();
          const finish = (data) =>
            events.get('visual-analysis-' + job.reviewKey)?.({
              payload: { type: 'visual-analysis', reviewKey: job.reviewKey, task_id: id, data },
            });
          requests.push({ job, finish });
          return id;
        },
      },
    },
  };
  t.after(() => {
    if (previous === undefined) delete globalThis.window;
    else globalThis.window = previous;
  });
  app.editorProject = { workspaceId: 'active' };
  app.compose = (_path, plan) => ({ kind: 'timeline', ...plan });
  app.withLocalFiles = async (action) => action();
  app.closePreview = async () => {};
}
test('桌面语义任务复用本次索引，分页不传向量或路径，刷新快照后立即失效', async (t) => {
  const { app, call, access, refresh } = fixture(false);
  const requests = [];
  visualBridge(t, app, requests);
  const assetId = access.clips[0].assetId;
  const operationId = crypto.randomUUID();
  const job = call('analyze_scenes', { operationId, assetIds: [assetId] });
  assert.equal(job.status, 'running');
  await new Promise((resolve) => setImmediate(resolve));
  const feature = Buffer.from(Float32Array.from({ length: 512 }, (_, i) => Number(i === 1)).buffer).toString(
    'base64'
  );
  assert.deepEqual(requests[0].job.request.ranges, [{ start: 120, end: 360 }]);
  requests[0].finish({
    scenes: [{ startFrame: 120, endFrame: 360, posterFrame: 165, labels: ['日落晚霞'], feature }],
  });
  await new Promise((resolve) => setImmediate(resolve));
  const read = call('read_scene_results', { jobId: job.jobId });
  assert.deepEqual(read.items, [
    { assetId, startFrame: 120, endFrame: 360, posterFrame: 165, labels: ['日落晚霞'] },
  ]);
  const search = call('search_assets', {
    indexJobId: job.jobId,
    query: '日落',
    operationId: crypto.randomUUID(),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests[1].job.assets, {});
  requests[1].finish({ feature });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('read_scene_results', { jobId: search.jobId }).items[0].score, 1);
  const snapshotId = crypto.randomUUID();
  refresh(snapshotId, access.clips, access.project);
  assert.deepEqual(call('read_scene_results', { snapshotId, jobId: job.jobId }), { code: 'snapshot_stale' });
});

test('仅画布比例变化时预演回执仍列出所有受影响的有画面轨道', async (t) => {
  const { app, access, call } = fixture(false);
  const requests = [];
  visualBridge(t, app, requests);
  app.timeline.width = 1920;
  app.timeline.height = 1080;
  const track = { points: [{ frame: 120, x: 0.35, y: 0.5 }] };
  app.timeline.clips[0].effects = { reframe: track };
  const job = call('preview_reframe', {
    operationId: crypto.randomUUID(),
    ratio: '9:16',
    clipId: access.clips[0].clipId,
  });
  await new Promise((resolve) => setImmediate(resolve));
  requests[0].finish({ track, samples: 1, uncertain: 0 });
  await new Promise((resolve) => setImmediate(resolve));
  const { candidateId } = call('get_job', { jobId: job.jobId });
  assert.deepEqual(call('get_candidate_summary', { candidateId }).affectedTracks, ['V1']);
});

test('仅音轨引用的视频不得分析，隐藏和未上轨区间不能拼进桌面视觉索引', async (t) => {
  const session = fixture(false);
  const { app, access, call, refresh } = session;
  const requests = [];
  visualBridge(t, app, requests);
  const [first] = app.timeline.clips;
  first.track = 'a1';
  first.detachedFrom = 'original';
  assert.deepEqual(
    call('analyze_scenes', { operationId: crypto.randomUUID(), assetIds: [access.clips[0].assetId] }),
    { code: 'snapshot_stale' }
  );
  assert.equal(requests.length, 0);
  first.track = 'v1';
  delete first.detachedFrom;
  app.timeline.clips = [
    { ...first, in: 15, duration: 15 },
    { ...first, id: 'b', start: 15, in: 26, duration: 20 },
    { ...first, id: 'h', in: 46, start: 35, duration: 50, disabled: true },
    { ...first, id: 'c', start: 85, in: 120, duration: 15 },
  ];
  const current = captureMcpSelection(app, { kind: 'all' });
  const snapshotId = crypto.randomUUID();
  refresh(snapshotId, current.clips, access.project);
  const job = call('analyze_scenes', { snapshotId, operationId: crypto.randomUUID() });
  assert.equal(job.status, 'running');
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests[0].job.request.ranges, [
    { start: 15, end: 46 },
    { start: 120, end: 135 },
  ]);
  requests[0].finish({ scenes: [] });
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_job', { snapshotId, jobId: job.jobId }).status, 'failed');
});

test('桌面 MCP 离线修补已存蒙版和设定取景点不启动模型，拒绝旧素材范围', async (t) => {
  const { app, access, call, editor } = fixture(true);
  const requests = [];
  visualBridge(t, app, requests);
  const clipId = access.clips[0].clipId;
  const clip = app.timeline.clips[0];
  const { encodeSubjectFrame, decodeSubjectFrame } =
    await import('../../packages/renderer/runtime/subjectMask.js');
  const old = encodeSubjectFrame(new Uint8Array(256));
  clip.effects = {
    subjectMask: {
      version: 1,
      start: 120,
      width: 16,
      height: 16,
      frames: new Array(240).fill(old),
      mode: 'cutout',
      inverted: false,
      feather: 0,
    },
  };
  const subject = {
    operationId: crypto.randomUUID(),
    clipId,
    detector: 'saved',
    effect: 'cutout',
    strokes: [{ frame: 2, radius: 2, mode: 'restore', points: [{ x: 50, y: 50 }] }],
  };
  assert.deepEqual(call('preview_subject', { ...subject, anchor: 1 }), { code: 'invalid_input' });
  const task = call('preview_subject', subject);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_job', { jobId: task.jobId }).status, 'succeeded');
  const mask = editor.result.plan.timeline.clips[0].effects.subjectMask;
  assert.equal(decodeSubjectFrame(mask.frames[2], 16, 16)[136], 255);
  assert.equal(clip.effects.subjectMask.frames[2], old);
  const framing = {
    operationId: crypto.randomUUID(),
    clipId,
    ratio: '9:16',
    focusPoints: [
      { frame: 0, x: 40, y: 50 },
      { frame: 15, x: 80, y: 60, cut: true },
    ],
  };
  assert.deepEqual(call('preview_reframe', { ...framing, focusPoints: [{ frame: 240, x: 0, y: 0 }] }), {
    code: 'invalid_input',
  });
  const reframe = call('preview_reframe', framing);
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(call('get_job', { jobId: reframe.jobId }).status, 'succeeded');
  assert.deepEqual(editor.result.plan.timeline.clips[0].effects.reframe.points, [
    { frame: 120, x: 0.4, y: 0.5 },
    { frame: 135, x: 0.8, y: 0.6, cut: true },
  ]);
  assert.equal(requests.length, 0);
});

test('桌面画面粗剪只发布当前快照的镜头证据，同号调用不重放，不授权正文时拒绝', async (t) => {
  const args = {
    mode: 'highlights',
    query: '舞蹈',
    targetSeconds: 2,
    indexJobId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
  };
  assert.deepEqual(fixture(false).call('preview_story_edit', args), { code: 'permission_denied' });
  const { app, editor, call, access } = fixture(true);
  const requests = [];
  visualBridge(t, app, requests);
  assert.deepEqual(call('preview_story_edit', args), { code: 'snapshot_stale' });
  const original = structuredClone(app.timeline);
  const job = call('analyze_scenes', { operationId: crypto.randomUUID() });
  await new Promise((resolve) => setImmediate(resolve));
  const feature = Buffer.from(Float32Array.from({ length: 512 }, (_, i) => Number(i === 1)).buffer).toString(
    'base64'
  );
  requests[0].finish({
    scenes: [{ startFrame: 120, endFrame: 360, posterFrame: 165, labels: ['室内人物'], feature }],
  });
  await new Promise((resolve) => setImmediate(resolve));
  args.indexJobId = job.jobId;
  assert.deepEqual(call('preview_story_edit', { ...args, shots: [] }), { code: 'invalid_input' });
  const story = call('preview_story_edit', args);
  assert.equal(story.status, 'running');
  assert.equal(call('preview_story_edit', args).jobId, story.jobId);
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests[1].job.request.queries, ['舞蹈']);
  assert.equal(requests[1].job.allowDownload, false);
  requests[1].finish({ features: [feature] });
  await new Promise((resolve) => setImmediate(resolve));
  const result = call('get_job', { jobId: story.jobId });
  assert.equal(result.status, 'succeeded');
  assert.equal(result.frames, 60);
  const summary = call('get_candidate_summary', { candidateId: result.candidateId });
  assert.deepEqual(summary.shots, [
    { assetId: access.clips[0].assetId, startFrame: 120, endFrame: 180, timelineFrame: 0, reason: 'query' },
  ]);
  assert.doesNotMatch(JSON.stringify(summary), /private|secret|feature|嗯|私密/);
  assert.equal(editor.result.plan.timeline.clips[0].duration, 60);
  assert.equal(call('review_edit', { candidateId: result.candidateId }).items[0].kind, 'highlights');
  assert.deepEqual(app.timeline, original);
});
test('桌面一键包装不需要索引，复用预览和撤销前候选，参数错误不能开工', async (t) => {
  const { app, editor, call } = fixture(true);
  const requests = [];
  visualBridge(t, app, requests);
  editor.measure = async (_timeline, clips) =>
    clips.map((clip) => ({ id: clip.id, integrated: -24, truePeak: -9 }));
  const args = {
    mode: 'finish',
    style: 'lively',
    title: '山野',
    audio: 'speech',
    operationId: crypto.randomUUID(),
  };
  assert.deepEqual(call('preview_story_edit', { ...args, indexJobId: crypto.randomUUID() }), {
    code: 'invalid_input',
  });
  const started = call('preview_story_edit', args);
  await new Promise((resolve) => setImmediate(resolve));
  const job = call('get_job', { jobId: started.jobId });
  assert.equal(job.status, 'succeeded');
  assert.equal(editor.result.plan.timeline.graphics[0].text, '山野');
  assert.equal(app.timeline.graphics, undefined);
  assert.equal(requests.length, 0);
  const info = call('get_candidate_summary', { candidateId: job.candidateId });
  assert.equal(info.affectedTracks.includes('图文'), true);
  assert.equal(info.affectedTracks.includes('主输出'), true);
  assert.equal(call('review_edit', { candidateId: job.candidateId }).canRequestApply, true);
});

test('桌面文稿空镜只从当前授权转写借用台词，审片和镜头依据都定位至变速成片帧', async (t) => {
  const { app, call, editor } = fixture(true);
  const requests = [];
  visualBridge(t, app, requests);
  app.speech = {
    captions: [{ start: 2, end: 3, text: '海边' }],
    unverified: [],
    words: [],
    silence: [],
    skipped: 0,
  };
  app.editing = normalizeEditing({ automation: { version: 1, points: [{ at: 0, speed: 2, gain: 1 }] } });
  const index = call('analyze_scenes', { operationId: crypto.randomUUID() });
  await new Promise((resolve) => setImmediate(resolve));
  const feature = Buffer.from(Float32Array.from({ length: 512 }, (_, i) => Number(i === 1)).buffer).toString(
    'base64'
  );
  requests[0].finish({
    scenes: [{ startFrame: 120, endFrame: 360, posterFrame: 300, labels: ['海边'], feature }],
  });
  await new Promise((resolve) => setImmediate(resolve));
  const story = call('preview_story_edit', {
    mode: 'broll',
    indexJobId: index.jobId,
    operationId: crypto.randomUUID(),
  });
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual(requests[1]?.job.request.queries, ['海边']);
  requests[1].finish({ features: [feature] });
  await new Promise((resolve) => setImmediate(resolve));
  const job = call('get_job', { jobId: story.jobId });
  assert.equal(job.status, 'succeeded');
  const candidateId = job.candidateId;
  const summary = call('get_candidate_summary', { candidateId });
  const review = call('review_edit', { candidateId });
  assert.equal(review.items[0].frame, 30);
  assert.equal(summary.shots[0].timelineFrame, 30);
  assert.equal(summary.shots[0].reason, 'caption');
  assert.doesNotMatch(JSON.stringify([summary, review]), /海边|feature|secret/);
  assert.deepEqual(editor.result.plan.editing.captions, []);
  assert.equal(editor.result.plan.timeline.clips[1].start, 60);
});
