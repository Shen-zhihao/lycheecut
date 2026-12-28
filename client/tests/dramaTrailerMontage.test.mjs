// 直接用随包决策条件和脱敏 EDL 验算证据、切点与操作边界，不启动服务或付费模型。
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { buildEditingSkills } from '../../scripts/build-editing-skills.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const masterPath = path.join(repositoryRoot, 'docs/智能剪辑/技能规则/drama-trailer-montage.md');
const skillDirectory = path.join(repositoryRoot, 'skills/drama-trailer-montage');
const rulePackageDirectory = path.join(repositoryRoot, 'skills/rule-packages/drama-trailer-montage');
const masterBytes = await readFile(masterPath);
const master = masterBytes.toString('utf8');
const adapter = await readFile(path.join(skillDirectory, 'SKILL.md'), 'utf8');
const tables = [...master.matchAll(/```json\n([\s\S]*?)\n```/g)].map((match) => JSON.parse(match[1]));
const rules = tables.find((table) => table.gates);
const example = tables.find((table) => table.shots);

function permitted(stage, facts) {
  return rules.gates[stage].every((key) => facts[key] === true);
}

test('公共规则主稿、规则包和随短剧 Skill 分发的副本逐字节一致', async () => {
  assert.ok(masterBytes.length > 0);
  assert.equal(masterBytes[0] === 0xef && masterBytes[1] === 0xbb && masterBytes[2] === 0xbf, false);
  assert.equal(masterBytes.includes(0x0d), false);
  assert.equal(masterBytes[masterBytes.length - 1], 0x0a);
  assert.notEqual(masterBytes[masterBytes.length - 2], 0x0a);
  assert.equal(new TextDecoder('utf-8', { fatal: true }).decode(masterBytes), master);

  const copies = [
    await readFile(path.join(rulePackageDirectory, 'rules.md')),
    await readFile(path.join(skillDirectory, 'references/rules.md')),
  ];
  for (const copy of copies) assert.ok(copy.equals(masterBytes));

  const metadata = JSON.parse(await readFile(path.join(rulePackageDirectory, 'package.json'), 'utf8'));
  const manifest = JSON.parse(await readFile(path.join(rulePackageDirectory, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest, {
    schemaVersion: 1,
    name: metadata.name,
    skill: 'drama-trailer-montage',
    version: metadata.version,
    file: 'rules.md',
    mediaType: 'text/markdown; charset=utf-8',
    bytes: masterBytes.length,
    sha256: createHash('sha256').update(masterBytes).digest('hex'),
  });
});

test('第三方适配引用唯一公共规则，保留正式 MCP 流程且不重复维护规则正文', () => {
  assert.ok(adapter.includes('references/rules.md'));
  assert.ok(!adapter.includes('"gates"'));
  assert.ok(!adapter.includes('她会把最后一班船让给谁'));
  for (const step of [
    'lycheecut-headless',
    '`lycheecut`',
    'headless/v1',
    'placement:"sources"',
    'list_sources',
    'inspect_source',
    'read_evidence',
    'preview_montage',
    'read_montage',
    'render_preview',
    'read_preview',
    'review_montage',
    'review_edit',
    'userConfirmed:true',
    'request_save_project',
    'verify_export',
    '官方签名',
    '受信',
    'Codex',
    '禁止自动授权',
    'get_candidate_summary',
    'detect_scene_cuts',
    'get_operation_receipt',
  ])
    assert.ok(adapter.includes(step), step);
  assert.doesNotMatch(adapter, /likeai-talk/);
  assert.ok(!master.includes('likeai-talk'));
  assert.ok(!master.includes('get_capabilities'));
  assert.ok(!master.includes('list_sources'));
});

test('混剪即使用本机预览，也必须从零串行读到末块，再复核同版并取得用户确认', () => {
  const preview = adapter
    .slice(adapter.indexOf('`render_preview`'))
    .split('## 桌面模式')[0]
    .replaceAll('`', '');
  assert.match(preview, /即使[^。]*localFile[^。]*也必须[^。]*read_preview/u);
  const order = [
    'render_preview',
    'read_preview',
    'offset=0',
    'nextOffset',
    '末块',
    'review_edit',
    'canRequestApply',
    '明确确认',
    'request_apply_edits',
  ];
  let index = -1;
  for (const step of order) {
    const next = preview.indexOf(step);
    assert.ok(next > index, step);
    index = next;
  }
  assert.match(preview, /串行/);
  assert.match(preview, /nextOffset\s*为\s*null/);
  assert.doesNotMatch(preview, /只有宿主无法直接打开|才用\s*read_preview/);
});

test('公共规则生成可重复执行，--check 能发现副本漂移和非法换行', async () => {
  const temporaryRoot = await mkdtemp(path.join(os.tmpdir(), 'drama-rules-'));
  try {
    const source = path.join(temporaryRoot, 'docs/智能剪辑/技能规则/drama-trailer-montage.md');
    const packageDirectory = path.join(temporaryRoot, 'skills/rule-packages/drama-trailer-montage');
    await mkdir(path.dirname(source), { recursive: true });
    await mkdir(packageDirectory, { recursive: true });
    await writeFile(source, masterBytes);
    await writeFile(
      path.join(packageDirectory, 'package.json'),
      '{"name":"drama-trailer-montage-rules","version":"1.0.0"}\n'
    );

    const generated = await buildEditingSkills(temporaryRoot);
    assert.equal(generated.changed.length, 3);
    assert.equal((await buildEditingSkills(temporaryRoot, { check: true })).changed.length, 0);

    const copy = path.join(temporaryRoot, 'skills/drama-trailer-montage/references/rules.md');
    await writeFile(copy, 'stale\n');
    await assert.rejects(
      () => buildEditingSkills(temporaryRoot, { check: true }),
      /不一致.*references\/rules\.md/
    );

    await writeFile(source, Buffer.from('规则\r\n'));
    await assert.rejects(() => buildEditingSkills(temporaryRoot, { check: true }), /LF/);
  } finally {
    await rm(temporaryRoot, { recursive: true, force: true });
  }
});

test('仅有文件名、转写编号、失效时码或无权读取的证据不能支持精确选段', () => {
  const evidence = { sourceBound: true, reliableTime: true, permittedContent: true };
  assert.equal(permitted('edl', evidence), true);
  for (const missing of Object.keys(evidence)) {
    assert.equal(permitted('edl', { ...evidence, [missing]: false, transcriptId: 't1', count: 8 }), false);
  }
  assert.equal(permitted('edl', { name: '第01集' }), false);
});

test('按集覆盖和时长先于组装，缺少裁切、画幅或预览时不导入', () => {
  const recipe = {
    edlReady: true,
    withinLimits: true,
    coverageMet: true,
    nativeRanges: true,
    canvasSupported: true,
    effectsSupported: true,
    previewAvailable: true,
    editRequested: true,
  };
  assert.equal(permitted('assemble', recipe), true);
  for (const missing of Object.keys(recipe)) {
    assert.equal(permitted('assemble', { ...recipe, [missing]: false }), false, missing);
  }
});

test('只接受同连接同工程同快照、同一候选预览的明确确认，换版或撤权后不能应用', () => {
  const approved = {
    authorized: true,
    currentVersion: true,
    canRequestApply: true,
    previewShown: true,
    explicitlyConfirmed: true,
    unexpired: true,
    noPendingWrite: true,
  };
  assert.equal(permitted('apply', approved), true);
  for (const missing of Object.keys(approved)) {
    assert.equal(permitted('apply', { ...approved, [missing]: false }), false, missing);
  }
  assert.equal(permitted('apply', { canRequestApply: true, userConfirmed: true }), false);
});

test('导出结果不明、目录无权、未保存或同名时禁止写入，完整解码不等于四项审片通过', () => {
  const request = {
    exportRequested: true,
    savedRevision: true,
    authorized: true,
    newPath: true,
    noPendingWrite: true,
  };
  assert.equal(permitted('export', request), true);
  for (const missing of Object.keys(request)) {
    assert.equal(permitted('export', { ...request, [missing]: false }), false, missing);
  }
  const checks = { decoded: true, picture: true, listening: true, story: true, outputMatches: true };
  for (const missing of Object.keys(checks)) {
    assert.equal(permitted('passed', { ...checks, [missing]: false }), false, missing);
  }
  assert.equal(permitted('passed', checks), true);
});

test('三集跨序取材，24 fps 源区间、30 fps 成片、叠化和分离声轨可逐镜反算', () => {
  assert.equal(example.fps, 30);
  assert.deepEqual(
    example.shots.map((shot) => shot.episode),
    [3, 1, 2, 1]
  );
  assert.deepEqual(
    example.shots.map((shot) => shot.video),
    [
      [0, 90],
      [84, 204],
      [204, 279],
      [279, 384],
    ]
  );
  const cuts = example.cuts;
  assert.equal(cuts.length, example.shots.length - 1);
  for (const [index, shot] of example.shots.entries()) {
    const source = example.sources[shot.asset];
    assert.equal(source.episode, shot.episode);
    assert.equal(source.fps, 24);
    for (const [input, output] of [
      [shot.source, shot.video],
      [shot.soundSource, shot.sound],
    ]) {
      assert.ok(input[0] > 0 && input[0] < input[1] && input[1] <= source.frames);
      assert.ok(output[0] >= 0 && output[0] < output[1]);
      assert.equal((input[1] - input[0]) * 30, (output[1] - output[0]) * 24);
    }
    assert.equal((shot.soundSource[0] - shot.source[0]) * 30, (shot.sound[0] - shot.video[0]) * 24);
    if (!index) continue;
    const previous = example.shots[index - 1];
    const cut = cuts[index - 1];
    assert.deepEqual([cut.from, cut.to], [previous.id, shot.id]);
    assert.equal(previous.video[1] - shot.video[0], cut.overlap);
    assert.ok(
      cut.overlap >= 0 &&
        cut.overlap < Math.min(previous.video[1] - previous.video[0], shot.video[1] - shot.video[0])
    );
    assert.equal(previous.sound[1] - shot.sound[0], cut.soundOverlap);
  }
  assert.equal(example.shots[0].sound[0], 0);
  assert.equal(example.shots[2].video[0] - example.shots[2].sound[0], 5);
  assert.equal(example.shots[2].sound[1] - example.shots[2].video[1], 5);
  assert.ok(example.shots[1].source[1] <= example.shots[3].source[0]);
  assert.equal(Math.max(...example.shots.flatMap((shot) => [shot.video[1], shot.sound[1]])), example.frames);
  assert.ok(example.frames <= example.limitSeconds * example.fps);
});
