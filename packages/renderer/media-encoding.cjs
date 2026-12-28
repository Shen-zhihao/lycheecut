/** 复用 FFmpeg/MLT 编码器；不包含模型、用户资料或遥测。 */
const fs = require('node:fs'),
  path = require('node:path'),
  os = require('node:os'),
  crypto = require('node:crypto');
const { runMediaTool } = require('./media-process.cjs');
const VERSION = 'media-policy-3';
const CODECS = {
  cpu: 'libx264',
  nvenc: 'h264_nvenc',
  qsv: 'h264_qsv',
  amf: 'h264_amf',
  videotoolbox: 'h264_videotoolbox',
};
function availableMemory({ total = os.totalmem(), constrained = process.constrainedMemory?.() || 0 } = {}) {
  // macOS/Linux 的 freemem 不包含可回收缓存，常把预算压到 1 个页面；
  // 有硬性进程上限时以它为准，否则按总内存估算，再由 35% 余量和 CPU 上限收敛。
  return constrained > 0 ? Math.min(total, constrained) : total;
}
function budget({
  profile = 'balanced',
  width = 1920,
  height = 1080,
  cpus = os.availableParallelism(),
  memory = availableMemory(),
  workers = 1,
} = {}) {
  const share = { light: 0.25, balanced: 0.5, fast: 0.75 }[profile] ?? 0.5;
  const threads = Math.max(1, Math.min(16, Math.floor(Math.max(1, cpus) * share)));
  // 完整浏览器页面与管道有固定开销；按可用内存保守留余量，不仅计算画布像素。
  const perPage = Math.max(960 * 1024 ** 2, width * height * 160);
  const pages = Math.max(
    1,
    Math.min(8, Math.floor((memory * 0.35) / perPage), Math.floor(Math.max(1, cpus) / 2), workers)
  );
  return { threads, workers: pages, threadsPerWorker: Math.max(1, Math.floor(threads / pages)) };
}
function candidates(platform = process.platform) {
  return platform === 'win32' ? ['nvenc', 'qsv', 'amf'] : platform === 'darwin' ? ['videotoolbox'] : [];
}
function videoArgs(
  backend,
  { purpose = 'final', width = 1920, height = 1080, fps = 30, bitrate, threads = 4 } = {}
) {
  if (!CODECS[backend] || !['analysis', 'preview', 'final'].includes(purpose))
    throw Error('未知媒体编码配置');
  const analysis = purpose === 'analysis',
    preview = purpose === 'preview';
  const rate = bitrate ?? (preview ? 1800 : Math.max(2500, Math.round((width * height * fps * 0.16) / 1000)));
  const args = ['-c:v', CODECS[backend], '-pix_fmt', 'yuv420p', '-threads', String(threads)];
  if (backend === 'cpu')
    args.push(
      '-preset',
      analysis ? 'veryfast' : preview ? 'ultrafast' : 'medium',
      ...(analysis ? [] : ['-crf', preview ? '26' : '18']),
      ...(preview ? ['-tune', 'zerolatency'] : [])
    );
  if (backend === 'nvenc')
    args.push('-preset', 'p4', '-rc', 'vbr', ...(!analysis && !preview ? ['-cq', '19'] : []));
  if (backend === 'qsv')
    args.push('-preset', 'fast', ...(!analysis && !preview ? ['-global_quality', '20'] : []));
  if (backend === 'amf')
    args.push(
      '-quality',
      analysis || preview ? 'speed' : 'balanced',
      '-rc',
      analysis || preview ? 'cbr' : 'cqp',
      ...(!analysis && !preview ? ['-qp_i', '19', '-qp_p', '21', '-qp_b', '23'] : [])
    );
  if (backend === 'videotoolbox') args.push('-allow_sw', '0');
  if (analysis || preview || ['nvenc', 'videotoolbox'].includes(backend))
    args.push('-b:v', rate + 'k', '-maxrate', rate + 'k', '-bufsize', rate * 2 + 'k');
  return args;
}
function segmentArgs({
  format = 'jpeg',
  fps = 30,
  count,
  width = 1920,
  height = 1080,
  backend = 'cpu',
  threads = 4,
  output,
} = {}) {
  if (format !== 'jpeg' && format !== 'png') throw Error('未知片段画面格式');
  if (!Number.isSafeInteger(count) || count < 1) throw Error('片段帧数无效');
  if (!Number.isFinite(fps) || fps <= 0) throw Error('片段帧率无效');
  if (typeof output !== 'string' || !output) throw Error('片段输出路径无效');
  // 临时片段只供本机 concat 使用；faststart 的重写留给最终成片一次完成。
  // -y 覆盖上次失败留下的不完整分段，避免 FFmpeg 从画面管道读取覆盖询问。
  return [
    '-y',
    '-hide_banner',
    '-loglevel',
    'warning',
    '-f',
    'image2pipe',
    '-framerate',
    String(fps),
    '-c:v',
    format === 'jpeg' ? 'mjpeg' : 'png',
    '-i',
    'pipe:0',
    '-an',
    ...videoArgs(backend, { purpose: 'final', width, height, fps, threads }),
    '-color_range',
    'tv',
    '-frames:v',
    String(count),
    '-video_track_timescale',
    String(fps * 1000),
    output,
  ];
}
function mltOptions(plan, spec = {}) {
  const args = videoArgs(plan.backend, { ...spec, threads: plan.threads }),
    out = [];
  for (let i = 0; i < args.length; i += 2) {
    const key =
      { '-c:v': 'vcodec', '-b:v': 'vb', '-maxrate': 'vmaxrate', '-bufsize': 'vbufsize' }[args[i]] ||
      args[i].slice(1);
    out.push(key + '=' + args[i + 1]);
  }
  return out;
}
function backendFailure(error) {
  if (error?.code === 'MEDIA_ABORTED' || error?.name === 'AbortError' || error?.name === 'TimeoutError')
    return false;
  const text = String(error?.diagnostic?.stderr || '');
  if (
    /no space left|disk full|permission denied|invalid data found|corrupt|error opening input|no such file/i.test(
      text
    )
  )
    return false;
  return /cannot load (?:libcuda|nvcuda)|no (?:nvenc|capable|qsv|amf) (?:capable )?devices?|driver.*(?:unsupported|not support|version)|(?:nvenc|qsv|amf|videotoolbox|mfx).*(?:initializ|not found|unsupported|failed|unavailable)|unknown encoder|error (?:while )?opening encoder|hardware.*(?:initializ|failed|unavailable)/i.test(
    text
  );
}
function toolIdentity(program, env = process.env) {
  let resolved = program;
  if (!path.isAbsolute(resolved))
    for (const dir of (env.PATH || '').split(path.delimiter)) {
      const p = path.join(
        dir,
        program + (process.platform === 'win32' && !program.endsWith('.exe') ? '.exe' : '')
      );
      if (fs.existsSync(p)) {
        resolved = p;
        break;
      }
    }
  let stamp;
  try {
    const s = fs.statSync(resolved);
    stamp = [fs.realpathSync(resolved), s.size, s.mtimeMs];
  } catch {
    stamp = [resolved];
  }
  return crypto
    .createHash('sha256')
    .update(JSON.stringify([VERSION, process.platform, process.arch, os.release(), stamp]))
    .digest('hex');
}
function cacheRoot(workDir) {
  return path.resolve(
    process.env.LIKEAI_MEDIA_CACHE_DIR ||
      path.join(
        workDir || process.env.LIKEAI_WORK_DIR || path.join(__dirname, '../../runtime/renderer'),
        'media-cache'
      )
  );
}
function mltRuntime({ optional = false } = {}) {
  const windowsCache = path.resolve(__dirname, '../../runtime/toolchain/mlt/26.9.27/Shotcut');
  const configured = process.env.LIKEAI_MLT_ROOT;
  // Desktop hosts inject LIKEAI_MLT_ROOT. The development fallback keeps standalone media tests runnable.
  const macDevelopment = process.platform === 'darwin' && !configured;
  const root =
    configured ||
    (macDevelopment ? path.resolve(__dirname, '../../client/build/resources/mlt') : windowsCache);
  const options = process.platform === 'win32' ? ['melt.exe'] : ['bin/melt', 'melt', 'Contents/MacOS/melt'];
  const exe = options
    .map((p) => path.join(root, p))
    .find((file) => {
      if (!fs.statSync(file, { throwIfNoEntry: false })?.isFile()) return false;
      try {
        fs.accessSync(file, fs.constants.X_OK);
        return true;
      } catch (error) {
        if (error.code === 'EACCES' || error.code === 'ENOENT') return false;
        throw error;
      }
    });
  if (!exe && optional) return null;
  if (!exe) throw Error('MLT运行组件缺失，请修复安装');
  const repository =
    ['lib/mlt', 'lib/mlt-7', 'Contents/PlugIns/mlt']
      .map((p) => path.join(root, p))
      .find((p) => fs.existsSync(p)) || path.join(root, 'lib/mlt');
  const data = ['share/mlt', 'share/mlt-7', 'Contents/Resources/mlt']
    .map((p) => path.join(root, p))
    .find((p) => fs.existsSync(p));
  // Relocated macOS binaries otherwise look for PlugIns/mlt relative to melt.
  const args = process.platform === 'darwin' ? ['-repository', repository] : [];
  return {
    exe,
    args,
    env: {
      ...process.env,
      MLT_REPOSITORY: repository,
      MLT_DATA: data || path.join(root, 'share/mlt'),
      MLT_NO_VDPAU: '1',
      QT_QPA_PLATFORM: 'offscreen',
      MLT_AVFORMAT_PRODUCER_CACHE: '8',
      MLT_PRODUCER_CACHE: '8',
      PATH: path.dirname(exe) + path.delimiter + root + path.delimiter + (process.env.PATH || ''),
    },
  };
}
function probeXML({ width, height, fps }) {
  return `<?xml version="1.0"?><mlt producer="probe"><profile frame_rate_num="${fps}" frame_rate_den="1" width="${width}" height="${height}" progressive="1" sample_aspect_num="1" sample_aspect_den="1" display_aspect_num="${width}" display_aspect_den="${height}" colorspace="709"/><producer id="probe" in="0" out="1"><property name="mlt_service">color</property><property name="resource">black</property></producer></mlt>`;
}
async function selectEncoder(spec, deps = {}) {
  const run = deps.run || runMediaTool,
    tool = spec.tool || 'ffmpeg',
    runtime = tool === 'mlt' ? deps.runtime || mltRuntime() : null;
  const program = runtime?.exe || process.env.LIKEAI_FFMPEG || 'ffmpeg';
  const identity = deps.identity || toolIdentity(program),
    allocation = budget(spec);
  const software = {
    backend: 'cpu',
    codec: 'libx264',
    tool,
    identity,
    threads: allocation.threads,
    budget: allocation,
    reason: 'software',
  };
  if (process.env.LIKEAI_MEDIA_HARDWARE === 'off' || !(deps.backends || candidates()).length) return software;
  const plain = require('./media-cache.cjs').plain,
    root = plain(cacheRoot(spec.workDir)),
    folder = plain(path.join(root, 'capabilities'));
  fs.mkdirSync(folder, { recursive: true });
  let compiled;
  if (tool === 'ffmpeg') {
    try {
      compiled = await run(program, ['-hide_banner', '-encoders'], {
        signal: spec.signal,
        label: '读取编码器能力',
        timeoutMs: 5000,
      });
    } catch (e) {
      if (spec.signal?.aborted) throw e;
      return { ...software, reason: 'capability-query-unavailable' };
    }
  }
  for (const backend of deps.backends || candidates()) {
    if (compiled && !new RegExp('\\b' + CODECS[backend] + '\\b').test(compiled)) continue;
    const key = crypto
      .createHash('sha256')
      .update(
        JSON.stringify([
          identity,
          tool,
          backend,
          spec.purpose,
          spec.width,
          spec.height,
          spec.fps,
          spec.bitrate,
        ])
      )
      .digest('hex');
    const file = plain(path.join(folder, key + '.json'));
    let saved;
    try {
      saved = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch {}
    const plan = {
      ...software,
      backend,
      codec: CODECS[backend],
      reason: 'initialized',
      capabilityFile: file,
    };
    if (saved?.expires > Date.now() && typeof saved.ok === 'boolean') {
      if (saved.ok) return { ...plan, reason: 'cached-initialization' };
      continue;
    }
    spec.report?.({ stage: 'checking-encoder' });
    let temp,
      ok = false;
    try {
      const args = videoArgs(backend, { ...spec, threads: allocation.threads });
      if (tool === 'ffmpeg')
        await run(
          program,
          [
            '-nostdin',
            '-v',
            'error',
            '-f',
            'lavfi',
            '-i',
            `color=c=black:s=${spec.width}x${spec.height}:r=${spec.fps}`,
            '-frames:v',
            '2',
            '-an',
            ...args,
            '-f',
            'null',
            '-',
          ],
          { signal: spec.signal, label: '初始化硬件编码器', timeoutMs: 5000 }
        );
      else {
        temp = path.join(folder, 'probe-' + crypto.randomUUID() + '.mlt');
        fs.writeFileSync(temp, probeXML(spec), { flag: 'wx', mode: 0o600 });
        const result = await run(
          program,
          [
            ...runtime.args,
            `xml:${temp}`,
            'in=0',
            'out=1',
            '-consumer',
            `avformat:${process.platform === 'win32' ? 'NUL' : '/dev/null'}`,
            'f=null',
            'an=1',
            ...mltOptions(plan, spec),
          ],
          {
            signal: spec.signal,
            env: runtime.env,
            cwd: path.dirname(program),
            label: '初始化MLT硬件编码器',
            timeoutMs: 5000,
            captureDetails: true,
          }
        );
        if (backendFailure({ diagnostic: { stderr: result?.stderr } }))
          throw Error('MLT硬件编码器初始化未成功');
      }
      ok = true;
    } catch (e) {
      if (spec.signal?.aborted) throw e;
    } finally {
      if (temp) fs.unlinkSync(temp);
    }
    const staging = file + '.' + crypto.randomUUID() + '.tmp';
    try {
      fs.writeFileSync(
        staging,
        JSON.stringify({ ok, expires: Date.now() + (ok ? 12 * 3600e3 : 30 * 60e3) }),
        { mode: 0o600 }
      );
      fs.renameSync(staging, file);
    } finally {
      if (fs.existsSync(staging)) fs.unlinkSync(staging);
    }
    if (ok) return plan;
  }
  return { ...software, reason: 'no-initialized-hardware' };
}
function invalidate(plan) {
  if (plan.capabilityFile)
    try {
      fs.writeFileSync(plan.capabilityFile, JSON.stringify({ ok: false, expires: Date.now() + 30 * 60e3 }), {
        mode: 0o600,
      });
    } catch {}
}
async function encodeWithFallback(spec, execute, deps = {}) {
  const plan = await selectEncoder(spec, deps);
  try {
    return { value: await execute(plan), plan };
  } catch (error) {
    if (plan.backend === 'cpu' || spec.signal?.aborted || !backendFailure(error)) throw error;
    invalidate(plan);
    spec.report?.({ stage: 'encoder-fallback' });
    const fallback = {
      ...plan,
      backend: 'cpu',
      codec: 'libx264',
      reason: 'hardware-initialization-fallback',
    };
    return { value: await execute(fallback), plan: fallback };
  }
}
const executionLocation = () => (process.env.LIKEAI_MEDIA_EXECUTION === 'server' ? 'server' : 'local');
module.exports = {
  VERSION,
  CODECS,
  availableMemory,
  budget,
  candidates,
  videoArgs,
  segmentArgs,
  mltOptions,
  backendFailure,
  toolIdentity,
  cacheRoot,
  mltRuntime,
  selectEncoder,
  encodeWithFallback,
  executionLocation,
};
