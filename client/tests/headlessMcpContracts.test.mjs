// 使用合成参数和回执验证独立无界面契约，不启动服务或访问真实工程。
import assert from 'node:assert/strict';
import test from 'node:test';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import catalog from '../../contracts/mcp/headless/v1/tools.json' with { type: 'json' };
import examples from '../../contracts/mcp/headless/v1/examples.json' with { type: 'json' };
import desktop from '../../contracts/mcp/v1/tools.json' with { type: 'json' };
import desktopExamples from '../../contracts/mcp/v1/examples.json' with { type: 'json' };

const validator = new Ajv({ strict: true });
addFormats(validator);

const tools = new Map(catalog.map((tool) => [tool.name, tool]));
const inputFor = (name) => validator.compile(tools.get(name).inputSchema);
const outputFor = (name) => validator.compile(tools.get(name).outputSchema);
const snapshotId = examples.read_timeline.arguments.snapshotId;
const clipId = snapshotId + '-0';
const operationId = examples.create_project.arguments.operationId;
const jobId = examples.get_job.arguments.jobId;
const candidateId = examples.review_edit.arguments.candidateId;
const queries = ['get_job', 'get_operation', 'list_jobs'];

test('通用 MCP SDK 发现工具时要求输入和输出显式声明为对象，包括 oneOf 联合结果', () => {
  for (const tool of [...desktop, ...catalog]) {
    assert.equal(tool.inputSchema.type, 'object', tool.name + ' inputSchema');
    assert.equal(tool.outputSchema.type, 'object', tool.name + ' outputSchema');
  }
});

function checkJob(row, expected) {
  for (const name of [row.name, ...queries]) {
    const payload = name === 'list_jobs' ? { items: [row], nextOffset: null } : row;
    const validate = outputFor(name);
    assert.equal(
      validate(payload),
      expected,
      name + ' 未正确校验 ' + row.name + ' 的 ' + row.status + ' 回执'
    );
  }
}

test('无界面工程工具单独声明写权限，原模式不提供工程列表', () => {
  const writes = [
    'inspect_source',
    'preview_montage',
    'review_montage',
    'create_project',
    'open_project',
    'duplicate_project',
    'save_draft_copy',
    'request_save_project',
    'request_import_media',
    'cancel_job',
    'transcribe_media',
    'auto_edit',
    'preview_edits',
    'preview_caption_style',
    'preview_transcript_edits',
    'preview_timeline',
    'render_preview',
    'request_export',
    'verify_export',
    'request_apply_edits',
    'open_in_desktop',
    'preview_splits',
    'analyze_scenes',
    'search_assets',
    'preview_subject',
    'preview_reframe',
    'preview_story_edit',
    'request_local_media_import',
    'request_project_action',
  ];
  assert.equal(catalog.length, 58);
  assert.equal(tools.size, catalog.length);
  assert.deepEqual(Object.keys(examples).sort(), [...tools.keys()].sort());
  assert.equal(
    desktop.some((tool) => tool.name === 'list_projects'),
    false
  );
  assert.equal(desktop.length, 43);
  for (const { name } of desktop) assert.ok(tools.has(name), name);
  for (const tool of catalog) {
    assert.equal(tool.annotations.readOnlyHint, !writes.includes(tool.name));
    for (const key of ['readOnlyHint', 'destructiveHint', 'idempotentHint', 'openWorldHint'])
      assert.equal(typeof tool.annotations[key], 'boolean', tool.name + '.' + key);
    assert.equal(tool.annotations.idempotentHint, tool.name !== 'cancel_job');
    assert.equal(
      tool.annotations.destructiveHint,
      ['request_apply_edits', 'request_save_project'].includes(tool.name)
    );
    assert.equal(tool.inputSchema.additionalProperties, false);
    assert.ok(tool.description);
    const input = validator.compile(tool.inputSchema);
    const output = validator.compile(tool.outputSchema);
    const sample = examples[tool.name];
    assert.ok(input(sample.arguments), tool.name + ' ' + validator.errorsText(input.errors));
    assert.ok(output(sample.result), tool.name + ' ' + validator.errorsText(output.errors));
    assert.equal(input({ ...sample.arguments, owner: 'other' }), false, tool.name);
    assert.ok(sample.rejected.length, tool.name);
    for (const invalid of sample.rejected) assert.equal(input(invalid), false, tool.name);
    assert.equal(output({ ...sample.result, path: '/private' }), false, tool.name);
  }
});

test('跨集候选与取证回执在直返、查询和分页查询中执行同一校验', () => {
  for (const task of ['inspect_source', 'preview_montage', 'review_montage']) {
    const sample = examples[task].result;
    const invalid = { ...sample };
    delete invalid[task === 'preview_montage' ? 'candidateId' : 'reportId'];
    for (const name of [task, 'get_operation', 'get_job', 'list_jobs']) {
      const validate = validator.compile(catalog.find((tool) => tool.name === name).outputSchema);
      const wrap = (row) => (name === 'list_jobs' ? { items: [row], nextOffset: null } : row);
      assert.ok(validate(wrap(sample)), name);
      assert.equal(validate(wrap(invalid)), false);
    }
  }
});

