// 在独立缓存中验证硬件探测、回退和取消，不调用用户安装的媒体工具。
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import test from 'node:test';
import { encodeWithFallback, selectEncoder } from '../../packages/renderer/media-encoding.cjs';
import mediaProcess from '../../packages/renderer/media-process.cjs';

const { mediaFailure } = mediaProcess;

async function withProbe(check) {
  const root = mkdtempSync(join(realpathSync(tmpdir()), 'encoder-probe-'));
  const previous = process.env;
  try {
    process.env = { LIKEAI_MEDIA_CACHE_DIR: root };
    const stages = [];
    const spec = {
      tool: 'mlt',
      purpose: 'final',
      width: 1920,
      height: 1080,
      fps: 30,
      workDir: root,
      report: ({ stage }) => stages.push(stage),
    };
    const deps = {
      identity: root,
      backends: ['videotoolbox'],
      runtime: { exe: join(root, 'melt'), args: [], env: {} },
    };
    const files = () => readdirSync(join(root, 'capabilities'));
    await check({ spec, deps, stages, files });
  } finally {
    process.env = previous;
    rmSync(root, { recursive: true, force: true });
  }
}

function writeProbeFrame(args, root) {
  const output = args.find((arg) => arg.startsWith('avformat:'))?.slice('avformat:'.length);
  if (output?.startsWith(root + sep)) {
    // Annex B 的 SPS、PPS 和 IDR 包，模拟成功写出关键帧。
    writeFileSync(output, Buffer.from('0000000167640028ac5680780000000168ee3cb0000001658884', 'hex'));
  }
}

for (const [kind, error] of [
  ['子进程超时', mediaFailure('probe', { signal: 'SIGKILL', stderr: 'VideoToolbox initialization failed' })],
  ['工具超时', new DOMException('timeout', 'TimeoutError')],
]) {
  test(kind + '仅本次回退，下一次仍可探测并复用硬件', () =>
    withProbe(async ({ spec, deps, stages, files }) => {
      let attempts = 0;
      let timeout;
      deps.run = async (program, args, options) => {
        attempts++;
        timeout = options.timeoutMs;
        if (attempts === 1) throw error;
        writeProbeFrame(args, spec.workDir);
        return { stderr: '' };
      };
      const first = await selectEncoder(spec, deps);
      assert.equal(first.backend, 'cpu');
      assert.equal((await selectEncoder(spec, deps)).backend, 'videotoolbox');
      assert.equal((await selectEncoder(spec, deps)).reason, 'cached-initialization');
      assert.ok(timeout > 0 && timeout <= 2000);
      assert.equal(attempts, 2);
      assert.deepEqual(stages, ['checking-encoder', 'encoder-fallback', 'checking-encoder']);
      assert.ok(files().every((name) => name.endsWith('.json')));
    })
  );
}

test('MLT 空输出、仅有文件头或缺参数集的零退出不能证明硬件可用', () =>
  withProbe(async ({ spec, deps, stages, files }) => {
    for (const [width, data] of [
      [640, ''],
      [1280, '0000000167640028'],
      [1920, '000001658884'],
    ]) {
      deps.run = async (program, args) => {
        if (data) {
          const target = args.find((arg) => arg.startsWith('avformat:')).slice('avformat:'.length);
          if (target.startsWith(spec.workDir + sep)) writeFileSync(target, Buffer.from(data, 'hex'));
        }
        return { stderr: 'Current Frame: 1, percentage: 50' };
      };
      assert.equal((await selectEncoder({ ...spec, width }, deps)).backend, 'cpu');
    }
    assert.equal(stages.filter((stage) => stage === 'encoder-fallback').length, 3);
    assert.ok(files().every((name) => name.endsWith('.json')));
  }));

for (const stderr of [
  '[consumer avformat] video codec h264_videotoolbox unrecognised - ignoring',
  '[consumer avformat] falling back to software encoder libx264',
  '[libx264 @ 0x100] using cpu capabilities: ARMv8 NEON',
])
  test('MLT 即便有输出也要识别并缓存硬件不可用的诊断 ' + stderr, () =>
    withProbe(async ({ spec, deps, stages }) => {
      let calls = 0;
      deps.run = async (program, args) => {
        calls++;
        writeProbeFrame(args, spec.workDir);
        return { stderr };
      };
      assert.equal((await selectEncoder(spec, deps)).backend, 'cpu');
      assert.equal((await selectEncoder(spec, deps)).backend, 'cpu');
      assert.equal(calls, 1);
      assert.deepEqual(stages, ['checking-encoder', 'encoder-fallback']);
    })
  );

