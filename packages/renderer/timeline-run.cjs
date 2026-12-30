// 探测素材并按时间线能力选择预览、分析和正式导出的合成路径。
const fs = require('node:fs'),
  path = require('node:path'),
  http = require('node:http'),
  crypto = require('node:crypto');
const { makeRender, timelineBackend } = require('./clipRender.cjs');
const { spawn } = require('node:child_process');
const { timelineProgress } = require('./timelineProgress.cjs');
const { timelineProjection, timelineXML, sequenceLayout } = require('./timeline.cjs');
const { probeMediaDuration } = require('./runtime/mediaDuration.js');
const { verifyAssets } = require('./job.cjs');
const { hashFile } = require('./media-cache.cjs');
const { normalizeEditing } = require('./runtime/editing.js');
const { captionRows, hasVisibleCaptions, visibleCaptionTracks } = require('./runtime/caption-layer.js');
const { analysisProfile } = require('./analysis-profile.cjs');
const { mediaFailure, runMediaTool } = require('./media-process.cjs');
const { planRange, finalMedia } = require('./timelineExport.cjs');
const { serveCached } = require('./timeline-cache.cjs');
const { prepareSequences } = require('./sequenceRender.cjs');
const { mediaSlots } = require('./sequenceGraph.cjs');
const { watchDiskSpace } = require('./resources.cjs');
const {
  previewSettings,
  createPreviewSession,
  snapshotPreviewSources,
  sourceStamp,
} = require('./previewProxy.cjs');
const { mltOptions, budget, encodeWithFallback } = require('./media-encoding.cjs');
function encodingOptions({ preview = false, analysis = false, duration, width, height, plan }) {
  if (preview && analysis) throw Error('分析编码不能使用交互预览模式');
  const allocation = budget({ width, height }),
    p = analysis ? analysisProfile({ duration, width, height }) : { width, height, fps: 30 };
  plan = plan || { backend: 'cpu', threads: analysis ? p.threads : allocation.threads };
  // 预览保留 AAC 编码器起始延迟的时间信息，避免第一帧被拉长。负 real_time 禁止解码慢时丢帧。
  return [
    ...mltOptions(plan, { ...p, purpose: analysis ? 'analysis' : preview ? 'preview' : 'final' }),
    'acodec=aac',
    'ar=48000',
    'ac=2',
    `real_time=${preview ? '-1' : -plan.threads}`,
    'terminate_on_pause=1',
    `ab=${analysis ? '64k' : '192k'}`,
    ...(preview
      ? [
          'vprofile=baseline',
          'level=3.1',
          'bf=0',
          'g=6',
          'movflags=frag_keyframe+delay_moov+default_base_moof',
        ]
      : ['movflags=+faststart']),
  ];
}
async function inspectAssets(assets, signal, finalExport) {
  await verifyAssets(assets);
  return probeAssets(assets, signal, finalExport);
}
async function probeAssets(assets, signal, finalExport, nested = false) {
  const probes = new Map();
  for (const [id, a] of Object.entries(assets))
    if (a.kind !== 'image') {
      const entries =
        finalExport && a.kind === 'video'
          ? 'format=duration,start_time:stream=codec_type,codec_name,duration,width,height,nb_frames,pix_fmt,sample_aspect_ratio,field_order,color_space,color_range,color_primaries,color_transfer,avg_frame_rate,r_frame_rate,start_time,sample_rate,channels:stream_side_data=rotation:stream_tags=rotate'
          : 'format=duration,start_time:stream=codec_type,duration,start_time,width,height';
      const data = await new Promise((resolve, reject) => {
        const p = spawn(
          process.env.LIKEAI_FFPROBE || 'ffprobe',
          [
            '-v',
            'error',
            ...(nested
              ? [
                  '-protocol_whitelist',
                  'file',
                  '-format_whitelist',
                  'mov,matroska,webm,avi,mpeg,mpegts,mp3,wav,flac,ogg,aac',
                ]
              : []),
            '-show_entries',
            entries,
            '-of',
            'json',
            a.path,
          ],
          { windowsHide: true, signal, timeout: 20000 }
        );
        let text = '';
        p.stdout.on('data', (d) => {
          text += d;
          if (text.length > 100000) p.kill();
        });
        p.stderr.resume();
        p.once('error', reject);
        p.once('close', (code) => {
          try {
            if (code !== 0) throw Error();
            resolve(JSON.parse(text));
          } catch {
            reject(Error('无法读取素材时长'));
          }
        });
      });
      a.duration = probeMediaDuration(data, a.kind);
      if (a.kind === 'video') {
        a.has_audio = data.streams.some((stream) => stream.codec_type === 'audio');
        // 工程入点以画面的首帧为零。FFmpeg 的输入 -ss 则相对封装起点。
        const video = data.streams.find((stream) => stream.codec_type === 'video');
        const offset = Number(video.start_time) - Number(data.format.start_time);
        if (Number.isFinite(offset) && offset > 0) video.inputOffset = offset;
      }
      probes.set(id, data.streams);
    }
  return probes;
}