test('桌面交接只接收本次引用和修订，成功回执可按原操作号核对', () => {
  const tool = catalog.find((item) => item.name === 'open_in_desktop');
  const input = validator.compile(tool.inputSchema);
  const receipt = validator.compile(
    catalog.find((item) => item.name === 'get_project_operation').outputSchema
  );
  const sample = examples.open_in_desktop;
  assert.ok(receipt(sample.result));
  assert.equal(input({ ...sample.arguments, filePath: '/private' }), false);
  assert.equal(input({ ...sample.arguments, expectedRevision: undefined }), false);
  assert.equal(receipt({ ...sample.result, snapshotId: sample.arguments.projectId }), false);
  assert.equal(
    desktop.some((item) => item.name === tool.name),
    false
  );
});

test('直接结果和查询回执都必须有完整的导出核验证据', () => {
  const evidence = {
    ...examples.verify_export.result,
    status: 'succeeded',
    outputId: examples.verify_export.arguments.outputId,
    frames: 60,
    audioSamples: 96000,
    subtitles: true,
    fullDecode: true,
  };
  for (const name of ['verify_export', 'get_operation', 'get_job', 'list_jobs']) {
    const validate = validator.compile(catalog.find((tool) => tool.name === name).outputSchema);
    const payload = (value) => (name === 'list_jobs' ? { items: [value], nextOffset: null } : value);
    assert.ok(validate(payload(evidence)), name);
    for (const field of ['frames', 'audioSamples', 'outputId', 'subtitles', 'fullDecode']) {
      const incomplete = { ...evidence };
      delete incomplete[field];
      assert.equal(validate(payload(incomplete)), false);
    }
    assert.equal(validate(payload({ ...evidence, fullDecode: false })), false);
  }
});

test('无界面列表拒绝路径、正文、越界分页与无效引用', () => {
  const tool = catalog.find((item) => item.name === 'list_projects');
  const output = validator.compile(tool.outputSchema);
  const { result } = examples.list_projects;
  for (const field of [{ path: '/private' }, { transcript: '文字' }, { projectId: 'bad' }]) {
    assert.equal(output({ ...result, items: [{ ...result.items[0], ...field }] }), false);
  }
  assert.equal(output({ ...result, items: Array(21).fill(result.items[0]) }), false);
});

test('目录查询仅按需提供两个授权目录，拒绝多余字段及非绝对路径', () => {
  const tool = catalog.find((item) => item.name === 'get_capabilities');
  const input = validator.compile(tool.inputSchema);
  const output = validator.compile(tool.outputSchema);
  assert.ok(input({}));
  assert.ok(input({ includeDirectories: true }));
  assert.ok(!input({ includeDirectories: 1 }));
  assert.ok(!input({ includeDirectories: true, path: '/tmp' }));
  const base = { contractVersion: 'headless/v1', actions: ['list_projects'] };
  const source = { status: 'available', path: '/素材/短剧' };
  const check = (item) =>
    output({ ...base, directories: { source: item, output: { status: 'not_granted' } } });
  assert.ok(output(base));
  assert.ok(check(source));
  assert.ok(check({ status: 'unavailable' }));
  assert.ok(check({ status: 'legacy' }));
  assert.ok(!check({ ...source, path: 'relative' }));
  assert.ok(!check({ ...source, status: 'legacy' }));
  assert.ok(!check({ ...source, owner: 'alice' }));
});

test('同一连接更新授权后可提示会话重置，拒绝时可区分授权与账号原因', () => {
  const tool = catalog.find((item) => item.name === 'get_connection_status');
  const output = validator.compile(tool.outputSchema);
  assert.ok(output({ status: 'approved' }));
  assert.ok(output({ status: 'approved', sessionReset: true }));
  for (const reason of [
    'grant_missing',
    'grant_invalid',
    'grant_storage_unavailable',
    'login_storage_unavailable',
    'runtime_unavailable',
    'account_changed',
    'workspace_changed',
    'session_scope_changed',
    'grant_changed',
  ]) {
    assert.ok(output({ status: 'unavailable', reason }));
  }
  assert.equal(output({ status: 'approved', sessionReset: 'yes' }), false);
});

test('能力清单覆盖全部工具且不接受桌面动作对象或重复名称', () => {
  const schema = tools.get('get_capabilities').outputSchema;
  const validate = outputFor('get_capabilities');
  const actions = [...tools.keys()];
  assert.deepEqual([...schema.properties.actions.items.enum].sort(), actions.toSorted());
  const response = { contractVersion: 'headless/v1', actions };
  assert.ok(validate(response));
  for (const invalid of [
    ['read_timeline', 'read_timeline'],
    ['unknown'],
    [{ name: 'open_project', version: 1 }],
  ])
    assert.equal(validate({ ...response, actions: invalid }), false);
});

