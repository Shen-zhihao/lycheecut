/** 本机智能剪辑原型导出：预处理、逐帧截图、H.264 分段编码、无重编码拼接与 AAC 音轨。 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { startServer } = require('./serve.cjs');
const crypto = require('node:crypto');
const { spawn } = require('node:child_process');
const { performance } = require('node:perf_hooks');
const { videoArgs, segmentArgs } = require('./media-encoding.cjs');
const { mediaFailure } = require('./media-process.cjs');
const { probeMediaDuration } = require('./runtime/mediaDuration.js');
const { loadBundledRuntime } = require('./bundle-runtime.cjs');
const { launchExportBrowser, createFrameCapture, DEFAULT_JPEG_QUALITY, normalizeJpegQuality } = require('./frame-capture.cjs');
const { verifyOutput } = require('./verify-output.cjs');
const { renderGroups, captureInOrder, selectRenderWorkers, MAX_RENDER_WORKERS } = require('./render-scheduler.cjs');
const { planChunks, laneChunks, chunkIdentityMatches, DEFAULT_CHUNK_SECONDS } = require('./render-chunks.cjs');
const {
  frameSize,
  estimateSpace,
  checkDiskSpace,
  watchDiskSpace,
  directoryBytes,
  cleanupFrames,
  startResourceMonitor,
} = require('./resources.cjs');

const ROOT = path.resolve(__dirname, '../..');
const WORK = path.resolve(process.env.LIKEAI_WORK_DIR || path.join(ROOT, 'runtime', 'renderer'));
const PREPROCESSING_POLICY = 'preserve-display-aspect-v1';
const FFMPEG = process.env.LIKEAI_FFMPEG || 'ffmpeg';
const FFPROBE = process.env.LIKEAI_FFPROBE || 'ffprobe';
process.env.TEMP = path.join(WORK, 'tmp');
process.env.TMP = process.env.TEMP;
const { chromium } = require('playwright');

function inside(value, label) {
  if (typeof value !== 'string' || !value) throw new Error(`${label} must be a path`);
  const resolved = path.resolve(value);
  return resolved;
}
function writeJson(file, value) {
  fs.writeFileSync(file, JSON.stringify(value, null, 2));
}
function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}
async function hashFile(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}
function checkedFile(file, label) {
  const resolved = inside(file, label);
  if (!fs.statSync(resolved).isFile()) throw new Error(`${label} is not a file: ${resolved}`);
  inside(fs.realpathSync(resolved), label);
  return resolved;
}
function elapsed(start) {
  return Number((performance.now() - start).toFixed(3));
}
function createProcesses(jobDir) {
  const children = new Set();
  const commands = [];
  let stopped = false;
  function start(executable, args, label, pipeInput = false) {
    if (stopped) throw new Error('Export has stopped');
    const stdout = [];
    let stderr = '';
    const started = performance.now();
    const record = { label, executable, args, startedAt: new Date().toISOString() };
    commands.push(record);
    const invocation = [FFMPEG, FFPROBE].includes(executable) && !args.includes('-version') ? ['-protocol_whitelist', 'file,pipe', ...args] : args;
    const child = spawn(executable, invocation, {
      windowsHide: true,
      cwd: ROOT,
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/(?:API_KEY|TOKEN|SECRET|PASSWORD)/i.test(key))),
      stdio: [pipeInput ? 'pipe' : 'ignore', 'pipe', 'pipe'],
    });
    children.add(child);
    const log = fs.createWriteStream(path.join(jobDir, `${label}.log`));
    child.stdout.on('data', (data) => {
      stdout.push(data);
      log.write(data);
    });
    child.stderr.on('data', (data) => {
      stderr = (stderr + data).slice(-20000);
      log.write(data);
    });
    // A stopped FFmpeg may close its pipe before the next screenshot is written.
    child.stdin?.on('error', () => { });
    const done = new Promise((resolve, reject) => {
      child.once('error', (error) => {
        record.error = String(error);
        reject(error);
      });
      child.once('close', (code, signal) => {
        children.delete(child);
        log.end();
        Object.assign(record, { durationMs: elapsed(started), code, signal });
        if (code !== 0) reject(mediaFailure(label, { code, signal, stderr }));
        else resolve(Buffer.concat(stdout).toString('utf8'));
      });
    });
    done.catch(() => { });
    return { child, done, record };
  }
  return {
    start,
    commands,
    async run(executable, args, label) {
      return start(executable, args, label).done;
    },
    async stop() {
      stopped = true;
      await Promise.all([...children].map(child => new Promise(resolve => {
        if (child.exitCode !== null) return resolve();
        const timer = setTimeout(() => { child.kill('SIGKILL'); resolve(); }, 3000);
        child.once('close', () => { clearTimeout(timer); resolve(); });
        child.kill();
      })));
    },
  };
}
function parseRate(value) {
  const [n, d = 1] = String(value || '0')
    .split('/')
    .map(Number);
  return d && Number.isFinite(n / d) ? n / d : null;
}
async function probe(processes, file, label, kind) {
  const json = JSON.parse(
    await processes.run(FFPROBE, ['-v', 'error', '-show_streams', '-show_format', '-of', 'json', file], label),
  );
  const video = json.streams.find((stream) => stream.codec_type === 'video');
  const audio = json.streams.find((stream) => stream.codec_type === 'audio');
  // 图片也会被 ffprobe 列为 video stream；GIF/WebP 即使有时长也按第 0 帧使用。
  const imageFormat = /^(?:image2|image2pipe|jpeg_pipe|png_pipe|webp_pipe|bmp_pipe|tiff_pipe|gif|apng)$/;
  const still =
    kind === 'media' &&
    !!video &&
    String(json.format?.format_name || '')
      .split(',')
      .some((name) => imageFormat.test(name));
  const duration = still ? 0 : probeMediaDuration(json, kind === 'audio' ? 'audio' : 'video');
  if (video && (!(video.width > 0) || !(video.height > 0))) throw new Error(`Invalid media dimensions: ${file}`);
  return {
    duration,
    still,
    width: video?.width ?? null,
    height: video?.height ?? null,
    fps: video ? parseRate(video.avg_frame_rate || video.r_frame_rate) : null,
    hasVideo: !!video,
    hasAudio: !!audio,
    streams: json.streams,
    format: json.format,
  };
}
function validateFrames(directory, fps, alpha) {
  const meta = readJson(path.join(directory, 'meta.json'));
  if (
    !Number.isInteger(meta.count) ||
    meta.count < 1 ||
    meta.fps !== fps ||
    !Number.isInteger(meta.width) ||
    meta.width < 1 ||
    !Number.isInteger(meta.height) ||
    meta.height < 1 ||
    (meta.still === true && meta.count !== 1)
  )
    throw new Error(`Invalid frame metadata: ${directory}`);
  const extension = alpha ? 'png' : 'jpg';
  const entries = fs.readdirSync(directory).filter((name) => name.endsWith('.' + extension));
  if (entries.length !== meta.count) throw new Error(`Frame count mismatch: ${directory}`);
  for (let n = 1; n <= meta.count; n++) {
    const file = path.join(directory, `${String(n).padStart(6, '0')}.${extension}`);
    if (!fs.existsSync(file) || fs.statSync(file).size === 0) throw new Error(`Missing/empty frame: ${file}`);
  }
  return meta;
}
async function sampleFrameSizes(processes, jobDir, inputs, manifest, reusableDirectory) {
  const samples = {};
  const folder = path.join(jobDir, 'samples');
  // 续渲会复用同一任务目录；抽样文件只用于本次预检，先清掉上次残留。
  fs.rmSync(folder, { recursive: true, force: true });
  fs.mkdirSync(folder);
  for (const def of manifest.slots) {
    const input = inputs[def.id];
    if (!input || def.kind === 'audio') continue;
    const sizes = samples[def.id] = [];
    const extension = def.alpha ? 'png' : 'jpg';
    const size = frameSize(input, manifest.canvas);
    for (const [index, fraction] of (input.still ? [0] : [.05, .5, .95]).entries()) {
      if (reusableDirectory) {
        const dir = path.join(reusableDirectory, 'frames', def.id);
        const meta = validateFrames(dir, manifest.canvas.fps, def.alpha);
        const frame = 1 + Math.floor((meta.count - 1) * fraction);
        sizes.push(fs.statSync(path.join(dir, String(frame).padStart(6, '0') + '.' + extension)).size);
      } else {
        const file = path.join(folder, `${def.id}-${index}.${extension}`);
        const seek = input.still ? [] : ['-ss', String(Math.max(0, Math.min(input.duration - .2, input.duration * fraction)))];
        await processes.run(FFMPEG, ['-v', 'error', ...seek, '-i', input.file, '-map', '0:v:0', '-an', '-vf', `scale=${size.width}:${size.height}:flags=lanczos,setsar=1`, '-frames:v', '1', '-threads', '2', ...(!def.alpha ? ['-q:v', '2'] : []), file], `sample-${def.id}-${index}`);
        const bytes = fs.statSync(file).size;
        if (!bytes) throw new Error('素材抽样帧为空');
        sizes.push(bytes);
      }
    }
  }
  return samples;
}
async function runExport(options) { return require('./template-export.cjs').runWithPolicy(options, runExportAttempt, { WORK, FFMPEG, FFPROBE }); }
async function runExportAttempt(options) {
  const start = performance.now();
  if (!options || typeof options !== 'object') throw new Error('Export options are required');
  if (!/^24\./.test(process.versions.node)) throw new Error('Node 24 is required');
  const template = options.template;
  if (!/^[a-z][a-z0-9-]{1,63}$/.test(template))
    throw new Error(`Unknown template: ${template}`);
  const out = inside(options.out, 'Output');
  if (path.extname(out).toLowerCase() !== '.mp4') throw new Error('Output must have .mp4 extension');
  if (fs.existsSync(out)) throw new Error(`Output already exists: ${out}`);
  const workers = options.workers === undefined ? 1 : Number(options.workers);
  if (!Number.isInteger(workers) || workers < 1 || workers > MAX_RENDER_WORKERS) throw new Error(`workers must be 1..${MAX_RENDER_WORKERS}`);
  const format = options.format || 'jpeg';
  if (!['jpeg', 'png'].includes(format)) throw new Error('format must be jpeg or png');
  const jpegQuality = format === 'jpeg' ? normalizeJpegQuality(options.jpegQuality ?? DEFAULT_JPEG_QUALITY) : null;
  const duration = options.duration === undefined ? null : Number(options.duration);
  if (duration !== null && (!Number.isFinite(duration) || duration <= 0)) throw new Error('duration must be positive');
  const { loadManifest, resolveTemplateCanvas } = require('./catalog.cjs');
  const rawManifest = loadManifest(template, options.templateDirectory);
  let inputParams = {};
  if (options.params && fs.existsSync(options.params)) {
    try { const raw = readJson(options.params); inputParams = raw?.params || raw || {}; } catch { }
  }
  const manifest = { ...rawManifest, canvas: resolveTemplateCanvas(rawManifest, inputParams) };
  const { width, height, fps } = manifest.canvas;
  if (![width, height, fps].every((value) => Number.isFinite(value) && value > 0)) throw new Error('Invalid template canvas');
  fs.mkdirSync(path.join(WORK, 'tmp'), { recursive: true });
  const resumeFrom = options.resumeFrom ? inside(options.resumeFrom, 'Resume job') : null;
  let resumeState = null;
  if (resumeFrom) {
    if (path.dirname(resumeFrom) !== path.join(WORK, 'jobs')) throw new Error('续渲任务不属于当前工作目录');
    if (!fs.existsSync(resumeFrom) || !fs.statSync(resumeFrom).isDirectory()) throw new Error('续渲任务目录不存在');
    const file = path.join(resumeFrom, 'resume.json');
    if (!fs.existsSync(file)) throw new Error('续渲任务缺少分段记录');
    resumeState = readJson(file);
    if (resumeState?.version !== 1 || !resumeState.identity || !resumeState.chunks) throw new Error('续渲任务记录已损坏');
  }
  const jobId = resumeFrom ? path.basename(resumeFrom) : `${new Date().toISOString().replace(/[-:.]/g, '')}-${template}-${crypto.randomBytes(3).toString('hex')}`;
  const jobDir = resumeFrom || path.join(WORK, 'jobs', jobId);
  fs.mkdirSync(path.join(jobDir, 'frames'), { recursive: true });
  fs.mkdirSync(path.join(jobDir, 'segments'), { recursive: true });
  const processes = createProcesses(jobDir);
  const summary = {
    jobId,
    jobDir,
    template,
    out,
    startedAt: new Date().toISOString(),
    status: 'running',
    node: process.version,
    playwright: require('playwright/package.json').version,
    templateVersion: manifest.version,
    machine: {
      platform: process.platform,
      release: os.release(),
      arch: process.arch,
      cpuModel: os.cpus()[0]?.model,
      logicalProcessors: os.availableParallelism(),
      totalMemoryBytes: os.totalmem(),
    },
    canvas: manifest.canvas,
    workers,
    format,
    jpegQuality,
    preset: 'medium',
    crf: 18,
    ffmpegThreadsPerWorker: options._workerBudget?.threadsPerWorker || Math.max(1, Math.min(4, Math.floor(os.availableParallelism() / workers))),
    backend: options._encodingPlan?.backend || 'cpu',
    reusedFrames: !!options.reuseFrames,
    resumedFrom: resumeFrom ? jobId : null,
    resume: { totalChunks: 0, reusedChunks: 0, renderedChunks: 0 },
    preprocessing: { policy: PREPROCESSING_POLICY, maxLongEdge: Math.max(width, height), crop: false, upscale: false },
    stages: {},
    inputs: {},
    segments: [],
    warnings: [],
  };
  let browser;
  let server;
  let completedFrames = 0;
  const notify = options.onProgress || (() => { });
  let failure;
  let resourceMonitor;
  let bundledRuntime;
  let diskGuard;
  const onSignal = () => {
    failure = new Error('Export interrupted');
    processes.stop();
    browser?.close().catch(() => { });
  };
  options.signal?.addEventListener('abort', onSignal, { once: true });
  if (options.signal?.aborted) onSignal();
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);
  try {
    bundledRuntime = await loadBundledRuntime({ ffmpeg: FFMPEG, ffprobe: FFPROBE });
    if (bundledRuntime) summary.renderRuntime = bundledRuntime.summary;
    const version = await processes.run(FFMPEG, ['-version'], 'ffmpeg-version');
    summary.ffmpeg = version.split(/\r?\n/)[0];
    if (bundledRuntime && summary.ffmpeg !== bundledRuntime.tools.ffmpeg.version)
      throw new Error('Bundled FFmpeg version does not match the resource manifest');
    if (!/^ffmpeg version (?:[6-9]|[1-9][0-9])\./.test(summary.ffmpeg)) throw new Error('FFmpeg 6 or newer is required');
    if (!options.params) throw new Error('--params is required');
    const params = checkedFile(options.params, 'Parameters');
    const paramsValue = readJson(params);
    if (!paramsValue || typeof paramsValue !== 'object' || Array.isArray(paramsValue))
      throw new Error('Parameters must be a JSON object');
    const given = paramsValue.params || paramsValue;
    if (
      manifest.params.some((parameter) => parameter.type === 'scenes') &&
      Object.hasOwn(given, 'segments') &&
      !Object.hasOwn(given, 'scenes')
    ) {
      summary.warnings.push('参数版本较旧：原 segments 已改用默认场景，请检查结果。');
    }
    for (const parameter of manifest.params.filter((item) => item.type === 'image')) {
      const value = given[parameter.key];
      if (value && !/^data:image\/(png|jpeg|webp);base64,/i.test(value))
        throw new Error(`Image parameter ${parameter.key} must be an embedded PNG/JPEG/WebP data URL`);
    }
    fs.copyFileSync(params, path.join(jobDir, 'params.json'));
    const slots = options.slots || {};
    if (typeof slots !== 'object' || Array.isArray(slots)) throw new Error('slots must be an object');
    for (const id of Object.keys(slots))
      if (!manifest.slots.some((slot) => slot.id === id)) throw new Error(`Unknown slot: ${id}`);
    const reuseDir = options.reuseFrames ? inside(options.reuseFrames, 'Reusable job') : null;
    const reusable = reuseDir ? readJson(path.join(reuseDir, 'summary.json')) : null;
    if (
      reusable &&
      (reusable.status !== 'complete' ||
        reusable.preprocessing?.policy !== PREPROCESSING_POLICY ||
        reusable.template !== template ||
        JSON.stringify(reusable.canvas) !== JSON.stringify(manifest.canvas))
    )
      throw new Error(
        'Reusable job must be complete and use the same template/canvas and aspect-preserving preprocessing policy',
      );
    resourceMonitor = startResourceMonitor(jobDir);
    notify({ stage: 'probe', progress: 0.02 });
    const probeStart = performance.now();
    for (const def of manifest.slots) {
      if (!slots[def.id]) continue;
      const file = checkedFile(slots[def.id], `Slot ${def.id}`);
      const input = await probe(processes, file, `probe-${def.id}`, def.kind);
      const sourceSha256 = await hashFile(file);
      summary.inputs[def.id] = { file, sourceSha256, ...input, kind: def.kind, fit: def.fit || 'cover' };
      if (def.kind === 'audio') {
        if (!input.hasAudio) throw new Error(`Audio slot has no audio stream: ${def.id}`);
      } else if (!input.hasVideo) throw new Error(`Video slot has no video stream: ${def.id}`);
    }
    summary.stages.inputProbeMs = elapsed(probeStart);
    // 身份只使用渲染真正读取的参数，避免临时文件键序或调用格式变化导致续渲误判。
    const identityParams = { params: paramsValue.params ?? paramsValue, editing: paramsValue.editing ?? null, source_duration: paramsValue.source_duration ?? null };
    const paramsSha256 = crypto.createHash('sha256').update(JSON.stringify(identityParams)).digest('hex');
    const chunkIdentity = {
      template,
      templateVersion: manifest.version,
      templateHash: options._templateHash || null,
      canvas: { width, height, fps },
      format,
      jpegQuality,
      backend: summary.backend,
      paramsSha256,
      inputs: Object.fromEntries(Object.entries(summary.inputs).map(([id, value]) => [id, { sourceSha256: value.sourceSha256 }])),
    };
    if (resumeState && !chunkIdentityMatches(resumeState.identity, chunkIdentity))
      throw new Error('续渲任务与当前素材、参数或编码设置不一致，请重新导出');
    summary.chunkIdentity = chunkIdentity;
    fs.mkdirSync(path.dirname(out), { recursive: true });
    checkDiskSpace(jobDir, { requiredFreeBytes: 256 * 1024 ** 2 });
    diskGuard = watchDiskSpace([jobDir, path.dirname(out)], error => {
      failure ||= error;
      processes.stop();
      browser?.close().catch(() => { });
    });
    const samplingStart = performance.now();
    const frameSamples = await sampleFrameSizes(processes, jobDir, summary.inputs, manifest, reuseDir);
    summary.stages.spaceSamplingMs = elapsed(samplingStart);
    const codecArgs = videoArgs(summary.backend, { purpose: 'final', width, height, fps });
    const configuredRate = codecArgs.indexOf('-maxrate');
    const diskEstimate = estimateSpace(summary.inputs, manifest, duration, {
      frameSamples,
      ...(configuredRate >= 0 ? { videoBitrateKbps: Number(codecArgs[configuredRate + 1].replace(/k$/, '')), bitrateSource: 'configured-maxrate' } : {}),
    });
    if (reusable) {
      diskEstimate.requiredFreeBytes -= diskEstimate.estimatedFramesBytes;
      diskEstimate.reusedFramesAsHardLinks = true;
    }
    try {
      summary.diskPreflight = checkDiskSpace(jobDir, diskEstimate);
      summary.outputDiskPreflight = checkDiskSpace(path.dirname(out), { requiredFreeBytes: Math.ceil(diskEstimate.estimatedContainerBytes / 4) + diskEstimate.reserveBytes });
    } catch (error) {
      summary.diskFailure = error.disk;
      throw error;
    }
    notify({ stage: 'preprocess', progress: 0.06 });
    const preprocessingStart = performance.now();
    async function preprocessFrames(def, input, frameDir) {
      const { file } = input;
      // Keep display aspect (including SAR/rotation); object-fit in the page owns all cropping.
      const { width: frameWidth, height: frameHeight } = frameSize(input, manifest.canvas);
      const fit = `scale=${frameWidth}:${frameHeight}:flags=lanczos`;
      const args = [
        '-hide_banner',
        '-loglevel',
        'warning',
        '-i',
        file,
        '-map',
        '0:v:0',
        '-an',
        '-vf',
        `${input.still ? '' : `fps=fps=${fps}:start_time=0,`}${fit},setsar=1`,
        '-threads',
        String(Math.min(8, options._workerBudget?.threads || 2)),
        '-fps_mode',
        'passthrough',
        '-start_number',
        '1',
      ];
      if (input.still) args.push('-frames:v', '1');
      if (!def.alpha) args.push('-q:v', '2');
      args.push(path.join(frameDir, `%06d.${def.alpha ? 'png' : 'jpg'}`));
      await processes.run(FFMPEG, args, `preprocess-${def.id}`);
      const count = fs.readdirSync(frameDir).filter((name) => /^\d{6}\.(jpg|png)$/.test(name)).length;
      const firstFrame = path.join(frameDir, `000001.${def.alpha ? 'png' : 'jpg'}`);
      const dimensions = JSON.parse(
        await processes.run(
          FFPROBE,
          ['-v', 'error', '-select_streams', 'v:0', '-show_entries', 'stream=width,height', '-of', 'json', firstFrame],
          `probe-frames-${def.id}`,
        ),
      ).streams[0];
      if (dimensions.width !== frameWidth || dimensions.height !== frameHeight)
        throw new Error(`Preprocessed frame dimensions mismatch: ${def.id}`);
      writeJson(path.join(frameDir, 'meta.json'), {
        count,
        fps,
        width: dimensions.width,
        height: dimensions.height,
        ...(input.still ? { still: true } : {}),
      });
    }
    for (const def of manifest.slots) {
      const input = summary.inputs[def.id];
      if (!input || def.kind === 'audio') continue;
      const { sourceSha256 } = input;
      const frameDir = path.join(jobDir, 'frames', def.id);
      if (reusable) {
        if (reusable.inputs[def.id]?.sourceSha256 !== sourceSha256) throw new Error(`Reused source differs: ${def.id}`);
        const sourceDir = path.join(reuseDir, 'frames', def.id);
        validateFrames(sourceDir, fps, def.alpha);
        fs.rmSync(frameDir, { recursive: true, force: true });
        fs.mkdirSync(frameDir);
        for (const name of fs.readdirSync(sourceDir)) fs.linkSync(path.join(sourceDir, name), path.join(frameDir, name));
      } else {
        let framesReady = false;
        if (resumeState && resumeState.identity.inputs?.[def.id]?.sourceSha256 === sourceSha256) {
          try { validateFrames(frameDir, fps, def.alpha); framesReady = true; } catch { }
        }
        if (!framesReady) {
          fs.rmSync(frameDir, { recursive: true, force: true });
          fs.mkdirSync(frameDir);
          await preprocessFrames(def, input, frameDir);
        }
      }
      const frameMeta = validateFrames(frameDir, fps, def.alpha);
      if ((frameMeta.still === true) !== input.still) throw new Error(`Still-image metadata differs from source: ${def.id}`);
      summary.inputs[def.id].frames = frameMeta.count;
      summary.inputs[def.id].frameWidth = frameMeta.width;
      summary.inputs[def.id].frameHeight = frameMeta.height;
    }
    summary.stages.preprocessingMs = elapsed(preprocessingStart);
    const setupStart = performance.now();
    server = await startServer({ jobDir, params: paramsValue, templateId: template, templateDirectory: options.templateDirectory });
    const browserExecutable = bundledRuntime?.executable || process.env.LIKEAI_CHROMIUM_EXECUTABLE;
    const capture = await launchExportBrowser(chromium, { headless: true, ...(browserExecutable ? { executablePath: browserExecutable } : {}) }, { signal: options.signal, legacy: options._legacyCapture === true });
    browser = capture.browser;
    summary.capture = { mode: capture.mode, reason: capture.reason };
    summary.browser = browser.version();
    if (bundledRuntime && summary.browser !== bundledRuntime.browserVersion)
      throw new Error('Launched Headless Shell version does not match the resource manifest');
    const url = new URL(server.url);
    url.searchParams.set('t', template);
    url.searchParams.set('mode', 'export');
    url.searchParams.set('params', server.prefix + 'params.json');
    url.searchParams.set('frames', server.prefix + 'frames');
    if (duration !== null) url.searchParams.set('duration', String(duration));
    const browserErrors = [];
    const pages = [];
    const captures = [];
    const emptyMeta = new Set(
      manifest.slots
        .filter((def) => def.kind !== 'audio' && !slots[def.id])
        .map((def) => server.prefix + 'frames/' + def.id + '/meta.json'),
    );
    for (let worker = 0; worker < workers; worker++) {
      const page = await browser.newPage({ viewport: { width, height }, deviceScaleFactor: 1 });
      page.setDefaultTimeout(60000);
      page.on('pageerror', (error) => {
        browserErrors.push({ worker, type: 'pageerror', error: String(error) });
        failure ||= error;
      });
      page.on('response', (response) => {
        const parsed = new URL(response.url());
        if (response.status() >= 400 && !(response.status() === 404 && emptyMeta.has(parsed.pathname))) {
          const error = new Error(`HTTP ${response.status()}: ${response.url()}`);
          browserErrors.push({ worker, type: 'response', error: String(error) });
          failure ||= error;
        }
      });
      await page.route('**/*', (route) => {
        const resourceUrl = route.request().url();
        if (resourceUrl.startsWith(server.origin + server.prefix) || /^(data:|blob:)/.test(resourceUrl)) return route.continue();
        const error = new Error(`External resource blocked: ${resourceUrl}`);
        browserErrors.push({ worker, type: 'external-request', error: String(error) });
        failure ||= error;
        return route.abort();
      });
      await page.goto(url.href, { waitUntil: 'load', timeout: 60000 });
      await page.evaluate(() => window.__lkReady);
      if (failure) throw failure;
      pages.push(page);
      captures.push(await createFrameCapture(page, { mode: capture.mode, width, height, fps, format, jpegQuality: jpegQuality ?? undefined, prefetchBytes: options._prefetch === false ? 0 : 32 * 1024 ** 2 }));
    }
    const info = await pages[0].evaluate(() => window.__lk.info);
    if (
      !Number.isInteger(info.frames) ||
      info.frames < 1 ||
      !Number.isFinite(info.audio_start) ||
      info.fps !== fps ||
      info.width !== width ||
      info.height !== height
    )
      throw new Error('Invalid runtime export info');
    summary.info = info;
    summary.outputDuration = info.frames / fps;
    for (const page of pages.slice(1))
      if (JSON.stringify(await page.evaluate(() => window.__lk.info)) !== JSON.stringify(info))
        throw new Error('Worker runtime info mismatch');
    const selectionStart = performance.now();
    const capturePage = async (page, n, stride) => { if (failure) throw failure; return captures[page](n, { stride }); };
    const selection = options._fixedWorkers ? { workers, reason: 'fixed-comparison', trials: [] } : await selectRenderWorkers({ maxWorkers: workers, frames: info.frames, fps, capture: capturePage, signal: options.signal });
    summary.scheduling = selection;
    summary.stages.concurrencySelectionMs = elapsed(selectionStart);
    for (const page of pages.slice(selection.workers)) await page.close();
    const groups = renderGroups(info.frames, selection.workers, options._encoderWorkers || workers);
    summary.renderWorkers = selection.workers;
    summary.encoderWorkers = groups.length;
    summary.ffmpegThreadsPerWorker = Math.max(1, Math.floor((options._workerBudget?.threads || summary.ffmpegThreadsPerWorker) / groups.length));
    summary.stages.setupMs = elapsed(setupStart);
    notify({ stage: 'render', progress: 0.15, total_frames: info.frames });
    const chunks = planChunks({ frames: info.frames, fps, seconds: options.chunkSeconds ?? DEFAULT_CHUNK_SECONDS });
    const lanes = laneChunks(chunks, groups.length);
    summary.resume.totalChunks = chunks.length;
    const resumeDoc = {
      version: 1,
      createdAt: new Date().toISOString(),
      identity: chunkIdentity,
      totalFrames: info.frames,
      chunks: { ...(resumeState?.chunks || {}) },
    };
    for (const key of Object.keys(resumeDoc.chunks)) {
      const entry = resumeDoc.chunks[key];
      const planned = chunkPlanEntry(key);
      if (!planned || entry?.first !== planned.first || entry?.endExclusive !== planned.endExclusive) delete resumeDoc.chunks[key];
    }
    function chunkPlanEntry(index) {
      return chunks.find((chunk) => chunk.index === Number(index));
    }
    const resumeFile = path.join(jobDir, 'resume.json');
    function writeResume() {
      const temporary = resumeFile + '.tmp';
      fs.writeFileSync(temporary, JSON.stringify(resumeDoc, null, 2));
      fs.renameSync(temporary, resumeFile);
    }
    writeResume();
    const reusableChunks = new Map();
    for (const chunk of chunks) {
      const entry = resumeDoc.chunks[chunk.index];
      if (!entry?.file) continue;
      const file = path.join(jobDir, entry.file);
      if (!fs.existsSync(file) || fs.statSync(file).size !== entry.bytes) continue;
      if (await hashFile(file) !== entry.sha256) continue;
      reusableChunks.set(chunk.index, { ...entry, file });
    }
    summary.resume.reusedChunks = reusableChunks.size;
    notify({ stage: 'render', progress: 0.15, total_frames: info.frames, reused_chunks: reusableChunks.size, total_chunks: chunks.length });
    const renderStart = performance.now();
    const hashes = new Array(info.frames);
    const chunkRecords = [];
    const renderLane = async (list, lane) => {
      const group = groups[lane % groups.length];
      for (const chunk of list) {
        if (failure) throw failure;
        const existing = reusableChunks.get(chunk.index);
        if (existing) {
          chunkRecords.push({ worker: lane, index: chunk.index, first: chunk.first, endExclusive: chunk.endExclusive, count: chunk.count, file: existing.file, reused: true, renderWallMs: 0, renderFrameMs: 0, screenshotMs: 0, pipeMs: 0, encodingDrainMs: 0, encodingWallMs: 0, averageFrameMs: 0, renderPages: [] });
          completedFrames += chunk.count;
          notify({ stage: 'render', progress: 0.15 + 0.75 * completedFrames / info.frames, completed_frames: completedFrames, total_frames: info.frames, reused_chunks: reusableChunks.size, total_chunks: chunks.length });
          continue;
        }
        const segmentFile = path.join(jobDir, 'segments', `chunk-${String(chunk.index).padStart(5, '0')}.mp4`);
        fs.rmSync(segmentFile, { force: true });
        const encoder = processes.start(FFMPEG, segmentArgs({ format, fps, count: chunk.count, width, height, backend: summary.backend, threads: summary.ffmpegThreadsPerWorker, output: segmentFile }), `encode-${chunk.index}`, true);
        const chunkStart = performance.now();
        let screenshotMs = 0, renderFrameMs = 0, pipeMs = 0;
        await captureInOrder({
          first: chunk.first, endExclusive: chunk.endExclusive, pages: group.pages, capture: capturePage, signal: options.signal, consume: async (n, page, frame) => {
            if (failure) throw failure;
            if (encoder.child.exitCode !== null) {
              await encoder.done;
              throw new Error('Encoder ended before all frames');
            }
            renderFrameMs += frame.renderFrameMs;
            screenshotMs += frame.screenshotMs;
            const buffer = frame.buffer;
            if (failure) throw failure;
            hashes[n] = { frame: n, worker: page, encoder: lane, sha256: crypto.createHash('sha256').update(buffer).digest('hex'), bytes: buffer.length };
            const pipeStart = performance.now();
            try { await new Promise((resolve, reject) => encoder.child.stdin.write(buffer, error => error ? reject(error) : resolve())); } catch (error) { await encoder.done; throw error; }
            pipeMs += elapsed(pipeStart);
            completedFrames++;
            if (completedFrames % 30 === 0 || completedFrames === info.frames) notify({ stage: 'render', progress: 0.15 + 0.75 * completedFrames / info.frames, completed_frames: completedFrames, total_frames: info.frames, reused_chunks: reusableChunks.size, total_chunks: chunks.length });
          }
        });
        encoder.child.stdin.end();
        const drainStart = performance.now();
        await encoder.done;
        const bytes = fs.statSync(segmentFile).size;
        const sha256 = await hashFile(segmentFile);
        resumeDoc.chunks[chunk.index] = { index: chunk.index, first: chunk.first, endExclusive: chunk.endExclusive, count: chunk.count, file: path.relative(jobDir, segmentFile), bytes, sha256 };
        writeResume();
        summary.resume.renderedChunks++;
        chunkRecords.push({ worker: lane, index: chunk.index, first: chunk.first, endExclusive: chunk.endExclusive, count: chunk.count, file: segmentFile, reused: false, renderWallMs: elapsed(chunkStart), renderFrameMs, screenshotMs, pipeMs, encodingDrainMs: elapsed(drainStart), encodingWallMs: encoder.record.durationMs, averageFrameMs: elapsed(chunkStart) / chunk.count, renderPages: group.pages });
      }
    };
    const renderJobs = lanes.map(renderLane);
    try {
      await Promise.all(renderJobs);
    } catch (error) {
      failure ||= error;
      processes.stop();
      await browser.close().catch(() => { });
      browser = null;
      await Promise.allSettled(renderJobs);
      throw error;
    }
    if (chunkRecords.length !== chunks.length) throw new Error('Output chunk coverage is incomplete');
    chunkRecords.sort((left, right) => left.index - right.index);
    for (let index = 0; index < chunkRecords.length; index++)
      if (chunkRecords[index].index !== index) throw new Error('Output chunk order is incomplete');
    summary.segments = chunkRecords;
    summary.chunks = chunkRecords;
    summary.stages.renderAndEncodeMs = elapsed(renderStart);
    summary.stages.renderWallMs = Math.max(...chunkRecords.map(segment => segment.renderWallMs));
    summary.stages.encodingDrainMs = Math.max(...chunkRecords.map(segment => segment.encodingDrainMs));
    summary.stages.encoderWallMs = Math.max(...chunkRecords.map(segment => segment.encodingWallMs));
    summary.stages.renderAverageFrameMs = chunkRecords.reduce((sum, segment) => sum + segment.renderFrameMs + segment.screenshotMs, 0) / info.frames;
    summary.stages.renderWallPerOutputFrameMs = summary.stages.renderWallMs / info.frames;
    if (!summary.resume.reusedChunks && (Array.from(hashes).some((entry, index) => !entry || entry.frame !== index) || hashes.length !== info.frames))
      throw new Error('Output frame coverage is incomplete');
    writeJson(path.join(jobDir, 'frames.json'), hashes);
    writeJson(path.join(jobDir, 'browser-errors.json'), browserErrors);
    summary.prefetch = await Promise.all(pages.slice(0, selection.workers).map(page => page.evaluate(() => window.__lk.prefetchStats?.())));
    await browser.close();
    browser = null;
    notify({ stage: 'mux', progress: 0.92 });
    const concatStart = performance.now();
    const concatFile = path.join(jobDir, 'segments.txt');
    fs.writeFileSync(
      concatFile,
      summary.segments.map((segment) => `file '${path.relative(jobDir, segment.file).split(path.sep).join('/')}'`).join('\n') + '\n',
    );
    const silentFile = path.join(jobDir, 'joined.mp4');
    await processes.run(
      FFMPEG,
      [
        '-hide_banner',
        '-loglevel',
        'warning',
        '-f',
        'concat',
        '-safe',
        '1',
        '-i',
        concatFile,
        '-map',
        '0:v:0',
        '-c',
        'copy',
        '-movflags',
        '+faststart',
        silentFile,
      ],
      'concat',
    );
    summary.stages.concatMs = elapsed(concatStart);
    const muxStart = performance.now();
    const stagedOutput = path.join(jobDir, 'output.mp4');
    const audioInput = summary.inputs[info.audio?.source];
    if (audioInput?.hasAudio) {
      const startAt = info.audio_start;
      const filters =
        startAt >= 0
          ? [`atrim=start=${startAt}`, 'asetpts=PTS-STARTPTS']
          : ['asetpts=PTS-STARTPTS', `adelay=${Math.round(-startAt * 48000)}S:all=1`];
      filters.unshift('aresample=48000');
      filters.push('apad', `atrim=duration=${summary.outputDuration}`);
      await processes.run(
        FFMPEG,
        [
          '-hide_banner',
          '-loglevel',
          'warning',
          '-i',
          silentFile,
          '-i',
          audioInput.file,
          '-map',
          '0:v:0',
          '-map',
          '1:a:0',
          '-c:v',
          'copy',
          '-af',
          filters.join(','),
          '-c:a',
          'aac',
          '-b:a',
          '192k',
          '-ar',
          '48000',
          '-t',
          String(summary.outputDuration),
          '-movflags',
          '+faststart',
          stagedOutput,
        ],
        'audio-mux',
      );
      summary.audio = {
        source: info.audio.source,
        file: audioInput.file,
        start: startAt,
        filters,
        duration: summary.outputDuration,
      };
    } else {
      fs.copyFileSync(silentFile, stagedOutput);
      summary.audio = null;
      if (audioInput && !audioInput.hasAudio) summary.warnings.push('Selected source has no audio stream; output is silent');
    }
    summary.stages.audioMuxMs = elapsed(muxStart);
    notify({ stage: 'verify', progress: 0.96 });
    const verificationStart = performance.now();
    const outputProbe = await verifyOutput(processes, FFPROBE, FFMPEG, stagedOutput, { width, height, fps, frames: info.frames, audio: !!summary.audio });
    summary.outputProbe = outputProbe;
    summary.stages.verificationMs = elapsed(verificationStart);
    fs.mkdirSync(path.dirname(out), { recursive: true });
    const publishTemp = path.join(path.dirname(out), '.' + path.basename(out) + '.' + crypto.randomBytes(8).toString('hex') + '.tmp');
    try {
      fs.copyFileSync(stagedOutput, publishTemp, fs.constants.COPYFILE_EXCL);
      fs.linkSync(publishTemp, out);
    } finally { if (fs.existsSync(publishTemp)) fs.unlinkSync(publishTemp); }
    summary.bytes = fs.statSync(out).size;
    summary.sha256 = await hashFile(out);
    summary.status = 'complete';
    return { jobDir, summary };
  } catch (error) {
    error = failure || error;
    summary.status = 'failed';
    summary.error = String(error.stack || error);
    if (jobDir && fs.existsSync(path.join(jobDir, 'resume.json'))) {
      error.resumeJob = jobDir;
      error.resume = { ...summary.resume, jobDir };
    }
    throw error;
  } finally {
    if (diskGuard) summary.diskGuard = diskGuard.stop();
    await browser?.close().catch(() => { });
    await server?.close();
    await processes.stop();
    options.signal?.removeEventListener('abort', onSignal);
    process.removeListener('SIGINT', onSignal);
    process.removeListener('SIGTERM', onSignal);
    const resourceFinishStart = performance.now();
    if (resourceMonitor) {
      try {
        summary.resources = await resourceMonitor.finish();
      } catch (error) {
        summary.resources = { error: error.message };
      }
    }
    try {
      summary.temporaryDisk = {
        peakBytes: directoryBytes(jobDir),
        framesBytes: directoryBytes(path.join(jobDir, 'frames')),
        method:
          'Measured before successful cleanup; task files accumulate until completion. This is an observed directory-size peak, excluding final output destination and shared browser cache. Failed runs may have missed earlier transient peaks.',
      };
    } catch (error) {
      summary.warnings.push('Temporary disk accounting failed: ' + error.message);
    }
    summary.stages.resourceAccountingMs = elapsed(resourceFinishStart);
    const cleanupStart = performance.now();
    if (options.keepFrames !== true && summary.status === 'complete') {
      try {
        summary.cleanup = cleanupFrames(jobDir, path.join(WORK, 'jobs'));
      } catch (error) {
        summary.cleanup = { removed: false, error: error.message };
        summary.warnings.push('Temporary frame cleanup failed: ' + error.message);
      }
    } else
      summary.cleanup = { removed: false, reason: summary.status === 'complete' ? 'keepFrames requested' : 'failed-run-kept-for-resume' };
    summary.stages.cleanupMs = elapsed(cleanupStart);
    summary.stages.totalMs = elapsed(start);
    summary.stages.otherMs = Math.max(
      0,
      summary.stages.totalMs -
      [
        'inputProbeMs',
        'spaceSamplingMs',
        'preprocessingMs',
        'setupMs',
        'renderAndEncodeMs',
        'concatMs',
        'audioMuxMs',
        'verificationMs',
        'resourceAccountingMs',
        'cleanupMs',
      ].reduce((sum, name) => sum + (summary.stages[name] || 0), 0),
    );
    summary.timingMethod =
      'totalMs is exporter wall time including resource finalization and cleanup; renderAndEncodeMs already includes overlap. renderWallMs, encodingDrainMs and encoderWallMs are diagnostic submetrics and must not be added again. otherMs includes startup, output copy and shutdown not individually timed.';
    summary.finishedAt = new Date().toISOString();
    writeJson(path.join(jobDir, 'commands.json'), processes.commands);
    writeJson(path.join(jobDir, 'summary.json'), summary);
    notify({ stage: summary.status, progress: summary.status === 'complete' ? 1 : undefined });
  }
}
module.exports = { runExport, ROOT, WORK, FFMPEG, FFPROBE };