const captionFont = path.resolve(__dirname, '../templates/_shared/fonts/NotoSansSC-Variable.ttf');
async function requireCaptionRenderer(signal) {
  const filters = await runMediaTool(
    process.env.LIKEAI_FFMPEG || 'ffmpeg',
    ['-nostdin', '-hide_banner', '-filters'],
    {
      label: '检查字幕合成组件',
      signal,
      timeoutMs: 5000,
    }
  );
  if (
    !/^\s*\S+\s+ass\s+V->V\b/m.test(filters) ||
    !fs.statSync(captionFont, { throwIfNoEntry: false })?.isFile()
  ) {
    throw Object.assign(Error('本机缺少字幕合成组件或配套字体，无法按当前字幕设置生成视频。'), {
      code: 'not_ready',
    });
  }
}

async function servePreviewCache(req, res, url, status, session, total, work) {
  const send = (code, value) => {
    if (res.destroyed) return;
    res.writeHead(code, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(value));
  };
  if (req.headers.origin && req.headers.origin !== 'http://127.0.0.1:' + req.socket.localPort)
    return send(403, { code: 'invalid_origin' });
  const query = url.searchParams;
  const whole = status && query.size === 0;
  const readFrame = (name) => {
    const value = query.get(name);
    return value !== null && /^\d+$/.test(value) ? Number(value) : NaN;
  };
  const start = whole ? 0 : readFrame('frame');
  const end = whole ? total : readFrame('endFrame');
  if (
    (!whole && query.size !== 2) ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < 0 ||
    end <= start ||
    end > total ||
    req.headers['transfer-encoding'] ||
    Number(req.headers['content-length'] ?? 0) !== 0
  )
    return send(400, { code: 'invalid_range' });

  const controller = new AbortController();
  const cancel = () => controller.abort();
  res.once('close', cancel);
  try {
    const result = status
      ? session.cacheStatus(start, end)
      : await session.prerender(start, work, controller.signal);
    send(200, result);
  } catch (error) {
    if (error.code === 'busy' || error.code === 'source_changed') send(409, { code: error.code });
    else send(503, { code: 'cache_unavailable' });
  } finally {
    res.off('close', cancel);
  }
}

async function verifySequenceAssets(job, signal) {
  const assets = structuredClone(job.assets);
  const slots = mediaSlots(job.timeline);
  for (const source of Object.values(job.timeline.sequenceSources ?? {}))
    for (const slot of mediaSlots(source?.timeline)) slots.add(slot);
  if (
    !assets ||
    typeof assets !== 'object' ||
    Array.isArray(assets) ||
    slots.size > 1024 ||
    Object.keys(assets).length !== slots.size
  )
    throw Error('嵌套工程素材表与引用不匹配。');
  const originals = new Map();
  for (const slot of slots) {
    const asset =
      typeof slot === 'string' &&
      /^[a-z][a-z0-9_]{0,31}$/.test(slot) &&
      Object.hasOwn(assets, slot) &&
      assets[slot];
    const file = asset?.path;
    if (
      !['image', 'audio', 'video'].includes(asset?.kind) ||
      typeof file !== 'string' ||
      !path.isAbsolute(file) ||
      /^[\\/]{2}|[\r\n\0]/.test(file) ||
      !fs.lstatSync(file, { throwIfNoEntry: false })?.isFile() ||
      (asset.sha256 !== undefined &&
        (typeof asset.sha256 !== 'string' || !/^[a-f0-9]{64}$/i.test(asset.sha256)))
    )
      throw Error('子序列素材槽位、路径或摘要无效。');
    originals.set(file, sourceStamp(file));
  }
  const digests = new Map();
  for (const asset of Object.values(assets)) {
    signal.throwIfAborted();
    const digest = digests.get(asset.path) ?? (await hashFile(asset.path, signal));
    digests.set(asset.path, digest);
    if (asset.sha256 !== undefined && asset.sha256.toLowerCase() !== digest)
      throw Error('素材在任务保存后发生变化。');
    asset.sha256 = digest;
  }
  return { assets, originals };
}