test('只读工具沿用桌面版有效结果，保留正文与媒体处理的不同授权边界', () => {
  for (const name of [
    'read_word_timings',
    'find_transcript',
    'review_video',
    'detect_scene_cuts',
    'inspect_caption_settings',
  ]) {
    const source = desktop.find((tool) => tool.name === name);
    assert.deepEqual(tools.get(name).outputSchema, source.outputSchema);
    assert.ok(inputFor(name)(desktopExamples.inputs[name]));
    const validate = outputFor(name);
    for (const row of desktopExamples.outputs[name]) assert.ok(validate(row), name);
    const row = examples[name].result;
    if (row.items) assert.equal(validate({ ...row, items: [{ ...row.items[0], path: '/private' }] }), false);
  }
  const settings = examples.inspect_caption_settings.result;
  assert.equal(outputFor('inspect_caption_settings')({ ...settings, text: '正文' }), false);
  assert.equal(
    outputFor('inspect_caption_settings')({ ...settings, style: { ...settings.style, text: '正文' } }),
    false
  );
  const match = examples.find_transcript.result;
  assert.equal(
    outputFor('find_transcript')({ ...match, items: [{ ...match.items[0], text: '正文' }] }),
    false
  );
});

test('两端选镜和收尾使用相同输入，各自沿用画幅重构的任务状态与授权提示', () => {
  const name = 'preview_story_edit';
  const desktopTool = desktop.find((tool) => tool.name === name);
  assert.deepEqual(tools.get(name).inputSchema, desktopTool.inputSchema);
  assert.ok(examples.get_capabilities.result.actions.includes(name));
  for (const catalogue of [desktop, catalog]) {
    const story = catalogue.find((tool) => tool.name === name);
    const reframe = catalogue.find((tool) => tool.name === 'preview_reframe');
    assert.deepEqual(story.annotations, reframe.annotations);
    const expected = structuredClone(reframe.outputSchema);
    for (const row of expected.oneOf ?? [expected]) row.properties.name.const = name;
    assert.deepEqual(story.outputSchema, expected);
    for (const phrase of ['正文', '媒体处理', '预览', '已安装', '不自动下载'])
      assert.ok(story.description.includes(phrase), phrase);
    assert.match(story.inputSchema.properties.title.description, /不发送.*上游/);
  }
});

test('高光和空镜示例从同一快照的分析任务取得索引，摘要可回溯到公开素材', () => {
  for (const headless of [false, true]) {
    const input = (name) => (headless ? examples[name].arguments : desktopExamples.inputs[name]);
    const output = (name) => (headless ? examples[name].result : desktopExamples.outputs[name].at(-1));
    const args = input('preview_story_edit');
    const job = output('preview_story_edit');
    const summary = output('get_candidate_summary');
    assert.equal(args.mode, headless ? 'broll' : 'highlights');
    assert.equal(output('analyze_scenes').status, 'succeeded');
    assert.equal(args.indexJobId, output('analyze_scenes').jobId);
    assert.notEqual(args.indexJobId, output('search_assets').jobId);
    assert.equal(job.name, 'preview_story_edit');
    assert.equal(job.operationId, args.operationId);
    assert.equal(job.status, 'succeeded');
    assert.equal(job.candidateId, input('get_candidate_summary').candidateId);
    assert.equal(job.candidateId, summary.candidateId);
    assert.equal(job.frames, summary.frames);
    if (headless) {
      assert.equal(job.sourceFrames, summary.sourceFrames);
      assert.equal(job.changes, summary.changeCount);
    }
    for (const name of [
      'list_assets',
      'read_timeline',
      'analyze_scenes',
      'get_candidate_summary',
      'read_scene_results',
    ])
      assert.equal(input(name).snapshotId, args.snapshotId);
    assert.ok(summary.shots.length);
    for (const shot of summary.shots) {
      assert.ok(input('analyze_scenes').assetIds.includes(shot.assetId));
      const asset = output('list_assets').items.find((asset) => asset.assetId === shot.assetId);
      assert.ok(asset);
      assert.ok(shot.endFrame <= (headless ? asset.duration * 30 : asset.durationFrames));
      assert.ok(shot.startFrame < shot.endFrame);
      assert.ok(shot.timelineFrame + shot.endFrame - shot.startFrame <= job.frames);
      assert.ok(
        output('read_scene_results').items.some(
          (scene) =>
            scene.assetId === shot.assetId &&
            scene.startFrame <= shot.startFrame &&
            shot.endFrame <= scene.endFrame
        )
      );
      const clips = output('read_timeline').items;
      if (headless) {
        // 示例从仅入库的素材配空镜，避免重复叠放正在播放的主画面。
        assert.ok(clips.every((clip) => clip.assetId !== shot.assetId));
      } else {
        assert.ok(
          clips.some(
            (clip) =>
              clip.assetId === shot.assetId &&
              clip.trackKind === 'video' &&
              clip.sourceStartFrame <= shot.startFrame &&
              shot.endFrame <= clip.sourceStartFrame + clip.endFrame - clip.startFrame
          )
        );
      }
    }
  }
});

