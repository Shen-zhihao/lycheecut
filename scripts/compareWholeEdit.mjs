// 隔离验收工具。只接受本机已授权的原始任务，不接受外部生成的试剪回执或导出路径。
import { execFileSync } from 'node:child_process';
import { constants } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { hashFile, keyFor } from '../packages/renderer/media-cache.cjs';
import { normalizeEditing } from '../packages/renderer/runtime/editing.js';
import { mergeCuts, pauseList, reviewedCuts, wholeSource } from '../packages/renderer/runtime/wholeEdit.js';
import { validateTimeline } from '../packages/renderer/timeline.cjs';

const cli = fileURLToPath(new URL('../packages/renderer/cli.cjs', import.meta.url));

export function comparisonPlans(job, report) {
  const { timeline, editing, scope: { indices, keepFrames } } = job;
  const list = pauseList(editing.captions, keepFrames).filter(row => indices.includes(row.index));
  if (report?.type !== 'pause-trial' || list.length !== indices.length) throw Error('缺少初剪证据。');
  const frames = Math.max(...timeline.clips.map(clip => clip.start + clip.duration));
  const { rows, cuts } = reviewedCuts(list, keepFrames, frames, report);
  const first = rows.map(({ index, attempts }) => ({ index, start: attempts[0].start, end: attempts[0].end }));
  return [[], first, cuts].map((changes, index) => {
    const plan = changes.length ? mergeCuts(timeline, editing, changes) : { timeline, editing, frames };
    let removed = 0;
    const mapped = changes.map(cut => {
      const outputFrame = cut.start - removed;
      removed += cut.end - cut.start;
      return { ...cut, outputFrame };
    });
    if (index === 2 && plan.frames !== report.frames) throw Error('复核版时长不符。');
    return { ...plan, version: ['A', 'B', 'C'][index], cuts: mapped };
  });
}

// 独立拷贝并复核摘要。复核、三版导出和缓存都只读这一批文件。
export async function freezeComparisonAssets(assets, scratch) {
  const frozen = [];
  const copies = new Map();
  for (const [slot, asset] of Object.entries(assets)) {
    if (typeof asset.path !== 'string' || !path.isAbsolute(asset.path) || !(await stat(asset.path)).isFile()) throw Error('请选择已授权的本机素材文件。');
    const sha256 = await hashFile(asset.path);
    if (asset.sha256 && asset.sha256 !== sha256) throw Error('素材与确认版本不一致。');
    let file = copies.get(sha256);
    if (!file) {
      const extension = path.extname(asset.path);
      file = path.join(scratch, sha256 + (/^[.][a-z0-9]{1,12}$/i.test(extension) ? extension : ''));
      await copyFile(asset.path, file, constants.COPYFILE_EXCL);
      if (await hashFile(file) !== sha256) throw Error('复制期间素材发生变化。');
      copies.set(sha256, file);
    }
    frozen.push([slot, { ...asset, path: file, sha256 }]);
  }
  return Object.fromEntries(frozen);
}

