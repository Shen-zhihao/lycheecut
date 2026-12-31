// 按真正交付给宿主的 JSON Schema 验证每个工具的样例、分页、拒绝与公开字段。
import test from 'node:test';
import assert from 'node:assert/strict';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import catalog from '../../contracts/mcp/v1/tools.json' with { type: 'json' };
import examples from '../../contracts/mcp/v1/examples.json' with { type: 'json' };

const ajv = addFormats(new Ajv({ strict: false, allErrors: true }));
test('工具清单不重复且单项定义能装入 64 KiB 的发现响应', () => {
  const names = catalog.map((tool) => tool.name).sort();
  assert.equal(new Set(names).size, catalog.length);
  assert.ok(examples.defaultTools.length);
  assert.equal(new Set(examples.defaultTools).size, examples.defaultTools.length);
  for (const name of examples.defaultTools) assert.ok(names.includes(name), name);
  for (const group of [examples.inputs, examples.outputs, examples.denied])
    assert.deepEqual(Object.keys(group).sort(), names);
  assert.deepEqual(examples.outputs.get_capabilities[0].actions.map((action) => action.name).sort(), names);
  for (const tool of catalog) {
    const wire = {
      jsonrpc: '2.0',
      id: String.fromCharCode(1).repeat(256),
      result: { tools: [tool], nextCursor: 'tools-100' },
    };
    assert.ok(Buffer.byteLength(JSON.stringify(wire)) < 65536, tool.name);
  }
});
test('宿主可从异步工具说明分辨未领取与回执未知，核验和取消也有核对指引', () => {
  for (const tool of catalog) {
    if (tool.annotations.readOnlyHint && tool.name !== 'verify_export') continue;
    assert.match(tool.description, /not_ready/, tool.name);
    assert.match(tool.description, /operation_unconfirmed/, tool.name);
    assert.match(tool.description, tool.name === 'cancel_job' ? /jobId/ : /operationId/, tool.name);
    assert.match(tool.description, /勿重发/, tool.name);
  }
});
test('配对状态自检只暴露连接阶段，不暴露授权详情', () => {
  const status = catalog.find((tool) => tool.name === 'get_connection_status');
  assert.ok(status);
  for (const step of ['固定配置', '等待连接', '一次性配置', 'unavailable', 'awaiting_approval', 'approved'])
    assert.ok(status.description.includes(step), step);
  const input = ajv.compile(status.inputSchema),
    output = ajv.compile(status.outputSchema);
  assert.equal(input({}), true);
  assert.equal(input({ waitMs: 30000 }), true);
  assert.equal(input({ waitMs: 30001 }), false);
  assert.equal(input({ snapshotId: crypto.randomUUID() }), false);
  for (const state of ['awaiting_approval', 'approved', 'unavailable']) {
    assert.equal(output({ status: state }), true);
    assert.equal(output({ status: state, projectId: crypto.randomUUID() }), false);
  }
});
test('空工程的上下文只接受整片零帧与空区间', () => {
  const output = ajv.compile(catalog.find((tool) => tool.name === 'get_edit_context').outputSchema);
  const context = {
    snapshotId: crypto.randomUUID(),
    revision: crypto.randomUUID(),
    kind: 'all',
    fps: 30,
    durationFrames: 0,
    ranges: [],
  };
  assert.equal(output(context), true);
  assert.equal(output({ ...context, kind: 'clip' }), false);
  assert.equal(output({ ...context, ranges: [{ startFrame: 0, endFrame: 1 }] }), false);
  assert.equal(output({ ...context, durationFrames: 1 }), false);
});
test('本地字幕候选可同时指定样式，拒绝非法颜色或额外字段', () => {
  const validate = ajv.compile(catalog.find((tool) => tool.name === 'preview_transcript_edits').inputSchema);
  const args = {
    snapshotId: crypto.randomUUID(),
    operationId: crypto.randomUUID(),
    transcriptId: crypto.randomUUID(),
  };
  assert.equal(
    validate({ ...args, style: { color: '#ffffff', outlineColor: '#000000', outlineWidth: 3 } }),
    true
  );
  for (const style of [{}, { path: '/private' }, { color: 'transparent' }, { outlineWidth: 13 }]) {
    assert.equal(validate({ ...args, style }), false);
  }
});
test('历史回执工具仅收单个操作号并返回最小四字段', () => {
  const receipt = catalog.find((tool) => tool.name === 'get_operation_receipt');
  assert.ok(receipt);
  const input = ajv.compile(receipt.inputSchema),
    output = ajv.compile(receipt.outputSchema);
  const operationId = crypto.randomUUID();
  assert.equal(input({ operationId }), true);
  assert.equal(input({ operationId, snapshotId: crypto.randomUUID() }), false);
  const row = { operationId, name: 'request_export', historical: true, status: 'needs_reconciliation' };
  assert.equal(output(row), true);
  assert.equal(output({ ...row, outputId: crypto.randomUUID() }), false);
  assert.equal(examples.defaultTools.includes('get_operation_receipt'), false);
});
test('工具说明区分整片自动转写、指定停顿前置条件和导出选址', () => {
  const description = (name) => catalog.find((tool) => tool.name === name).description;
  assert.match(description('detect_pauses'), /无字幕.*transcribe_media/);
  assert.match(description('detect_pauses'), /2 帧/);
  assert.match(description('auto_edit'), /必要时先转写/);
  assert.match(description('request_export'), /awaiting_confirmation.*选址.*running/);
  assert.match(description('request_export'), /outputPath/);
  assert.match(description('request_import_media'), /filePaths/);
  const exportInput = ajv.compile(catalog.find((tool) => tool.name === 'request_export').inputSchema);
  assert.equal(
    exportInput({
      snapshotId: crypto.randomUUID(),
      operationId: crypto.randomUUID(),
      outputPath: '/tmp/result.mp4',
    }),
    true
  );
});
test('审片保留项必须带与状态一致的保留原因', () => {
  const review = catalog.find((tool) => tool.name === 'review_edit');
  const validate = ajv.compile(review.outputSchema);
  const base = {
    status: 'succeeded',
    items: [],
    total: 0,
    nextOffset: null,
    candidateId: crypto.randomUUID(),
    sourceFrames: 96,
    frames: 96,
    canRequestApply: false,
    skipped: 0,
    aligned: false,
    visualFindings: 0,
    music: 'absent',
    expiresAt: '2026-12-17T12:00:00Z',
  };
  const row = {
    index: 0,
    status: 'preserved',
    start: 30,
    end: 66,
    outputFrame: 30,
    attempts: [{ start: 36, end: 60, tail: 'clipped', head: 'clear' }],
    reason: 'audio_content',
  };
  assert.equal(validate({ ...base, items: [row], total: 1 }), true);
  const missing = { ...row };
  delete missing.reason;
  assert.equal(validate({ ...base, items: [missing], total: 1 }), false);
  assert.equal(validate({ ...base, items: [{ ...row, reason: 'other' }], total: 1 }), false);
  const passed = {
    index: 0,
    status: 'passed',
    start: 30,
    end: 66,
    outputFrame: 30,
    attempts: [{ start: 36, end: 60, tail: 'clear', head: 'clear' }],
  };
  assert.equal(validate({ ...base, items: [passed], total: 1 }), true);
  assert.equal(validate({ ...base, items: [{ ...passed, reason: 'clipped' }], total: 1 }), false);
});
test('整片选镜和自动包装只扩展审片结果类别，不能作为时间线编辑指令', () => {
  const review = catalog.find((tool) => tool.name === 'review_edit');
  const input = ajv.compile(review.inputSchema);
  const output = ajv.compile(review.outputSchema);
  const timeline = ajv.compile(catalog.find((tool) => tool.name === 'preview_timeline').inputSchema);
  const sample = examples.outputs.review_edit.find((row) => row.review === 'requires_human_review');
  const kinds = ['highlights', 'broll', 'motion', 'audio', 'limiter', 'duck'];
  const items = kinds.map((kind, frame) => ({ kind, frame }));
  assert.ok(output({ ...sample, items, total: items.length }), ajv.errorsText(output.errors));
  for (const kind of kinds) {
    assert.equal(input({ ...examples.inputs.review_edit, kind }), false, kind);
    assert.equal(
      timeline({ ...examples.inputs.preview_timeline, changes: [{ type: kind, frame: 0 }] }),
      false,
      kind
    );
  }
  for (const invalid of [
    { kind: 'finish', frame: 0 },
    { kind: 'motion' },
    { kind: 'audio', frame: -1 },
    { kind: 'limiter', frame: 1.5 },
    { kind: 'duck', frame: 0, label: '内部说明' },
    { kind: 'broll', frame: 0, path: '/private' },
  ])
    assert.equal(output({ ...sample, items: [invalid] }), false);
});
test('按词语义预演只接受可靠词编号，词时码正文输出受保护标记约束', () => {
  const preview = catalog.find((tool) => tool.name === 'preview_timeline');
  const timings = catalog.find((tool) => tool.name === 'read_word_timings');
  const input = ajv.compile(preview.inputSchema),
    output = ajv.compile(timings.outputSchema);
  const snapshotId = crypto.randomUUID(),
    operationId = crypto.randomUUID();
  const transcriptId = crypto.randomUUID();
  const changes = [{ type: 'cut_words', transcriptId, reason: 'filler', wordIds: ['w1', 'w2'] }];
  assert.equal(input({ snapshotId, operationId, changes }), true);
  for (const invalid of [
    { ...changes[0], wordIds: [] },
    { ...changes[0], wordIds: ['w0'] },
    { ...changes[0], wordIds: ['w1'], extra: true },
    { ...changes[0], reason: 'other' },
    { type: 'cut_words', reason: 'filler', wordIds: ['w1'] },
    { ...changes[0], transcriptId: 'not-a-uuid' },
  ])
    assert.equal(input({ snapshotId, operationId, changes: [invalid] }), false);
  assert.equal(
    output({
      status: 'succeeded',
      total: 1,
      nextOffset: null,
      items: [
        {
          wordId: 'w1',
          captionId: 's1',
          startFrame: 0,
          endFrame: 15,
          level: 'token',
          text: '三万元',
          protected: 'amount',
        },
      ],
    }),
    true
  );
  assert.equal(
    output({
      status: 'succeeded',
      total: 1,
      nextOffset: null,
      items: [
        {
          wordId: 'w1',
          captionId: 's1',
          startFrame: 0,
          endFrame: 15,
          level: 'token',
          text: '三万元',
          protected: 'other',
        },
      ],
    }),
    false
  );
});
test('字幕样式和本地转写写回候选拒绝额外字段与越界样式', () => {
  const names = ['inspect_caption_settings', 'preview_caption_style', 'preview_transcript_edits'];
  for (const name of names)
    assert.ok(
      catalog.some((tool) => tool.name === name),
      name
    );
  const settings = catalog.find((tool) => tool.name === 'inspect_caption_settings');
  const settingsInput = ajv.compile(settings.inputSchema),
    settingsOutput = ajv.compile(settings.outputSchema);
  const snapshotId = crypto.randomUUID();
  assert.equal(settingsInput({ snapshotId }), true);
  assert.equal(settingsInput({ snapshotId, path: '/tmp' }), false);
  assert.equal(
    settingsOutput({
      status: 'succeeded',
      visible: true,
      captionCount: 2,
      style: {
        fontSize: 48,
        color: '#ffffff',
        x: 50,
        y: 88,
        outlineWidth: 3,
        outlineColor: '#000000',
        background: false,
      },
    }),
    true
  );
  assert.equal(
    settingsOutput({
      status: 'succeeded',
      visible: true,
      captionCount: 2,
      text: '禁止返回正文',
      style: {
        fontSize: 48,
        color: '#ffffff',
        x: 50,
        y: 88,
        outlineWidth: 3,
        outlineColor: '#000000',
        background: false,
      },
    }),
    false
  );

  const style = catalog.find((tool) => tool.name === 'preview_caption_style');
  const styleInput = ajv.compile(style.inputSchema);
  const operationId = crypto.randomUUID();
  assert.equal(styleInput({ snapshotId, operationId, style: { fontSize: 56, y: 80 } }), true);
  assert.equal(styleInput({ snapshotId, operationId, visible: false }), true);
  for (const invalid of [
    { snapshotId, operationId },
    { snapshotId, operationId, style: {} },
    { snapshotId, operationId, style: { fontSize: 121 } },
    { snapshotId, operationId, style: { color: 'white' } },
    { snapshotId, operationId, style: { outlineWidth: -1 } },
    { snapshotId, operationId, visible: 'yes' },
    { snapshotId, operationId, visible: true, path: '/tmp' },
    { snapshotId, operationId, style: { fontSize: 56, extra: true } },
  ])
    assert.equal(styleInput(invalid), false);
  const transcript = catalog.find((tool) => tool.name === 'preview_transcript_edits');
  const transcriptInput = ajv.compile(transcript.inputSchema);
  const transcriptId = crypto.randomUUID();
  assert.equal(transcriptInput({ snapshotId, operationId, transcriptId }), true);
  assert.equal(transcriptInput({ snapshotId, operationId }), false);
  assert.equal(transcriptInput({ snapshotId, operationId, transcriptId, text: '禁止提交正文' }), false);
});
test('素材批量导入和工程保存只接受快照与操作号，写入失败保留核对语义', () => {
  const snapshotId = crypto.randomUUID(),
    operationId = crypto.randomUUID();
  for (const [name, reason] of [
    ['request_import_media', 'import_unconfirmed'],
    ['request_save_project', 'save_unconfirmed'],
  ]) {
    const tool = catalog.find((item) => item.name === name);
    assert.ok(tool, name);
    const input = ajv.compile(tool.inputSchema),
      output = ajv.compile(tool.outputSchema);
    assert.equal(input({ snapshotId, operationId }), true);
    assert.equal(input({ snapshotId, operationId, path: '/tmp' }), false);
    if (name === 'request_import_media')
      assert.equal(input({ snapshotId, operationId, filePaths: ['/tmp/clip.mp4'] }), true);
    assert.equal(input({ snapshotId }), false);
    const base = { name, jobId: crypto.randomUUID(), operationId, status: 'awaiting_confirmation' };
    assert.equal(output(base), true);
    assert.equal(output({ ...base, status: 'succeeded' }), true);
    assert.equal(output({ ...base, status: 'failed', reason }), true);
    assert.equal(output({ ...base, status: 'failed', reason: 'apply_unconfirmed' }), false);
    assert.equal(output({ ...base, status: 'failed' }), false);
    assert.equal(output({ ...base, path: '/tmp' }), false);
  }
  const receipt = ajv.compile(catalog.find((item) => item.name === 'get_operation_receipt').outputSchema);
  for (const name of [
    'request_apply_edits',
    'request_export',
    'request_import_media',
    'request_save_project',
    'request_project_action',
  ]) {
    assert.equal(receipt({ operationId, name, historical: true, status: 'succeeded' }), true, name);
  }
});
for (const { name, inputSchema, outputSchema } of catalog) {
  test(name + ' 的输入输出、错误和脱敏样例符合契约', () => {
    const input = ajv.compile(inputSchema),
      output = ajv.compile(outputSchema);
    const args = examples.inputs[name];
    assert.ok(input(args), ajv.errorsText(input.errors));
    assert.equal(input({ ...args, path: '/tmp' }), false);
    const cases = examples.outputs[name];
    assert.ok(cases.length);
    for (const row of cases) {
      assert.ok(output(row), ajv.errorsText(output.errors));
      assert.equal(output({ ...row, token: 'private' }), false);
      if (row.items && 'nextOffset' in row) {
        assert.equal(output({ ...row, nextOffset: -1 }), false);
        assert.equal(output({ ...row, items: Array(51).fill(row.items[0]) }), false);
      }
    }
    const denial = examples.denied[name];
    assert.equal(input(denial.arguments), false);
    assert.equal(denial.code, 'invalid_input');
  });
}
test('两种列表必须同时提供起止帧', () => {
  for (const name of ['read_timeline', 'list_assets']) {
    const check = ajv.compile(catalog.find((t) => t.name === name).inputSchema);
    const { snapshotId } = examples.inputs[name];
    assert.equal(check({ snapshotId }), true);
    assert.equal(check({ snapshotId, startFrame: 0, endFrame: 15 }), true);
    assert.equal(check({ snapshotId, startFrame: 0 }), false);
    assert.equal(check({ snapshotId, endFrame: 15 }), false);
  }
});
test('异步操作的直接回执和所有查询入口都按动作与终态校验证据', () => {
  const compile = (name) => ajv.compile(catalog.find((tool) => tool.name === name).outputSchema);
  const checks = [
    ['get_job', (job) => ({ ...job, stage: job.status })],
    ['get_operation', (job) => job],
    ['list_jobs', (job) => ({ status: 'succeeded', items: [job], total: 1, nextOffset: null })],
  ];
  for (const name of [
    'auto_edit',
    'preview_timeline',
    'preview_edits',
    'preview_caption_style',
    'preview_transcript_edits',
    'preview_splits',
    'preview_subject',
    'preview_reframe',
    'preview_story_edit',
    'transcribe_media',
    'request_apply_edits',
    'request_import_media',
    'request_save_project',
    'request_project_action',
    'request_export',
    'verify_export',
  ]) {
    const succeeded = examples.outputs[name].find((row) => row.status === 'succeeded');
    const { operationId, jobId } = succeeded;
    const base = { name, operationId, jobId };
    for (const [endpoint, wrap] of [...checks, [name, (job) => job]]) {
      const validate = compile(endpoint);
      assert.ok(validate(wrap(succeeded)), endpoint + name);
      for (const field of Object.keys(succeeded).filter(
        (key) => !['name', 'operationId', 'jobId', 'status'].includes(key)
      )) {
        const copy = { ...succeeded };
        delete copy[field];
        assert.equal(validate(wrap(copy)), false, endpoint + ' ' + name + ' missing ' + field);
      }
      for (const invalid of [
        { ...base, status: 'failed' },
        { ...base, status: 'running', reason: 'preview_failed' },
        { ...base, status: 'cancelled', outputId: crypto.randomUUID() },
      ]) {
        assert.equal(validate(wrap(invalid)), false, endpoint + ' ' + name);
      }
      if (name === 'transcribe_media')
        assert.equal(validate(wrap({ ...succeeded, outputId: crypto.randomUUID() })), false);
      if (name === 'preview_story_edit') {
        for (const status of ['running', 'cancelling', 'cancelled'])
          assert.ok(validate(wrap({ ...base, status })), endpoint + ' ' + status);
        assert.ok(validate(wrap({ ...base, status: 'failed', reason: 'preview_failed' })), endpoint);
        assert.equal(validate(wrap({ ...base, status: 'failed', reason: 'export_failed' })), false);
        for (const extra of [{ shots: [] }, { path: '/private' }, { title: '标题' }, { query: '海边' }])
          assert.equal(validate(wrap({ ...succeeded, ...extra })), false, endpoint);
      }
    }
  }
  assert.equal(
    compile('cancel_job')({ ...examples.outputs.cancel_job[0], outputId: crypto.randomUUID() }),
    false
  );
});
test('高光、空镜按模式使用索引和时长，收尾至少指定一项设置，重构参数依赖画幅', () => {
  const validate = ajv.compile(catalog.find((tool) => tool.name === 'preview_story_edit').inputSchema);
  const { snapshotId, operationId, indexJobId } = examples.inputs.preview_story_edit;
  const base = { snapshotId, operationId };
  const highlights = { ...base, mode: 'highlights', indexJobId };
  const broll = { ...base, mode: 'broll', indexJobId };
  const finish = { ...base, mode: 'finish' };
  const settings = {
    style: ['clean', 'cinema', 'lively'],
    title: ['片头'],
    look: ['neutral', 'cinema', 'warm', 'cool', 'mono'],
    audio: ['speech', 'balanced'],
    ratio: ['9:16', '16:9', '3:4', '4:3', '1:1', '4:5'],
  };
  for (const args of [highlights, broll]) {
    assert.ok(validate(args));
    assert.equal(validate({ ...args, indexJobId: undefined }), false);
    for (const shotSeconds of [1, 12]) assert.ok(validate({ ...args, shotSeconds, query: '海' }));
    for (const shotSeconds of [0, 13, 2.5, '1', null])
      assert.equal(validate({ ...args, shotSeconds }), false);
  }
  for (const targetSeconds of [1, 600])
    for (const order of ['relevance', 'source']) assert.ok(validate({ ...highlights, targetSeconds, order }));
  for (const targetSeconds of [0, 601, 1.5, '1', null])
    assert.equal(validate({ ...highlights, targetSeconds }), false);
  assert.equal(validate({ ...highlights, order: 'random' }), false);
  assert.equal(validate({ ...broll, targetSeconds: 1 }), false);
  assert.equal(validate({ ...broll, order: 'relevance' }), false);
  assert.equal(validate(finish), false);
  for (const extra of [
    { indexJobId },
    { query: '海' },
    { shotSeconds: 1 },
    { targetSeconds: 1 },
    { order: 'source' },
  ])
    assert.equal(validate({ ...finish, audio: 'speech', ...extra }), false);
  for (const args of [highlights, broll, finish]) {
    for (const [field, values] of Object.entries(settings)) {
      for (const value of values) assert.ok(validate({ ...args, [field]: value }), field + ' ' + value);
      assert.equal(validate({ ...args, [field]: null }), false, field);
      if (field !== 'title') assert.equal(validate({ ...args, [field]: 'other' }), false, field);
    }
    const styled = { ...args, style: 'clean' };
    for (const detector of ['portrait', 'object']) {
      for (const pace of ['steady', 'normal', 'fast'])
        assert.ok(validate({ ...styled, ratio: '4:5', detector, pace }));
    }
    for (const option of [{ detector: 'portrait' }, { pace: 'normal' }]) {
      assert.ok(validate({ ...styled, ratio: '1:1', ...option }));
      assert.equal(validate({ ...styled, ...option }), false);
    }
    for (const extra of [
      { detector: 'saved' },
      { pace: 'slow' },
      { clipId: operationId },
      { focusPoints: [] },
      { path: '/private' },
      { model: 'other' },
      { allowDownload: true },
      { userConfirmed: true },
      { assetIds: [] },
      { shots: [] },
      { text: '正文' },
      { transcriptId: operationId },
    ])
      assert.equal(validate({ ...styled, ratio: '1:1', ...extra }), false, JSON.stringify(extra));
  }
});
test('选镜与收尾只接受标准 UUID 和非空 Unicode 文本，拒绝控制字符与无效代理项', () => {
  const validate = ajv.compile(catalog.find((tool) => tool.name === 'preview_story_edit').inputSchema);
  const args = examples.inputs.preview_story_edit;
  for (const invalid of [null, [], {}, 'highlights', { ...args, mode: 'edit' }])
    assert.equal(validate(invalid), false);
  for (const field of ['snapshotId', 'operationId', 'mode', 'indexJobId']) {
    const missing = { ...args };
    delete missing[field];
    assert.equal(validate(missing), false, field);
    if (field === 'mode') continue;
    assert.ok(validate({ ...args, [field]: args[field].toUpperCase() }));
    for (const invalid of [null, 1, 'bad', 'urn:uuid:' + args[field], args[field].replaceAll('-', '')])
      assert.equal(validate({ ...args, [field]: invalid }), false, field);
  }
  for (const [field, limit] of [
    ['query', 120],
    ['title', 60],
  ]) {
    for (const value of ['字', '🎬'.repeat(limit)]) assert.ok(validate({ ...args, [field]: value }));
    for (const value of [
      '',
      '　 ',
      '字\n',
      '\u0000字',
      '字\u001f',
      '字\u007f',
      '字\u0085',
      '字\u009f',
      '\ud800',
      '\udfff',
      '🎬'.repeat(limit + 1),
      1,
      null,
    ])
      assert.equal(validate({ ...args, [field]: value }), false, field + ' ' + JSON.stringify(value));
  }
});
test('整片选镜与收尾可按任务号取消，不进入默认授权或跨连接历史核对', () => {
  const name = 'preview_story_edit';
  const compile = (endpoint) => ajv.compile(catalog.find((tool) => tool.name === endpoint).outputSchema);
  assert.equal(examples.defaultTools.includes(name), false);
  const running = examples.outputs[name].find((row) => row.status === 'running');
  const cancelling = { ...running, status: 'cancelling', stage: 'cancelling' };
  assert.ok(compile('cancel_job')(cancelling));
  assert.equal(compile('cancel_job')({ ...cancelling, shots: [] }), false);
  const historical = { name, operationId: running.operationId, historical: true, status: 'succeeded' };
  for (const endpoint of ['get_operation_receipt', 'get_operation'])
    assert.equal(compile(endpoint)(historical), false, endpoint);
});
test('回执不能用缺字段的成功状态冒充操作结果或携带旧快照内容', () => {
  for (const { name, outputSchema } of catalog.filter((tool) => !examples.defaultTools.includes(tool.name))) {
    const output = ajv.compile(outputSchema);
    assert.equal(output({ status: 'succeeded' }), false, name);
    if (name === 'get_operation') {
      const historical = examples.outputs[name].find((row) => row.historical);
      assert.ok(historical);
      assert.equal(output({ ...historical, outputId: crypto.randomUUID() }), false);
    }
  }
});