test('两端候选摘要兼容无镜头旧结果，镜头只公开本端素材引用、帧号与选镜依据', () => {
  const name = 'get_candidate_summary';
  const original = desktop.find((tool) => tool.name === name);
  const expected = structuredClone(original.outputSchema);
  expected.properties.shots.items.properties.assetId =
    tools.get('list_assets').outputSchema.properties.items.items.properties.assetId;
  assert.deepEqual(tools.get(name).outputSchema, expected);
  assert.deepEqual(tools.get(name).inputSchema, original.inputSchema);
  assert.ok(inputFor(name)(desktopExamples.inputs[name]));
  for (const [catalogue, summary, foreign] of [
    [desktop, desktopExamples.outputs[name][0], examples[name].result],
    [catalog, examples[name].result, desktopExamples.outputs[name][0]],
  ]) {
    const schema = catalogue.find((tool) => tool.name === name).outputSchema;
    const validate = validator.compile(schema);
    const assetId = catalogue.find((tool) => tool.name === 'list_assets').outputSchema.properties.items.items
      .properties.assetId;
    assert.deepEqual(schema.properties.shots.items.properties.assetId, assetId);
    const { shots, ...legacy } = summary;
    const shot = shots[0];
    assert.ok(validate(legacy));
    assert.ok(validate({ ...legacy, shots: [] }));
    assert.ok(validate({ ...legacy, shots: Array(100).fill(shot) }));
    for (const invalid of [null, {}, [null], foreign.shots, Array(101).fill(shot)])
      assert.equal(validate({ ...legacy, shots: invalid }), false);
    assert.equal(validate({ ...summary, expiresAt: 'later' }), false);
    const accepts = (item) => validate({ ...legacy, shots: [item] });
    for (const field of ['assetId', 'startFrame', 'endFrame', 'timelineFrame', 'reason']) {
      const missing = { ...shot };
      delete missing[field];
      assert.equal(accepts(missing), false, field);
    }
    for (const field of ['startFrame', 'endFrame', 'timelineFrame']) {
      for (const value of [-1, 0.5, Number.MAX_SAFE_INTEGER + 1, '0', null])
        assert.equal(accepts({ ...shot, [field]: value }), false, field);
    }
    assert.ok(
      accepts({
        ...shot,
        startFrame: Number.MAX_SAFE_INTEGER - 1,
        endFrame: Number.MAX_SAFE_INTEGER,
        timelineFrame: Number.MAX_SAFE_INTEGER,
      })
    );
    for (const reason of ['query', 'caption', 'diversity']) assert.ok(accepts({ ...shot, reason }));
    for (const extra of [
      { reason: 'other' },
      { assetId: 'file:///private' },
      { sourcePath: '/private' },
      { path: '/private' },
      { query: '海边' },
      { title: '片头' },
      { text: '正文' },
      { score: 1 },
      { feature: [1] },
    ])
      assert.equal(accepts({ ...shot, ...extra }), false, JSON.stringify(extra));
  }
});

test('查询分页使用各自的上限，允许末页为空且拒绝越界、负数和小数', () => {
  for (const [name, maxOffset, maxLimit] of [
    ['list_jobs', 100, 20],
    ['read_word_timings', 100000, 50],
    ['review_video', 100000, 50],
    ['find_transcript', 2000, 50],
    ['detect_scene_cuts', 2000, 50],
    ['read_script', 2000, 5],
    ['detect_pauses', 2000, 50],
  ]) {
    const validate = inputFor(name);
    const args = examples[name].arguments;
    assert.ok(validate({ ...args, offset: 0, limit: 1 }), name);
    assert.ok(validate({ ...args, offset: maxOffset, limit: maxLimit }), name);
    for (const offset of [-1, 0.5, maxOffset + 1, '1'])
      assert.equal(validate({ ...args, offset }), false, name);
    for (const limit of [0, 1.5, maxLimit + 1, '1']) assert.equal(validate({ ...args, limit }), false, name);
  }
  assert.ok(inputFor('list_jobs')({ snapshotId }));
  assert.ok(outputFor('list_jobs')({ items: [], nextOffset: null }));
  assert.equal(outputFor('list_jobs')({ items: [], nextOffset: 101 }), false);
  assert.equal(
    outputFor('list_jobs')({ items: Array(21).fill(examples.get_job.result), nextOffset: null }),
    false
  );
});

test('临时片段与素材编号必须是快照 UUID 加序号，旧时间线字段仍有效', () => {
  const item = {
    clipId,
    assetId: snapshotId + '-1',
    track: 0,
    startFrame: 0,
    endFrame: 90,
    sourceStartFrame: 108000,
  };
  const timeline = (changes) => outputFor('read_timeline')({ items: [{ ...item, ...changes }] });
  assert.ok(timeline({}));
  assert.ok(timeline({ trackKind: 'video', muted: false, sourceEndFrame: 216000, disabled: true }));
  for (const change of [
    { trackKind: 'subtitle' },
    { muted: 1 },
    { disabled: 'false' },
    { sourceEndFrame: -1 },
    { sourceEndFrame: 216001 },
    { sourceEndFrame: 1.2 },
    { path: '/private' },
  ])
    assert.equal(timeline(change), false);
  const inspect = outputFor('inspect_item');
  const detail = examples.inspect_item.result;
  assert.ok(inspect({ ...detail, sourceStartFrame: 108000, sourceEndFrame: 216000 }));
  assert.equal(inspect({ ...detail, sourceEndFrame: 216001 }), false);
  for (const invalid of [snapshotId, 'clip-0', snapshotId + '--1', snapshotId + '-0.5', 'file:///private']) {
    assert.equal(inputFor('inspect_item')({ snapshotId, clipId: invalid }), false);
    assert.equal(inputFor('inspect_asset')({ snapshotId, assetId: invalid }), false);
    assert.equal(inspect({ ...detail, clipId: invalid }), false);
    assert.equal(inspect({ ...detail, assetId: invalid }), false);
    assert.equal(timeline({ clipId: invalid }), false);
    assert.equal(timeline({ assetId: invalid }), false);
    assert.equal(
      inputFor('preview_splits')({ snapshotId, operationId, clipId: invalid, frames: [1] }),
      false
    );
  }
});