async function runTimeline(job, options) {
  const { signal, preview, analysis, workDir, emit } = options;
  signal.throwIfAborted();
  if (!job.timeline?.nested?.length) return renderTimeline(job, options);
  const { assets, originals } = await verifySequenceAssets(job, signal);
  const sequenceFiles = preview ? new Map() : undefined;
  const probes = await probeAssets(assets, signal, true, true);
  const projection = timelineProjection(job.timeline, assets, job.editing, { analysis });
  if (job.delivery?.profile?.kind === 'subtitles')
    return renderTimeline(job, options, { probes, projection, originals });
  const base = path.resolve(workDir || process.env.LIKEAI_WORK_DIR);
  fs.mkdirSync(base, { recursive: true });
  if (!fs.lstatSync(base).isDirectory()) throw Error('子序列工作目录无效。');
  const work = fs.mkdtempSync(path.join(base, 'sequences-'));
  try {
    const disk = new AbortController();
    const active = AbortSignal.any([signal, disk.signal]);
    const guard = watchDiskSpace([work], (error) => disk.abort(error));
    let flat;
    try {
      active.throwIfAborted();
      flat = await prepareSequences({ ...job, assets }, projection.sequences, probes, {
        work,
        signal: active,
        report: (value) => emit('progress', value),
        requireCaptionRenderer,
        sequenceFiles,
        previewAlpha: preview === true && !!previewSettings(job.previewSettings).alphaView,
      });
      guard.inspect();
      active.throwIfAborted();
    } catch (error) {
      throw disk.signal.reason ?? error;
    } finally {
      guard.stop();
    }
    signal.throwIfAborted();
    for (const [file, stamp] of originals)
      if (sourceStamp(file) !== stamp) throw Error('子序列素材已变化，请重新打开工程。');
    return await renderTimeline(flat, options, { probes, projection, originals, sequenceFiles });
  } finally {
    fs.rmSync(work, { recursive: true, force: true });
  }
}