test('本机授权导入严格限制输入、当前连接计数和跨连接最小回执', () => {
  const name = 'request_local_media_import';
  const tool = catalog.find((item) => item.name === name);
  assert.ok(tool);
  const input = ajv.compile(tool.inputSchema);
  const snapshotId = crypto.randomUUID(),
    operationId = crypto.randomUUID();
  const args = { operationId, snapshotId, kinds: ['video', 'image'] };
  assert.ok(input(args));
  for (const patch of [
    { kinds: [] },
    { kinds: ['video', 'video'] },
    { kinds: ['text'] },
    { path: '/tmp' },
    { recursive: true },
    { approved: true },
    { grantId: crypto.randomUUID() },
    { sessionId: crypto.randomUUID() },
    { snapshotId: 'broken' },
  ])
    assert.equal(input({ ...args, ...patch }), false);
  const summary = { added: 1, duplicates: 2, skipped: 0, failed: 1 };
  const job = { name, operationId, jobId: crypto.randomUUID(), status: 'succeeded', summary };
  for (const endpoint of [name, 'get_job', 'get_operation', 'list_jobs']) {
    const validate = ajv.compile(catalog.find((tool) => tool.name === endpoint).outputSchema);
    const check = (item) =>
      validate(
        endpoint === 'get_job'
          ? { ...item, stage: item.status }
          : endpoint === 'list_jobs'
            ? { status: 'succeeded', items: [item], nextOffset: null, total: 1 }
            : item
      );
    assert.ok(check(job), endpoint);
    for (const reason of ['import_failed', 'import_unconfirmed'])
      assert.ok(check({ name, operationId, jobId: job.jobId, status: 'failed', reason }));
    for (const invalid of [
      { added: -1 },
      { failed: 1.5 },
      { filename: 'private.mp4' },
      { skipped: undefined },
    ])
      assert.equal(check({ ...job, summary: { ...summary, ...invalid } }), false);
    assert.equal(check({ ...job, status: 'running' }), false);
    assert.equal(check({ ...job, summary: undefined }), false);
  }
  const receipt = ajv.compile(catalog.find((tool) => tool.name === 'get_operation_receipt').outputSchema);
  const row = { historical: true, operationId, name, status: 'succeeded' };
  assert.ok(receipt(row));
  assert.equal(receipt({ ...row, summary }), false);
});

test('视觉预演只接受明确的调色、转场、标题与关键帧参数', () => {
  const input = ajv.compile(catalog.find((tool) => tool.name === 'preview_timeline').inputSchema);
  const snapshotId = crypto.randomUUID();
  const clipId = crypto.randomUUID();
  const base = { snapshotId, operationId: crypto.randomUUID() };
  const changes = [
    { type: 'grade', clipId, look: 'cinema', intensity: 78 },
    { type: 'title', clipId, preset: 'title', text: '演示标题' },
    { type: 'transition', clipId, style: 'dissolve', frames: 12 },
    { type: 'keyframe', clipId, channel: 'scale', frame: 10, value: 125 },
  ];
  assert.ok(input({ ...base, changes }), JSON.stringify(input.errors));
  for (const change of [
    { ...changes[0], look: 'custom' },
    { ...changes[1], text: '  ' },
    { ...changes[2], frames: 0 },
    { ...changes[3], channel: 'opacity', value: 120 },
    { ...changes[3], frame: -1 },
    { ...changes[1], path: 'unexpected' },
  ])
    assert.ok(!input({ ...base, changes: [change] }));
});