test('五种时间线预演与分割只接受对应参数，不能夹带路径或授权', () => {
  const splits = inputFor('preview_splits');
  const base = { snapshotId, operationId };
  assert.ok(splits({ ...base, clipId, frames: [1, 107999] }));
  for (const frames of [[], [0], [1, 1], [3.5], [108000], Array.from({ length: 21 }, (_, i) => i + 1)])
    assert.equal(splits({ ...base, clipId, frames }), false);
  const changes = [
    { type: 'caption', captionId: 's1', text: '修正句' },
    { type: 'cut', captionId: 's2' },
    { type: 'overlay', captionId: 's3', clipId },
    { type: 'volume', clipId, volumeDb: -60 },
    { type: 'cut_words', transcriptId: snapshotId, reason: 'retake', wordIds: ['w1', 'w2'] },
  ];
  const preview = inputFor('preview_timeline');
  assert.ok(preview({ ...base, changes: changes.slice(0, 4) }));
  assert.ok(preview({ ...base, changes: [changes[4], { ...changes[4], wordIds: ['w3'] }] }));
  assert.equal(preview({ ...base, changes: [changes[0], changes[4]] }), false);
  for (const change of changes) {
    assert.ok(preview({ ...base, changes: [change] }));
    assert.equal(preview({ ...base, changes: [{ ...change, userConfirmed: true }] }), false);
  }
  for (const bad of [
    { ...changes[0], text: '' },
    { ...changes[0], text: '字\0句' },
    { ...changes[1], captionId: 's2001' },
    { ...changes[1], text: '多余字段' },
    { ...changes[2], clipId: snapshotId },
    { ...changes[3], volumeDb: 13 },
    { ...changes[3], clipId: snapshotId },
    { ...changes[4], wordIds: ['s1'] },
    { ...changes[4], reason: 'other' },
  ])
    assert.equal(preview({ ...base, changes: [bad] }), false);
  assert.equal(preview({ ...base, changes: Array(21).fill(changes[0]) }), false);
});

test('已授权 Agent 的本地导入只用授权目录文件列表，不接收桌面选择器或暂存参数', () => {
  const validate = inputFor('request_local_media_import');
  const args = { snapshotId, operationId, filePaths: ['/素材/访谈.wav'] };
  assert.ok(validate(args));
  assert.ok(
    validate({ ...args, filePaths: Array.from({ length: 100 }, (_, index) => '/素材/' + index + '.wav') })
  );
  for (const change of [
    { filePaths: [] },
    { filePaths: ['相对路径.wav'] },
    { filePaths: Array(101).fill('/素材/访谈.wav') },
    { filePaths: undefined },
    { operationId: undefined },
    { snapshotId: undefined },
    { placement: 'sources' },
    { kinds: ['audio'] },
    { grantId: jobId },
    { recursive: true },
    { userConfirmed: true },
  ])
    assert.equal(validate({ ...args, ...change }), false);
  assert.ok(inputFor('request_import_media')({ ...args, placement: 'sources' }));
  assert.equal(validate(desktopExamples.inputs.request_local_media_import), false);
});

test('三种工程动作严格互斥，另存后原快照与副本引用分别保留', () => {
  const { projectId, expectedRevision } = examples.open_project.arguments;
  const name = '采访副本';
  const validate = inputFor('request_project_action');
  const requests = [
    { action: 'create', operationId, name },
    { action: 'open', operationId, projectId, expectedRevision },
    { action: 'save_copy', operationId, snapshotId, name },
  ];
  for (const args of requests) {
    assert.ok(validate(args), args.action);
    for (const field of Object.keys(args)) {
      const missing = { ...args };
      delete missing[field];
      assert.equal(validate(missing), false, args.action + ' ' + field);
    }
    for (const [field, value] of Object.entries({
      name,
      projectId,
      expectedRevision,
      snapshotId,
      path: '/private',
      userConfirmed: true,
    })) {
      if (!(field in args))
        assert.equal(validate({ ...args, [field]: value }), false, args.action + ' ' + field);
    }
  }
  for (const invalid of ['', '   ', '含\n控制符', '文'.repeat(121)])
    assert.equal(validate({ ...requests[0], name: invalid }), false);
  assert.ok(validate({ ...requests[0], name: '🎬'.repeat(120) }));
  assert.equal(validate({ ...requests[0], action: 'duplicate' }), false);
  assert.equal(validate(desktopExamples.inputs.request_project_action), false);
  const { arguments: args, result } = examples.request_project_action;
  assert.equal(args.action, 'save_copy');
  assert.equal(result.snapshotId, args.snapshotId);
  assert.notEqual(result.projectId, result.snapshotId);
  for (const action of ['request_project_action', 'get_project_operation']) {
    const receipt = outputFor(action);
    assert.ok(receipt(result));
    for (const key of ['operationId', 'snapshotId', 'projectId', 'revision', 'status', 'name']) {
      const incomplete = { ...result };
      delete incomplete[key];
      assert.equal(receipt(incomplete), false);
    }
    assert.equal(receipt({ ...result, jobId }), false);
    assert.equal(receipt({ ...result, path: '/private' }), false);
  }
  for (const action of ['get_job', 'get_operation', 'cancel_job'])
    assert.equal(outputFor(action)(result), false);
  assert.equal(outputFor('list_jobs')({ items: [result], nextOffset: null }), false);
});

