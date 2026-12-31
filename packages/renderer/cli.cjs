#!/usr/bin/env node
// 本地渲染器的 JSONL 入口。仅执行本机任务，不访问模型服务。
const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');
const crypto = require('node:crypto');
const { readJob, verifyAssets, PROFILE_WORKERS, RENDERER_VERSION } = require('./job.cjs');
function emit(type, value = {}) {
  process.stdout.write(JSON.stringify({ type, ...value }) + '\n');
}
async function main() {
  const args = process.argv.slice(2);
  if (args.length === 1 && args[0] === '--version')
    return emit('version', { renderer_version: RENDERER_VERSION });
  const index = args.indexOf('--job');
  const preview = args.includes('--preview');
  if (
    index < 0 ||
    !args[index + 1] ||
    args.some(
      (arg, i) => i !== index + 1 && !['--job', '--preview', '--concat', '--background-export'].includes(arg)
    )
  )
    throw new Error('用法：node cli.cjs --job <合成任务.json> [--preview]');
  const raw = JSON.parse(fs.readFileSync(args[index + 1], 'utf8'));
  // 只有原生后台入口同时指定任务类型和槽位时才分流。继承环境的前台、AI 仍使用原锁。
  let exportSlot;
  if (args.includes('--background-export')) {
    const slot = process.env.LIKEAI_EXPORT_QUEUE_SLOT;
    if (raw.kind !== 'timeline' || preview || args.includes('--concat') || !['0', '1'].includes(slot))
      throw Error('后台导出任务或槽位无效。');
    exportSlot = Number(slot);
  }
  const visualAnalysis = raw.kind === 'visual-analysis';
  const pauseTrial = raw.kind === 'pause-trial';
  const semanticReview = raw.kind === 'semantic-review';
  const timelineReview = raw.kind === 'review-timeline';
  if ((visualAnalysis || pauseTrial || semanticReview || timelineReview) && preview)
    throw Error('媒体核验任务不能作为导出预览。');
  const job =
    raw.kind === 'timeline' || visualAnalysis || pauseTrial || semanticReview || timelineReview
      ? raw
      : readJob(args[index + 1], { preview });
  if (args.includes('--concat') && job.kind !== 'talking-concat') throw new Error('拼接任务类型无效');
  // 嵌套工程与镜头分析在注册取消信号后自行校验素材，镜头摘要同时用于缓存键。
  const nested = job.kind === 'timeline' && job.timeline?.nested?.length;
  const scenes = visualAnalysis && job.request?.type === 'scenes';
  if (!nested && !scenes && !pauseTrial && !timelineReview && job.kind !== 'transcribe')
    await verifyAssets(job.assets);
  const controller = new AbortController();
  const input = readline.createInterface({ input: process.stdin, terminal: false });
  input.on('line', (line) => {
    try {
      if (JSON.parse(line).type === 'cancel') controller.abort();
    } catch {}
  });
  const cancel = () => controller.abort();
  process.once('SIGINT', cancel);
  process.once('SIGTERM', cancel);
  const timeout = setTimeout(() => controller.abort(), preview ? 12 * 60 * 60 * 1000 : 2 * 60 * 60 * 1000);
  timeout.unref();
  let unlock;
  let paramsFile;
  let editedSource;
  let heavyUnlock;
  try {
    if (!preview)
      heavyUnlock = await require('./media-cache.cjs').heavyLease(
        process.env.LIKEAI_WORK_DIR,
        controller.signal,
        (value) => emit('progress', value),
        exportSlot
      );
    if (visualAnalysis)
      return await require('./visualAnalysis.cjs').runVisualJob(job, { signal: controller.signal, emit });
    if (pauseTrial)
      return await require('./pauseEdit.cjs').runPauseTrial(job, { signal: controller.signal, emit });
    if (timelineReview)
      return await require('./reviewTimeline.cjs').runTimelineReview(job, {
        signal: controller.signal,
        emit,
      });
    if (semanticReview)
      return await require('./semanticReview.cjs').runSemanticReview(job, {
        signal: controller.signal,
        emit,
      });
    if (job.kind === 'transcribe')
      return await require('./transcribe-run.cjs').runTranscribeJob(job, { signal: controller.signal, emit });
    if (job.kind === 'timeline')
      return await require('./timeline-run.cjs').runTimeline(job, {
        preview,
        signal: controller.signal,
        emit,
      });
    if (job.kind === 'talking-concat') {
      const work = path.resolve(
        process.env.LIKEAI_WORK_DIR || path.join(__dirname, '../../runtime/renderer')
      );
      fs.mkdirSync(work, { recursive: true });
      unlock = lock(work);
      const result = await require('./concat.cjs').runConcat({
        clips: job.clips,
        out: job.output.path,
        aspectRatio: job.aspect_ratio,
        transitionSeconds: job.transition_seconds || 0,
        signal: controller.signal,
        onProgress: (value) => emit('progress', value),
      });
      return emit('result', result);
    }
    if (preview) {
      const { startServer } = require('./serve.cjs');
      const source =
        job.assets.main?.kind === 'video'
          ? await require('./analysis-video.cjs').probeSource(job.assets.main.path, controller.signal, {
              editingSource: true,
            })
          : undefined;
      const server = await startServer({
        assets: job.assets,
        params: { params: job.params, editing: job.editing, preview_main_seconds: source?.duration },
        templateId: job.template_id,
        templateDirectory: job.template_directory,
      });
      const url = new URL(server.url);
      url.searchParams.set('t', job.template_id);
      if (job.preview_demo) url.searchParams.set('demo', '1');
      url.searchParams.set('params', server.prefix + 'params.json');
      if (job.assets.main) url.searchParams.set('media', server.prefix + 'assets/main');
      url.searchParams.set('materials', server.prefix + 'materials.json');
      emit('preview', { url: url.href, renderer_version: RENDERER_VERSION });
      await new Promise((resolve) => {
        if (controller.signal.aborted) return resolve();
        controller.signal.addEventListener('abort', resolve, { once: true });
      });
      await server.close();
      return emit('cancelled');
    }
    const { runExport, WORK } = require('./export.cjs');
    fs.mkdirSync(WORK, { recursive: true });
    unlock = lock(WORK);
    const exportAssets = { ...job.assets };
    if (job.assets.main && require('./runtime/automation.js').hasAutomation(job.editing?.automation)) {
      editedSource = await require('./edited-source.cjs').prepareEditedSource(job.assets.main.path, {
        automation: job.editing.automation,
        workDir: WORK,
        signal: controller.signal,
        report: (value) => emit('progress', value),
        maxDuration: require('./catalog.cjs').loadManifest(job.template_id, job.template_directory).duration
          .max_sec,
      });
      exportAssets.main = { ...job.assets.main, path: editedSource.file, sha256: undefined };
    }
    paramsFile = path.join(WORK, 'params-' + crypto.randomBytes(8).toString('hex') + '.json');
    fs.writeFileSync(
      paramsFile,
      JSON.stringify({
        params: job.params,
        editing: job.editing,
        source_duration: editedSource?.sourceDuration,
      }),
      { flag: 'wx', mode: 0o600 }
    );
    emit('progress', { stage: 'starting', progress: 0 });
    const { summary } = await runExport({
      template: job.template_id,
      templateDirectory: job.template_directory,
      slots: Object.fromEntries(Object.entries(exportAssets).map(([id, asset]) => [id, asset.path])),
      params: paramsFile,
      out: job.output.path,
      workers: PROFILE_WORKERS[job.options.profile],
      profile: job.options.profile,
      resumeFrom: job.resume_from,
      signal: controller.signal,
      onProgress: (value) => emit('progress', value),
    });
    emit('result', {
      output_path: summary.out,
      bytes: summary.bytes,
      sha256: summary.sha256,
      duration: summary.outputDuration,
      width: job.output.width,
      height: job.output.height,
      fps: job.output.fps,
      frames: summary.info.frames,
      renderer_version: RENDERER_VERSION,
      browser_version: summary.browser,
      total_ms: summary.stages.totalMs,
      resources: summary.resources,
      warnings: summary.warnings,
      backend: summary.backend,
      cache_hit: !!summary.cacheHit,
      execution: require('./media-encoding.cjs').executionLocation(),
      path: 'html-template',
    });
    pruneJobs(WORK);
  } catch (error) {
    if (controller.signal.aborted) {
      emit('cancelled');
      process.exitCode = 2;
      return;
    }
    throw error;
  } finally {
    clearTimeout(timeout);
    input.close();
    process.stdin.pause();
    process.removeListener('SIGINT', cancel);
    process.removeListener('SIGTERM', cancel);
    if (paramsFile && fs.existsSync(paramsFile)) fs.unlinkSync(paramsFile);
    editedSource?.cleanup();
    heavyUnlock?.();
    unlock?.();
  }
}
function lock(directory) {
  const file = path.join(directory, 'export.lock');
  let fd;
  try {
    fd = fs.openSync(file, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    let pid;
    try {
      pid = JSON.parse(fs.readFileSync(file, 'utf8')).pid;
    } catch {}
    if (!Number.isInteger(pid) || pid < 1)
      throw new Error('导出锁损坏，请确认没有导出进程后清理 export.lock');
    let alive = true;
    try {
      process.kill(pid, 0);
    } catch (failure) {
      if (failure.code === 'ESRCH') alive = false;
    }
    if (alive) throw new Error('已有完整视频正在导出，请完成或取消后再试');
    fs.unlinkSync(file);
    fd = fs.openSync(file, 'wx', 0o600);
  }
  fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, started_at: new Date().toISOString() }));
  fs.closeSync(fd);
  return () => {
    try {
      if (JSON.parse(fs.readFileSync(file, 'utf8')).pid === process.pid) fs.unlinkSync(file);
    } catch {}
  };
}
function pruneJobs(work) {
  const root = path.join(work, 'jobs');
  if (!fs.existsSync(root)) return;
  const realRoot = fs.realpathSync(root);
  const jobs = fs
    .readdirSync(root, { withFileTypes: true })
    .filter((item) => item.isDirectory() && /^\d{8}T\d+Z-[a-z][a-z0-9-]{1,63}-[a-f0-9]{6}$/.test(item.name))
    .sort((a, b) => b.name.localeCompare(a.name));
  for (const item of jobs.slice(20)) {
    const dir = path.join(realRoot, item.name);
    if (fs.realpathSync(dir) !== dir || path.dirname(dir) !== realRoot || fs.lstatSync(dir).isSymbolicLink())
      continue;
    const { directoryBytes } = require('./resources.cjs');
    directoryBytes(dir); // Reject linked descendants before removal.
    fs.rmSync(dir, { recursive: true, maxRetries: 3, retryDelay: 100 });
  }
}
if (require.main === module)
  main().catch((error) => {
    const payload = { message: error.message };
    if (error.resumeJob)
      Object.assign(payload, {
        resume_job: error.resumeJob,
        total_chunks: error.resume?.totalChunks ?? 0,
        completed_chunks: (error.resume?.reusedChunks ?? 0) + (error.resume?.renderedChunks ?? 0),
      });
    emit('error', payload);
    process.exitCode = 1;
  });
module.exports = { main, lock };