export async function compareWholeEdit(input, parent, env = process.env) {
  const job = structuredClone(input);
  if (job?.schema_version !== 1 || job.kind !== 'pause-trial' || job.reviewed !== true || job.scope?.mode !== 'whole' ||
    !Array.isArray(job.scope.indices) || !job.scope.indices.length || typeof job.subtitles !== 'boolean' ||
    job.output || job.resume_from || job.template_id) throw Error('需要已核对的整片试剪任务和明确的字幕开关。');
  job.editing = normalizeEditing(job.editing);
  validateTimeline(job.timeline, job.assets);
  wholeSource(job.timeline, job.editing, job.assets);
  const originals = job.assets;
  const directory = await mkdtemp(path.join(await realpath(parent), 'whole-comparison-'));
  const scratch = path.join(directory, 'scratch');
  try {
    await mkdir(scratch, { mode: 0o700 });
    job.assets = await freezeComparisonAssets(originals, scratch);
    const hashes = Object.fromEntries(Object.entries(job.assets).map(([slot, asset]) => [slot, asset.sha256]));
    const revision = keyFor({ timeline: job.timeline, editing: job.editing, subtitles: job.subtitles, hashes });
    const scopeDigest = keyFor({ revision, scope: job.scope });
    async function render(task, stage) {
      const file = path.join(scratch, stage + '.json');
      await writeFile(file, JSON.stringify(task), { mode: 0o600, flag: 'wx' });
      const started = performance.now();
      let text;
      try {
        text = execFileSync(process.execPath, [cli, '--job', file], {
          env: { ...env, LIKEAI_WORK_DIR: path.join(scratch, stage), LIKEAI_MEDIA_CACHE_DIR: path.join(scratch, 'cache') },
          encoding: 'utf8', input: '', maxBuffer: 32 * 1024 * 1024, timeout: 7200000, windowsHide: true
        });
      } catch (error) {
        const reason = error.status === null ? '超时或中断' : '渲染或校验失败';
        throw Error(stage + ' ' + reason + '，本次对照无效。');
      }
      return { event: JSON.parse(text.trim().split('\n').at(-1)), elapsedMs: Math.round(performance.now() - started) };
    }
    const { event: report, elapsedMs } = await render(job, 'review');
    const plans = comparisonPlans(job, report);
    const versions = [];
    for (const { timeline, editing, frames, cuts, version } of plans) {
      const file = path.join(directory, version + '.mp4');
      const assets = Object.fromEntries(timeline.clips.map(clip => [clip.asset, job.assets[clip.asset]]));
      const { event, elapsedMs } = await render({
        schema_version: 1, kind: 'timeline', timeline, editing, assets,
        verifyMovie: true, subtitles: job.subtitles, output: { path: file }
      }, version);
      if (event.type !== 'result' || event.verifiedFrames !== frames || !Number.isSafeInteger(event.audioSamples) ||
        Math.abs(event.audioSamples - frames * 1600) > 1920 || event.subtitle_pass !== (job.subtitles && editing.captions.length > 0) ||
        event.verifiedSha256 !== await hashFile(file)) throw Error(version + ' 成片与冻结参数不一致。');
      const primary = timeline.tracks.find(track => track.kind === 'video').id;
      const ranges = timeline.clips.filter(clip => clip.track === primary).sort((a, b) => a.start - b.start).map(clip => ({
        sha256: hashes[clip.asset], sourceStartFrame: clip.in, sourceEndFrame: clip.in + clip.duration,
        outputStartFrame: clip.start, outputEndFrame: clip.start + clip.duration
      }));
      versions.push({
        version, frames, cuts, ranges, audioSamples: event.audioSamples, sha256: event.verifiedSha256,
        subtitles: event.subtitle_pass, bytes: (await stat(file)).size, elapsedMs
      });
    }
    for (const [slot, asset] of Object.entries(job.assets)) {
      if (await hashFile(asset.path) !== asset.sha256 || await hashFile(originals[slot].path) !== asset.sha256) throw Error('对照期间素材已变化。');
    }
    const summary = {
      revision, scopeDigest, sourceHashes: Object.values(hashes), fps: 30, width: job.timeline.width, height: job.timeline.height,
      keepFrames: job.scope.keepFrames, indices: job.scope.indices, reviewMs: elapsedMs, rows: report.rows, music: report.music, musicCheck: report.musicCheck, visual: report.visual, visualTruncated: report.visualTruncated, visualVersion: report.reviewed ? 'C' : 'A', versions
    };
    await rm(scratch, { recursive: true, force: true });
    await writeFile(path.join(directory, 'comparison.json'), JSON.stringify(summary, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
    return { directory, summary, report };
  } catch (error) {
    await rm(directory, { recursive: true, force: true });
    throw Error('三版对照未完成，已清理本次输出。', { cause: error });
  }
}

if (import.meta.main) {
  const [file, parent, ...extra] = process.argv.slice(2);
  if (!file || !parent || extra.length) throw Error('用法：node scripts/compareWholeEdit.mjs <已授权任务.json> <已有测试目录>');
  const { directory, summary } = await compareWholeEdit(JSON.parse(await readFile(file, 'utf8')), parent);
  console.log(directory, summary.versions.map(({ version, frames }) => ({ version, frames })));
}