test('操作核对只允许同代状态字段，拒绝历史回执、任务详情、路径与正文', () => {
  const validate = outputFor('get_operation_receipt');
  const base = { operationId, historical: false, name: 'preview_splits', status: 'running' };
  for (const tool of catalog) {
    if (!tool.inputSchema.properties.operationId) continue;
    if (tool.annotations.readOnlyHint) {
      assert.equal(validate({ ...base, name: tool.name }), false, tool.name + ' 不能为只读核对本身产生回执');
      continue;
    }
    for (const status of ['running', 'succeeded', 'failed', 'cancelled', 'needs_reconciliation'])
      assert.ok(validate({ ...base, status, name: tool.name }), tool.name + ' ' + status);
  }
  for (const change of [
    { operationId: 'ref' },
    { name: 'unknown' },
    { name: 'read_timeline' },
    { status: 'pending' },
    { historical: true },
    { historical: undefined },
    { snapshotId },
    { candidateId },
    { jobId },
    { text: '正文' },
    { projectId: snapshotId },
    { path: '/private' },
    { reason: '私有详情' },
    { localFile: {} },
  ])
    assert.equal(validate({ ...base, ...change }), false);
  for (const result of desktopExamples.outputs.get_operation_receipt) assert.equal(validate(result), false);
  assert.equal(inputFor('get_operation_receipt')({ operationId, snapshotId }), false);
  assert.equal(inputFor('get_operation_receipt')({ operationId, historical: false }), false);
});

test('分割、选镜和仅入库任务在直返、取号、分页及取消时采用相同的完整回执', () => {
  for (const name of ['preview_splits', 'preview_story_edit', 'request_local_media_import']) {
    const success = examples[name].result;
    const base = { operationId, jobId, name };
    const cancelled = { ...base, status: 'cancelled' };
    checkJob({ ...base, status: 'running' }, true);
    checkJob(cancelled, true);
    checkJob({ ...base, status: 'failed', reason: 'invalid_input' }, true);
    checkJob({ ...base, status: 'failed' }, false);
    checkJob({ ...base, status: 'awaiting_confirmation' }, false);
    checkJob({ ...cancelled, snapshotId }, false);
    checkJob(success, true);
    assert.ok(outputFor('cancel_job')(cancelled));
    assert.equal(outputFor('cancel_job')(success), false);
    assert.equal(outputFor('get_project_operation')(success), false);
    for (const key of Object.keys(success)) {
      if (key === 'name') continue;
      const incomplete = { ...success };
      delete incomplete[key];
      checkJob(incomplete, false);
    }
    for (const extra of [{ filePaths: ['/private'] }, { shots: [] }, { title: '标题' }, { query: '海边' }])
      checkJob({ ...success, ...extra }, false);
    checkJob(
      {
        ...success,
        name: name === 'request_local_media_import' ? 'preview_splits' : 'request_local_media_import',
      },
      false
    );
  }
  const split = examples.preview_splits.result;
  const cut = { startFrame: 2, endFrame: 6 };
  checkJob({ ...split, cuts: [cut] }, true);
  checkJob({ ...split, cuts: [{ ...cut, sourcePath: '/private' }] }, false);
  checkJob({ ...split, cuts: Array(101).fill(cut) }, false);
  for (const name of [
    'request_project_action',
    'get_operation_receipt',
    'preview_montage',
    'request_apply_edits',
  ])
    assert.equal(outputFor('cancel_job')({ operationId, jobId, name, status: 'cancelled' }), false);
});