test('同一 FFmpeg 并行和跨规格只查一次编码器，换工具重新查询，每种规格独立初始化', () =>
  withProbe(async ({ spec, deps, stages }) => {
    spec.tool = 'ffmpeg';
    let queries = 0;
    let probes = 0;
    deps.run = async (program, args) => {
      if (args.includes('-encoders')) {
        queries++;
        return ' V....D h264_videotoolbox VideoToolbox H.264 Encoder';
      }
      probes++;
      return '';
    };
    const plans = await Promise.all([
      selectEncoder(spec, deps),
      selectEncoder({ ...spec, width: 1280 }, deps),
    ]);
    assert.deepEqual(
      plans.map((plan) => plan.backend),
      ['videotoolbox', 'videotoolbox']
    );
    assert.equal((await selectEncoder(spec, deps)).reason, 'cached-initialization');
    assert.equal((await selectEncoder({ ...spec, fps: 60 }, deps)).backend, 'videotoolbox');
    assert.equal(queries, 1);
    assert.equal(probes, 3);
    assert.equal(
      (await selectEncoder(spec, { ...deps, identity: deps.identity + '-new' })).backend,
      'videotoolbox'
    );
    assert.equal(queries, 2);
    assert.equal((await selectEncoder(spec, deps)).reason, 'cached-initialization');
    assert.equal(queries, 2);
    assert.ok(!stages.includes('encoder-fallback'));
  }));

test('查询失败可重查，其他编码器描述提及的名字不能作为可用编码器', () =>
  withProbe(async ({ spec, deps, stages }) => {
    spec.tool = 'ffmpeg';
    let queries = 0;
    let probes = 0;
    deps.run = async (program, args) => {
      if (args.includes('-encoders')) {
        if (++queries === 1) throw new DOMException('timeout', 'TimeoutError');
        return ' V....D libx264 CPU (alternative to h264_videotoolbox)';
      }
      probes++;
      return '';
    };
    assert.equal((await selectEncoder(spec, deps)).reason, 'capability-query-unavailable');
    stages.length = 0;
    assert.equal((await selectEncoder(spec, deps)).backend, 'cpu');
    assert.equal(queries, 2);
    assert.equal(probes, 0);
    assert.deepEqual(stages, []);
  }));

test('首选硬件失败后可选其他硬件，仅运行期确实切换 CPU 时上报一次', () =>
  withProbe(async ({ spec, deps, stages }) => {
    spec.tool = 'ffmpeg';
    deps.backends = ['nvenc', 'qsv'];
    deps.run = async (program, args) => {
      if (args.includes('-encoders')) return [' V....D h264_nvenc Nvidia', ' V....D h264_qsv QSV'].join('\n');
      if (args.includes('h264_nvenc'))
        throw mediaFailure('probe', { code: 1, stderr: 'No NVENC capable devices found' });
      return '';
    };
    const runs = [];
    const { plan, value } = await encodeWithFallback(
      spec,
      async ({ backend }) => {
        runs.push(backend);
        if (backend === 'qsv') throw mediaFailure('export', { code: 1, stderr: 'QSV initialization failed' });
        return 'ok';
      },
      deps
    );
    assert.deepEqual(runs, ['qsv', 'cpu']);
    assert.equal(value, 'ok');
    assert.equal(plan.backend, 'cpu');
    assert.deepEqual(stages, ['checking-encoder', 'checking-encoder', 'encoder-fallback']);
    assert.equal((await selectEncoder(spec, deps)).backend, 'cpu');
    assert.equal(stages.length, 3);
  }));

test('运行期磁盘错误、超时和取消原样上抛，保留成功的能力缓存', () =>
  withProbe(async ({ spec, deps, stages }) => {
    spec.tool = 'ffmpeg';
    deps.run = async (program, args) =>
      args.includes('-encoders') ? ' V....D h264_videotoolbox VideoToolbox' : '';
    const runs = [];
    for (const error of [
      mediaFailure('export', { code: 1, stderr: 'VideoToolbox failed: No space left on device' }),
      mediaFailure('export', { signal: 'SIGKILL', stderr: 'VideoToolbox initialization failed' }),
      mediaFailure('export', { aborted: true, stderr: 'VideoToolbox initialization failed' }),
    ]) {
      await assert.rejects(
        encodeWithFallback(
          spec,
          async ({ backend }) => {
            runs.push(backend);
            throw error;
          },
          deps
        ),
        (failure) => failure === error
      );
    }
    assert.deepEqual(runs, ['videotoolbox', 'videotoolbox', 'videotoolbox']);
    assert.deepEqual(stages, ['checking-encoder']);
  }));

test('探测被取消或命中缓存前已取消均不执行编码、不回退、不留下探测文件', () =>
  withProbe(async ({ spec, deps, stages, files }) => {
    const controller = new AbortController();
    let runs = 0;
    const execute = async () => ++runs;
    deps.run = async (program, args) => {
      writeProbeFrame(args, spec.workDir);
      controller.abort();
      return { stderr: '' };
    };
    const aborted = { ...spec, signal: controller.signal };
    await assert.rejects(encodeWithFallback(aborted, execute, deps), { name: 'AbortError' });
    assert.deepEqual(files(), []);
    deps.run = async (program, args) => {
      writeProbeFrame(args, spec.workDir);
      return { stderr: '' };
    };
    assert.equal((await selectEncoder(spec, deps)).backend, 'videotoolbox');
    await assert.rejects(encodeWithFallback(aborted, execute, deps), { name: 'AbortError' });
    assert.equal(runs, 0);
    assert.ok(!stages.includes('encoder-fallback'));
  }));
