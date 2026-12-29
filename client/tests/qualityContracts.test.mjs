// 用内存回执验证桌面和无界面 MCP 的成片质检契约，不访问工程或媒体。
import assert from 'node:assert/strict';
import test from 'node:test';
import Ajv from 'ajv';
import addFormats from 'ajv-formats';
import desktop from '../../contracts/mcp/v1/tools.json' with { type: 'json' };
import headless from '../../contracts/mcp/headless/v1/tools.json' with { type: 'json' };

const checks = ['picture', 'audio', 'sync', 'captions', 'cuts', 'mix', 'crop', 'repeat'];
const kinds = [
  'black_frames',
  'static_picture',
  'repeat_picture',
  'short_frame',
  'audio_peak',
  'audio_drop',
  'long_silence',
  'av_offset',
  'caption_bounds',
  'caption_overlap',
  'caption_silence',
  'cut_speech',
  'music_mask',
  'crop_risk',
];
const identity = {
  name: 'verify_export',
  jobId: '11111111-1111-4111-8111-111111111111',
  operationId: '22222222-2222-4222-8222-222222222222',
};
const success = {
  ...identity,
  status: 'succeeded',
  outputId: '33333333-3333-4333-8333-333333333333',
  fullDecode: true,
  subtitles: true,
  frames: 432000,
  audioSamples: 691200000,
};
const issue = { kind: 'caption_overlap', startFrame: 431999, endFrame: 432000, severity: 'warning' };
const quality = {
  version: 1,
  score: 100,
  frames: 432000,
  fps: 30,
  offset: 0,
  checks,
  issues: [issue],
  truncated: false,
};
const full = { ...success, quality: { ...quality, issues: Array(8).fill(issue), truncated: true } };

for (const [mode, catalog] of [
  ['桌面', desktop],
  ['无界面', headless],
]) {
  const ajv = addFormats(new Ajv({ strict: catalog === headless }));
  const schema = (name) => catalog.find((tool) => tool.name === name).outputSchema;
  const page = (items) =>
    catalog === desktop
      ? { status: 'succeeded', items, total: items.length, nextOffset: null }
      : { items, nextOffset: null };
  const validators = ['verify_export', 'get_job', 'get_operation', 'list_jobs'].map((name) => {
    const validate = ajv.compile(schema(name));
    return {
      name,
      accepts(row) {
        const value =
          name === 'list_jobs'
            ? page([row])
            : name === 'get_job' && catalog === desktop
              ? { ...row, stage: row.status }
              : row;
        return validate(value);
      },
    };
  });
  test(mode + '核验成功的直返和查询均兼容旧回执及完整、截断或无风险的质检摘要', () => {
    for (const { name, accepts } of validators) {
      assert.ok(accepts(success), name);
      assert.ok(accepts(full), name);
      assert.ok(
        accepts({ ...success, quality: { ...quality, score: 0, checks: ['picture'], issues: [] } }),
        name
      );
      for (const kind of kinds)
        assert.ok(
          accepts({ ...success, quality: { ...quality, issues: [{ ...issue, kind, severity: 'review' }] } }),
          name + ' ' + kind
        );
      assert.ok(
        accepts({
          ...success,
          frames: 1,
          audioSamples: 1600,
          quality: { ...quality, frames: 1, issues: [{ ...issue, startFrame: 0, endFrame: 1 }] },
        }),
        name
      );
    }
  });
  test(mode + '未完成、失败、取消、普通导出和缺少完整核验证据时不接收质检', () => {
    for (const { name, accepts } of validators) {
      for (const status of ['running', 'failed', 'cancelled']) {
        const row = { ...identity, status, ...(status === 'failed' && { reason: 'verification_failed' }) };
        assert.ok(accepts(row), name + ' ' + status);
        assert.equal(accepts({ ...row, quality }), false, name + ' ' + status);
      }
      for (const key of ['outputId', 'audioSamples', 'frames', 'subtitles', 'fullDecode']) {
        const partial = { ...full };
        delete partial[key];
        assert.equal(accepts(partial), false, name + ' ' + key);
      }
      assert.equal(accepts({ ...full, fullDecode: false }), false, name);
      const output =
        catalog === desktop
          ? { ...identity, status: 'succeeded', outputId: success.outputId, name: 'request_export' }
          : { ...success, name: 'request_export' };
      if (name !== 'verify_export') assert.ok(accepts(output), name);
      assert.equal(accepts({ ...output, quality }), false, name);
      assert.equal(ajv.compile(schema('request_export'))({ ...output, quality }), false);
    }
    assert.equal(
      ajv.compile(schema('get_operation_receipt'))({
        historical: true,
        name: 'verify_export',
        operationId: identity.operationId,
        status: 'succeeded',
        quality,
      }),
      false
    );
  });
  test(mode + '严格拒绝未知版本、非全片时基、无效枚举、越界值、额外字段及超过八条的问题', () => {
    const invalid = [
      null,
      {},
      { ...quality, version: 2 },
      { ...quality, score: -1 },
      { ...quality, score: 101 },
      { ...quality, score: 1.5 },
      { ...quality, frames: 0 },
      { ...quality, frames: 864001 },
      { ...quality, frames: 1.1 },
      { ...quality, fps: 60 },
      { ...quality, offset: 1 },
      { ...quality, checks: ['unknown'] },
      { ...quality, checks: ['mix', 'mix'] },
      { ...quality, checks: [...checks, 'audio'] },
      { ...quality, issues: Array(9).fill(issue) },
      { ...quality, truncated: 1 },
      { ...quality, path: 'private' },
      ...Object.keys(quality).map((key) => {
        const copy = { ...quality };
        delete copy[key];
        return copy;
      }),
    ];
    for (const patch of [
      { text: '正文' },
      { path: 'private' },
      { kind: 'other' },
      { severity: 'error' },
      { startFrame: -1 },
      { startFrame: 0.5 },
      { startFrame: 864000 },
      { endFrame: 0 },
      { endFrame: 1.5 },
      { endFrame: 864001 },
    ])
      invalid.push({ ...quality, issues: [{ ...issue, ...patch }] });
    for (const key of Object.keys(issue)) {
      const copy = { ...issue };
      delete copy[key];
      invalid.push({ ...quality, issues: [copy] });
    }
    for (const { name, accepts } of validators) {
      assert.ok(accepts(full), name);
      for (const report of invalid)
        assert.equal(accepts({ ...success, quality: report }), false, name + ' ' + JSON.stringify(report));
    }
  });
  test(mode + '工具发现与 20 条满额质检的文本、结构化双份结果均符合 64 KiB 传输限制', () => {
    const id = '\x01'.repeat(256);
    const bytes = (result) => Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id, result })) + 1;
    for (const tool of catalog)
      assert.ok(bytes({ tools: [tool], nextCursor: 'tools-100' }) <= 65536, tool.name);
    const data = page(Array(20).fill(full));
    assert.ok(ajv.compile(schema('list_jobs'))(data));
    assert.ok(
      bytes({
        isError: false,
        content: [{ type: 'text', text: JSON.stringify(data) }],
        structuredContent: data,
      }) <= 65536
    );
  });
}