test('本地预览的可选文件信息仅随完整预览成功回执返回，所有查询保持同样限制', () => {
  const previewId = examples.read_preview.arguments.previewId;
  const row = {
    name: 'render_preview',
    operationId,
    jobId,
    candidateId,
    previewId,
    status: 'succeeded',
    frames: 30,
    audioSamples: 48000,
    subtitles: false,
    fullDecode: true,
  };
  const localFile = { path: '/合成/预览.mp4', mimeType: 'video/mp4', bytes: 500, expiresInSeconds: 7200 };
  checkJob(row, true);
  checkJob({ ...row, localFile }, true);
  for (const invalid of [
    { path: 'relative.mp4' },
    { mimeType: 'audio/wav' },
    { bytes: 0 },
    { expiresInSeconds: 7201 },
    { owner: 'private' },
    { text: '正文' },
  ])
    checkJob({ ...row, localFile: { ...localFile, ...invalid } }, false);
  checkJob({ ...row, fullDecode: false, localFile }, false);
  checkJob({ ...examples.render_preview.result, localFile }, false);
  checkJob({ ...examples.preview_splits.result, localFile }, false);
});

test('跨集镜头数量、声音错位和叠化限制与本地检查一致', () => {
  const validate = inputFor('preview_montage');
  const sample = examples.preview_montage.arguments;
  const first = sample.shots[0];
  const shifted = { ...first, audioShift: 1 };
  assert.ok(validate({ ...sample, shots: Array(100).fill(first) }));
  assert.ok(validate({ ...sample, shots: [first, ...Array(49).fill(shifted)] }));
  assert.equal(validate({ ...sample, shots: [first, ...Array(50).fill(shifted)] }), false);
  for (const invalid of [{ end: 36001 }, { overlap: 5, fadeIn: 2 }, { overlap: 5, audioShift: 1 }])
    assert.equal(validate({ ...sample, shots: [first, { ...first, ...invalid }] }), false);
});

test('每种任务的全部状态在直返、单查、分页和取消回执中一致', () => {
  // 查询把结构相同的状态合并为枚举，拆开后逐项比对字段与必填约束。
  function variants(schemas) {
    const entries = [];
    for (const schema of schemas) {
      const { name, status } = schema.properties;
      for (const action of name.enum ?? [name.const]) {
        for (const state of status.enum ?? [status.const]) {
          entries.push([
            action + '/' + state,
            {
              ...schema,
              properties: { ...schema.properties, name: { const: action }, status: { const: state } },
              required: schema.required.toSorted(),
            },
          ]);
        }
      }
    }
    assert.equal(new Set(entries.map(([key]) => key)).size, entries.length);
    return Object.fromEntries(entries);
  }
  const jobs = catalog
    .filter((tool) => !tool.annotations.readOnlyHint && tool.inputSchema.properties.operationId)
    .flatMap((tool) => tool.outputSchema.oneOf ?? [tool.outputSchema])
    .filter((schema) => schema.properties.jobId);
  const direct = variants(jobs);
  for (const name of queries) {
    const result = tools.get(name).outputSchema;
    const rows = name === 'list_jobs' ? result.properties.items.items : result;
    assert.deepEqual(variants(rows.oneOf), direct, name);
  }
  const cancellations = Object.entries(direct).filter(
    ([, schema]) => schema.properties.status.const === 'cancelled'
  );
  assert.deepEqual(variants([tools.get('cancel_job').outputSchema]), Object.fromEntries(cancellations));
});

test('当前连接状态、复核状态与工程回执不能声明矛盾信息', () => {
  const status = outputFor('get_connection_status');
  assert.equal(status({ status: 'approved', reason: 'permission_denied' }), false);
  assert.equal(status({ status: 'unavailable', sessionReset: true }), false);
  assert.equal(
    outputFor('review_edit')({ ...examples.review_edit.result, canRequestApply: true, previewId: null }),
    false
  );
  const validate = outputFor('get_project_operation');
  for (const name of [
    'create_project',
    'duplicate_project',
    'save_draft_copy',
    'open_in_desktop',
    'request_project_action',
  ]) {
    const { result } = examples[name];
    assert.ok(validate(result), name);
    const changed = { ...result, snapshotId };
    if (name !== 'open_in_desktop') delete changed.snapshotId;
    assert.equal(validate(changed), false, name);
  }
});

test('正文查询和校字拒绝空白，停顿编号不能重复，源入点不超过 108000', () => {
  assert.equal(inputFor('find_transcript')({ snapshotId, query: '　 ' }), false);
  assert.ok(inputFor('find_transcript')({ snapshotId, query: '字'.repeat(120) }));
  assert.equal(inputFor('find_transcript')({ snapshotId, query: '字'.repeat(121) }), false);
  assert.equal(
    inputFor('preview_timeline')({
      snapshotId,
      operationId,
      changes: [{ type: 'caption', captionId: 's1', text: '  ' }],
    }),
    false
  );
  const pause = examples.preview_edits.arguments.operations[0];
  assert.equal(inputFor('preview_edits')({ snapshotId, operationId, operations: [pause, pause] }), false);
  const item = examples.read_timeline.result.items[0];
  assert.equal(outputFor('read_timeline')({ items: [{ ...item, sourceStartFrame: 108001 }] }), false);
});

test('无界面工具定义均可单独装入 tools/list 的一页', () => {
  // protocol.rs 为最大请求号的转义、外层 JSON-RPC 和分页游标预留字节。
  const available = 65536 - 256 * 6 - 256;
  for (const tool of catalog) assert.ok(Buffer.byteLength(JSON.stringify(tool)) + 1 <= available, tool.name);
});