async function renderTimeline(
  job,
  { preview, analysis = false, cacheBase = true, signal, emit, workDir, inspectMovie },
  preparedSequences
) {
  job = { ...job, editing: normalizeEditing(job.editing) };
  const settings = preview === true ? previewSettings(job.previewSettings) : undefined;
  if (settings) job.assets = structuredClone(job.assets);
  const finalExport = !preview && !analysis && cacheBase;
  const report = (value) => emit('progress', value);
  if (finalExport) report({ stage: 'prepare' });
  const qualityOffset = job.delivery?.start ?? 0;
  const detailed = job.delivery != null && Object.hasOwn(job.delivery, 'profile');
  if (detailed && (!finalExport || job.verifyMovie || job.kind !== 'timeline'))
    throw Error('自定义格式只适用于本机多轨导出。');
  const captionTracks =
    !preview && (!detailed || job.delivery.profile?.kind === 'video') && job.subtitles === true
      ? visibleCaptionTracks(job.editing)
      : [];
  if (captionTracks.length) await requireCaptionRenderer(signal);
  const originals = settings && snapshotPreviewSources(job);
  if (originals && preparedSequences)
    for (const [file, stamp] of preparedSequences.originals) originals.set(file, stamp);
  let probes =
    preparedSequences?.probes ??
    (await inspectAssets(job.assets, signal, finalExport || !!job.delivery || preview === true));
  let projection =
    preparedSequences?.projection ?? timelineProjection(job.timeline, job.assets, job.editing, { analysis });
  // 选区可能裁掉整条主轨或最长的一句。先按目标画幅分配全片行位，仅保存本次渲染的排版，
  // 不把选区外的文字和时码带进切片。普通导出和视频预设共用这一份行位。
  if (
    captionTracks.length > 1 &&
    job.delivery &&
    (job.delivery.start || job.delivery.end !== projection.total)
  ) {
    const rows = captionRows(captionTracks, job.delivery.width, job.delivery.height);
    job.editing.captionRowLayout = new Map(
      rows.map(({ id, style, height, offset }) => [id, { style, height, offset }])
    );
  }
  // 旧版缓存探测限制一小时，分段拼接假定每帧 1600 个采样。超长嵌套和非 30 帧序列使用显式编码。
  const longSequence = preparedSequences && projection.total > 3600 * projection.fps;
  if (!detailed && finalExport && (projection.fps !== 30 || longSequence) && !job.verifyMovie) {
    const { width, height } = job.timeline;
    const delivery = job.delivery ?? { width, height, start: 0, end: projection.total, x: 0.5, y: 0.5 };
    job = {
      ...job,
      delivery: {
        ...delivery,
        profile: {
          kind: 'video',
          codec: 'h264',
          container: 'mp4',
          fps: projection.fps,
          audio: 'aac',
          audioKbps: 192,
          encoder: 'auto',
        },
      },
    };
    return require('./profileDelivery.cjs').exportProfile(job, { projection, probes, signal, emit, report });
  }
  if (detailed)
    return require('./profileDelivery.cjs').exportProfile(job, { projection, probes, signal, emit, report });
  if (job.delivery) {
    if (preview || analysis || job.verifyMovie) throw Error('专用导出预设不能用于工程核验或媒体分析。');
    const selected = planRange(job, probes, projection.total, report);
    if (selected !== job) {
      job = selected;
      projection = timelineProjection(job.timeline, job.assets, job.editing);
    }
  }
  const { total, sourceTotal, map } = projection;
  const burnCaptions = job.subtitles === true && hasVisibleCaptions(job.editing);
  const work = path.resolve(workDir || process.env.LIKEAI_WORK_DIR);
  const frames = job.delivery ? job.delivery.end - job.delivery.start : total;
  const session =
    settings &&
    createPreviewSession(job, probes, {
      settings,
      total,
      work,
      signal,
      report,
      originals,
      sequenceFiles: preparedSequences?.sequenceFiles,
    });
  const runtime = timelineBackend(job.timeline, {
    preferFfmpeg: session?.windowed || !!settings?.alphaView || job.preferFfmpeg === true,
  });
  const effects = runtime.tool === 'ffmpeg';
  const sequence =
    !effects && finalExport && (job.verifyMovie === true || !!job.delivery)
      ? sequenceLayout(job.timeline, job.editing, probes)
      : null;
  fs.mkdirSync(work, { recursive: true });
  const file = path.join(work, 'timeline.mlt');
  const effectWork = effects ? fs.mkdtempSync(path.join(work, 'effects-')) : undefined;
  try {
    const maxSide = settings?.maxSide;
    if (session && !session.windowed) ({ job, probes } = await session.prepare());
    if (!effects)
      fs.writeFileSync(
        file,
        timelineXML(job.timeline, job.assets, { preview, analysis, editing: job.editing, sequence, maxSide })
      );
    const prepared =
      effects && !session?.windowed
        ? await require('./reverseMedia.cjs').reverseMedia(job, probes, effectWork, signal)
        : undefined;
    const render =
      effects && !session?.windowed
        ? makeRender(job, probes, map, total, { work: effectWork, preview, analysis, prepared, maxSide })
        : null;
    let child;
    async function stop() {
      if (session?.windowed) return session.stop();
      const process = child;
      if (!process) return;
      // 请求中止和下一次定位可能同时停止同一个进程，等到 close 才允许启动下一路。
      await new Promise((resolve) => {
        process.once('close', resolve);
        // 暂停或跳转后，播放器不再消费旧的片段流。先解除背压，防止写满管道的
        // 编码器一直等待读取，导致后续 seek 卡在 stop。预览没有待发布的成片。
        if (preview) {
          process.stdout.unpipe();
          process.stdout.resume();
        }
        if (!process.killed && process.exitCode === null && process.signalCode === null)
          process.kill(preview ? 'SIGKILL' : 'SIGTERM');
      });
    }
    function start(frame, target, plan) {
      signal.throwIfAborted();
      const args = render
        ? render(frame, target, plan)
        : [
            ...runtime.args,
            '-progress2',
            `xml:${file}`,
            `in=${frame}`,
            `out=${total - 1}`,
            '-consumer',
            `avformat:${target}`,
            'f=mp4',
            ...encodingOptions({
              preview,
              analysis,
              duration: map.duration,
              width: job.timeline.width,
              height: job.timeline.height,
              plan,
            }),
          ];
      // 先以 RGBA 居中补边，避免色度子采样要求偶数起点导致向左偏一像素。最终仍为 yuv420p。
      if (sequence?.aspectRatios.size) args.push('mlt_image_format=rgba');
      const p = spawn(runtime.exe, args, {
        cwd: effects ? effectWork : path.dirname(runtime.exe),
        env: runtime.env,
        windowsHide: true,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child = p;
      const update = finalExport
        ? timelineProgress(
            sequence ? 'sequence-encode' : effects ? 'ffmpeg-encode' : 'mlt-encode',
            total,
            job.timeline.fps,
            (event) => report({ ...event, backend: plan.backend })
          )
        : null;
      p.mediaStderr = '';
      let carry = '',
        lastAt = 0;
      p.stderr.on('data', (data) => {
        p.mediaStderr = (p.mediaStderr + data).slice(-8000);
        if (preview) return;
        carry += data.toString();
        const rows = carry.split(/[\r\n]/);
        carry = rows.pop().slice(-2000);
        for (const line of rows) {
          if (effects && line.startsWith('frame=')) {
            const count = Number(line.slice(6));
            if (Number.isSafeInteger(count)) update?.(count);
            continue;
          }
          const percent = line.match(/percentage:\s*(\d+(?:\.\d+)?)/i);
          if (!percent) continue;
          if (update) {
            const current = line.match(/Current Frame:\s*(\d+)/i);
            update(current ? Number(current[1]) + 1 : (Number(percent[1]) * total) / 100);
          } else if (Date.now() - lastAt >= 250) {
            lastAt = Date.now();
            report({ stage: 'mlt-encode', percent: Math.min(99.9, Number(percent[1])) });
          }
        }
      });
      p.once('close', () => {
        if (child === p) child = null;
      });
      return p;
    }
    const abort = () => {
      void stop();
    };
    signal.addEventListener('abort', abort, { once: true });
    let server, cachedBase;
    try {
      if (!preview) {
        const out = path.resolve(job.output.path);
        if (path.extname(out).toLowerCase() !== '.mp4' || fs.existsSync(out))
          throw Error('请选择新的 MP4 文件名');
        // Publish only a complete export; never leave a partial final file.
        const partial = path.join(path.dirname(out), `.likeai-${crypto.randomUUID()}.mp4`);
        let captioned;
        let usedPlan;
        const renderSize = analysis
          ? analysisProfile({
              duration: map.duration,
              width: job.timeline.width,
              height: job.timeline.height,
            })
          : job.timeline;
        try {
          const produceBase = async (target) => {
            const encoded = await encodeWithFallback(
              {
                tool: runtime.tool,
                purpose: analysis ? 'analysis' : 'final',
                ...renderSize,
                duration: map.duration,
                workDir: work,
                signal,
                report,
              },
              (plan) =>
                new Promise((resolve, reject) => {
                  if (fs.existsSync(target)) fs.unlinkSync(target);
                  const process = start(0, target, plan);
                  process.stdout.resume();
                  const label = analysis ? '生成变速分析副本' : '多轨导出';
                  process.once('error', () =>
                    reject(mediaFailure(label, { stderr: process.mediaStderr, aborted: signal.aborted }))
                  );
                  process.once('close', (code, stoppedBy) =>
                    code === 0 && !signal.aborted
                      ? resolve()
                      : reject(
                          mediaFailure(label, {
                            code,
                            signal: stoppedBy,
                            stderr: process.mediaStderr,
                            aborted: signal.aborted,
                          })
                        )
                  );
                })
            );
            usedPlan = encoded.plan;
            if (finalExport) report({ stage: 'verify-base' });
            return {
              diagnostics: {
                backend: encoded.plan.backend,
                path: effects ? 'ffmpeg-effects' : sequence ? 'mlt-sequence' : 'mlt-base',
              },
            };
          };
          if (!finalExport) {
            await produceBase(partial);
            if (job.delivery || burnCaptions) {
              captioned = path.join(path.dirname(out), '.likeai-' + crypto.randomUUID() + '.captions.mp4');
              const delivery = job.delivery ?? {
                width: job.timeline.width,
                height: job.timeline.height,
                start: 0,
                end: total,
                x: 0.5,
                y: 0.5,
              };
              await require('./delivery.cjs').renderDelivery(
                { ...job, delivery },
                { work, sourceTotal, total, input: partial, target: captioned, signal, report }
              );
            }
          } else {
            cachedBase = await finalMedia(
              {
                job,
                work: effectWork ?? work,
                probes,
                signal,
                report,
                runtime,
                sequence,
                nested: !!preparedSequences,
                sourceTotal,
                map,
                total,
                prepared,
              },
              produceBase
            );
            usedPlan = cachedBase.diagnostics;
            report({ stage: 'copy-base', backend: usedPlan.backend });
            signal.throwIfAborted();
            await fs.promises.copyFile(
              cachedBase.file,
              partial,
              fs.constants.COPYFILE_EXCL | fs.constants.COPYFILE_FICLONE
            );
          }
          if (!fs.existsSync(partial) || fs.statSync(partial).size === 0) throw Error('本机未生成视频');
          let verification;
          if (finalExport || job.delivery || job.verifyMovie === true) {
            const file = captioned || partial;
            report({ stage: 'verify-probe' });
            const measurement = await require('./wholeReview.cjs').measureMovie(
              file,
              job.delivery ?? job.timeline,
              frames,
              signal,
              report,
              {
                collectQuality: finalExport,
                audio:
                  job.verifyMovie === true ||
                  cachedBase?.hasAudio === true ||
                  (!job.timeline.master?.muted &&
                    job.timeline.clips.some(
                      (clip) =>
                        !clip.disabled &&
                        !clip.audioMuted &&
                        !clip.audioDetached &&
                        probes.get(clip.asset)?.some((stream) => stream.codec_type === 'audio') &&
                        job.timeline.tracks.some((track) => track.id === clip.track && !track.muted)
                    )),
              }
            );
            const hash = crypto.createHash('sha256');
            const update = timelineProgress('verify-hash', fs.statSync(file).size, null, report);
            let bytes = 0;
            for await (const chunk of fs.createReadStream(file, { signal })) {
              hash.update(chunk);
              bytes += chunk.length;
              update(bytes);
            }
            // 仅进程内的审片回调可使用解码数据。回执中没有逐帧电平和灰度信息。
            inspectMovie?.(measurement);
            verification = {
              ...(measurement.signals && {
                quality: require('./movieQuality.cjs').movieQuality(
                  job,
                  sourceTotal,
                  measurement.signals,
                  frames,
                  projection.fps,
                  qualityOffset
                ),
              }),
              verifiedFrames: frames,
              audioSamples: measurement.samples,
              verifiedSha256: hash.digest('hex'),
            };
          }
          if (finalExport) report({ stage: 'publishing' });
          signal.throwIfAborted();
          fs.linkSync(captioned || partial, out);
          emit('result', {
            ...verification,
            output_path: out,
            bytes: fs.statSync(out).size,
            backend: usedPlan.backend,
            execution: require('./media-encoding.cjs').executionLocation(),
            path: usedPlan.path?.startsWith('mlt-')
              ? 'mlt-timeline'
              : (usedPlan.path ?? (effects ? 'ffmpeg-effects' : 'mlt-timeline')),
            ...(usedPlan.total_chunks && {
              total_chunks: usedPlan.total_chunks,
              completed_chunks: usedPlan.total_chunks,
              reused_chunks: cachedBase.cacheHit ? usedPlan.total_chunks : usedPlan.reused_chunks,
            }),
            subtitle_pass: burnCaptions,
          });
        } finally {
          if (fs.existsSync(partial)) fs.unlinkSync(partial);
          if (captioned && fs.existsSync(captioned)) fs.unlinkSync(captioned);
        }
        return { backend: usedPlan.backend };
      }
      const prefix = '/' + crypto.randomBytes(24).toString('hex') + '/';
      let serial = Promise.resolve(),
        latestStream = 0;
      server = http.createServer((req, res) => {
        const url = new URL(req.url, 'http://127.0.0.1');
        const warming = session && url.pathname === prefix + 'prerender' && req.method === 'POST';
        if ((!warming && req.method !== 'GET') || !url.pathname.startsWith(prefix)) {
          res.writeHead(404);
          res.end();
          return;
        }
        if (url.pathname === prefix + 'cached.mp4' && cachedBase) {
          serveCached(req, res, cachedBase.file);
          return;
        }
        const runtimeFile = {
          'caption-layer.js': 'runtime/caption-layer.js',
          'automation.js': 'runtime/automation.js',
          'editing.js': 'runtime/editing.js',
          'time-values.js': 'runtime/time-values.js',
          'caption-font.ttf': '../templates/_shared/fonts/NotoSansSC-Variable.ttf',
        }[url.pathname.slice(prefix.length)];
        if (runtimeFile) {
          res.setHeader('Content-Type', runtimeFile.endsWith('.ttf') ? 'font/ttf' : 'text/javascript');
          res.end(fs.readFileSync(path.resolve(__dirname, runtimeFile)));
          return;
        }
        res.setHeader('Cache-Control', 'no-store');
        res.setHeader('X-Content-Type-Options', 'nosniff');
        if (warming || (session && url.pathname === prefix + 'cache-status')) {
          void servePreviewCache(req, res, url, !warming, session, total, effectWork);
          return;
        }
        if (url.pathname === prefix) {
          const data = {
            static_media: cachedBase ? prefix + 'cached.mp4' : null,
            automation: job.editing.automation,
            fps: projection.fps,
            sourceDuration: sourceTotal / projection.fps,
            // 与后续字幕消息相同，传入源时码，由预览页一次性映射所有可见轨。
            captions: job.editing.captions,
            caption_primary_enabled: job.editing.caption_primary_enabled,
            caption_tracks: job.editing.caption_tracks,
            style: job.editing.caption_style,
            enabled: job.subtitles === true,
            width: job.timeline.width,
            height: job.timeline.height,
          };
          res.setHeader('Content-Type', 'text/html; charset=utf-8');
          res.setHeader(
            'Content-Security-Policy',
            "default-src 'none'; script-src 'self' 'unsafe-inline'; style-src 'unsafe-inline'; font-src 'self'; media-src 'self' blob:; connect-src 'self'; base-uri 'none'"
          );
          res.end(
            fs
              .readFileSync(path.join(__dirname, 'timeline-preview.html'), 'utf8')
              .replace('__DURATION__', String(total))
              .replace('__PREFIX__', prefix)
              .replace('__EDITING__', () => JSON.stringify(data).replace(/</g, '\\u003c'))
          );
          return;
        }
        if (url.pathname !== prefix + 'stream') {
          res.writeHead(404);
          res.end();
          return;
        }
        const frame = Number(url.searchParams.get('frame'));
        if (!Number.isSafeInteger(frame) || frame < 0 || frame >= total) {
          res.writeHead(400);
          res.end();
          return;
        }
        const requestId = ++latestStream;
        serial = serial
          .then(async () => {
            if (requestId !== latestStream || res.destroyed) {
              res.destroy();
              return;
            }
            await stop();
            if (requestId !== latestStream || res.destroyed || signal.aborted) {
              res.destroy();
              return;
            }
            res.setHeader('Content-Type', 'video/mp4');
            if (session?.windowed) {
              session.stream(frame, res, effectWork);
              return;
            }
            session?.checkSources();
            const p = start(frame, 'pipe:1');
            p.stdout.pipe(res);
            res.once('close', () => {
              if (child === p) void stop();
            });
            p.once('error', () => res.destroy());
            p.once('close', (code) => {
              if (code !== 0 && !res.destroyed) res.destroy();
            });
          })
          .catch(() => res.destroy());
      });
      await new Promise((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, '127.0.0.1', resolve);
      });
      emit('preview', { url: `http://127.0.0.1:${server.address().port}${prefix}` });
      await new Promise((resolve) => {
        if (signal.aborted) resolve();
        else signal.addEventListener('abort', resolve, { once: true });
      });
    } finally {
      signal.removeEventListener('abort', abort);
      await stop();
      if (server) {
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
      }
      cachedBase?.cleanup();
    }
  } finally {
    session?.cleanup();
    if (effectWork) fs.rmSync(effectWork, { recursive: true, force: true });
  }
}
module.exports = { runTimeline, encodingOptions, inspectAssets };