test('档位和手动留白互斥，字幕与校对规则需按约定传入', () => {
  for (const name of ['auto_edit', 'detect_pauses', 'preview_edits']) {
    const args = { ...examples[name].arguments };
    delete args.keepMs;
    delete args.preset;
    const valid = inputFor(name);
    for (const preset of ['light', 'standard', 'aggressive']) assert.ok(valid({ ...args, preset }));
    assert.equal(valid({ ...args, preset: 'fast' }), false);
    assert.equal(valid({ ...args, preset: 'light', keepMs: 400 }), false);
  }
  const valid = inputFor('auto_edit');
  const base = { snapshotId, operationId, subtitles: true };
  const correction = { captionId: 's1', from: '元音', to: '原音' };
  assert.ok(valid({ ...base, corrections: [correction] }));
  assert.ok(valid({ ...base, semantic: true }));
  assert.equal(valid({ ...base, semantic: 'true' }), false);
  assert.equal(valid({ ...base, corrections: [{ ...correction, from: '' }] }), false);
  assert.equal(valid({ ...base, subtitles: 'true' }), false);
  assert.equal(inputFor('request_export')({ ...examples.request_export.arguments, subtitles: 0 }), false);
  const check = inputFor('transcribe_media');
  for (const [model, language] of [
    ['small', 'auto'],
    ['medium', 'zh'],
    ['small', 'en'],
  ])
    assert.ok(check({ snapshotId, operationId, model, language }));
  assert.ok(check({ snapshotId, operationId, language: 'zh', dialect: '河南' }));
  for (const bad of [
    { terms: ['  '] },
    { terms: ['a', 'a'] },
    { model: '/tmp/weights' },
    { language: 'automatic' },
    { terms: ['a'.repeat(25)] },
    { dialect: ' 河南' },
    { dialect: '河'.repeat(25) },
  ])
    assert.equal(check({ snapshotId, operationId, ...bad }), false);
});

test('视觉预演只接受明确的调色、转场、标题与关键帧参数', () => {
  const input = inputFor('preview_timeline');
  const snapshotId = crypto.randomUUID();
  const clipId = snapshotId + '-0';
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

test('视觉分析限快照与临时编号，两套工具拒绝外部模型、绝对路径、未框选物体和伪造特征', () => {
  for (const [catalogue, clip] of [
    [desktop, crypto.randomUUID()],
    [catalog, clipId],
  ]) {
    const schema = (name) => validator.compile(catalogue.find((tool) => tool.name === name).inputSchema);
    const input = { snapshotId, operationId, clipId: clip, detector: 'object', effect: 'cutout' };
    const subject = schema('preview_subject');
    assert.equal(subject(input), false);
    const ok = { ...input, region: { x: 50, y: 50, width: 50, height: 90 } };
    assert.ok(subject(ok));
    for (const bad of [
      { url: 'https://invalid' },
      { allowDownload: true },
      { clipId: 'other' },
      { text: 'unused' },
      { anchor: -1 },
    ])
      assert.equal(subject({ ...ok, ...bad }), false);
    assert.ok(schema('preview_reframe')({ snapshotId, operationId, ratio: '9:16', pace: 'steady' }));
    assert.equal(schema('analyze_scenes')({ snapshotId, operationId, assets: ['/outside.mp4'] }), false);
    const search = { snapshotId, operationId, query: '海面', indexJobId: jobId };
    assert.ok(schema('search_assets')(search));
    assert.equal(schema('search_assets')({ ...search, feature: [1] }), false);
    assert.equal(schema('read_scene_results')({ snapshotId, jobId, limit: 51 }), false);
  }
});

test('按片内帧提交修补笔画和手动取景，不能把模型参数与已有蒙版混用', () => {
  for (const [catalogue, clip] of [
    [desktop, crypto.randomUUID()],
    [catalog, clipId],
  ]) {
    const schema = (name) => validator.compile(catalogue.find((tool) => tool.name === name).inputSchema);
    const subject = schema('preview_subject');
    const frame = schema('preview_reframe');
    const base = { snapshotId, operationId, clipId: clip };
    const stroke = { frame: 0, radius: 8, mode: 'restore', points: [{ x: 40, y: 70 }] };
    const input = { ...base, detector: 'saved', effect: 'cutout', strokes: [stroke] };
    assert.ok(subject(input));
    for (const invalid of [
      { anchor: 0 },
      { region: { x: 40, y: 50, width: 30, height: 20 } },
      { detector: 'portrait' },
      { strokes: [{ ...stroke, points: [] }] },
    ])
      assert.equal(subject({ ...input, ...invalid }), false);
    const manual = { ...base, ratio: '16:9', focusPoints: [{ frame: 10, x: 26, y: 47, cut: true }] };
    assert.ok(frame(manual));
    assert.equal(frame({ ...manual, pace: 'fast' }), false);
    assert.equal(frame({ ...manual, clipId: undefined }), false);
    assert.equal(frame({ ...manual, focusPoints: [{ frame: 2, x: -1, y: 4 }] }), false);
  }
});
