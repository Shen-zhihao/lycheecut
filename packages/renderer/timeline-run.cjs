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
const { normalizeEditing, remapCaptions } = require('./runtime/editing.js');
const { createTimeMap } = require('./runtime/automation.js');
const { analysisProfile } = require('./analysis-profile.cjs');
const { mediaFailure, runMediaTool } = require('./media-process.cjs');
const { cachedMedia } = require('./media-cache.cjs');
const { timelineCacheSpec, serveCached } = require('./timeline-cache.cjs');
const { mltOptions, budget, encodeWithFallback, videoArgs } = require('./media-encoding.cjs');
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
  const probes = new Map();
  for (const [id, a] of Object.entries(assets))
    if (a.kind !== 'image') {
      const entries =
        finalExport && a.kind === 'video'
          ? 'format=duration,start_time:stream=codec_type,codec_name,duration,width,height,pix_fmt,sample_aspect_ratio,field_order,color_space,color_range,color_primaries,color_transfer,avg_frame_rate,r_frame_rate,start_time,sample_rate,channels:stream_side_data=rotation:stream_tags=rotate'
          : 'format=duration,start_time:stream=codec_type,duration,start_time,width,height';
      const data = await new Promise((resolve, reject) => {
        const p = spawn(
          process.env.LIKEAI_FFPROBE || 'ffprobe',
          ['-v', 'error', '-show_entries', entries, '-of', 'json', a.path],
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

async function runTimeline(job, { preview, analysis = false, cacheBase = true, signal, emit, workDir }) {
  job = { ...job, editing: normalizeEditing(job.editing) };
  const finalExport = !preview && !analysis && cacheBase;
  const report = (value) => emit('progress', value);
  if (finalExport) report({ stage: 'prepare' });
  if (!preview && job.subtitles === true && job.editing.captions.length) await requireCaptionRenderer(signal);
  const probes = await inspectAssets(job.assets, signal, finalExport);
  const { total, sourceTotal, map } = timelineProjection(job.timeline, job.assets, job.editing, { analysis }),
    work = path.resolve(workDir || process.env.LIKEAI_WORK_DIR);
  if (job.delivery) {
    if (preview || analysis || job.verifyMovie) throw Error('专用导出预设不能用于工程核验或媒体分析。');
    require('./delivery.cjs').deliveryFilters(job.delivery, total);
  }
  const runtime = timelineBackend(job.timeline);
  const effects = runtime.tool === 'ffmpeg';
  const sequence =
    !effects && finalExport && job.verifyMovie === true
      ? sequenceLayout(job.timeline, job.editing, probes)
      : null;
  fs.mkdirSync(work, { recursive: true });
  const file = path.join(work, 'timeline.mlt');
  if (!effects)
    fs.writeFileSync(
      file,
      timelineXML(job.timeline, job.assets, { preview, analysis, editing: job.editing, sequence })
    );
  const effectWork = effects ? fs.mkdtempSync(path.join(work, 'effects-')) : undefined;
  try {
    const prepared = effects
      ? await require('./reverseMedia.cjs').reverseMedia(job, probes, effectWork, signal)
      : undefined;
    const render = effects
      ? makeRender(job, probes, map, total, { work: effectWork, preview, analysis, prepared })
      : null;
    let child;
    async function stop() {
      const process = child;
      if (!process) return;
      // 请求中止和下一次定位可能同时停止同一个进程，等到 close 才允许启动下一路。
      await new Promise((resolve) => {
        process.once('close', resolve);
        if (!process.killed && process.exitCode === null && process.signalCode === null) process.kill();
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
        ? timelineProgress(sequence ? 'sequence-encode' : 'mlt-encode', total, job.timeline.fps, report)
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
          if (!finalExport) await produceBase(partial);
          else {
            const spec = await timelineCacheSpec(job, map, work, signal, report, runtime);
            if (sequence) spec.identity.purpose = 'timeline-sequence-base-v2';
            cachedBase = await cachedMedia({ ...spec, produce: produceBase });
            report({ stage: 'copy-base' });
            signal.throwIfAborted();
            fs.copyFileSync(cachedBase.file, partial, fs.constants.COPYFILE_EXCL);
            usedPlan = { backend: cachedBase.diagnostics.backend };
          }
          if (!fs.existsSync(partial) || fs.statSync(partial).size === 0) throw Error('本机未生成视频');
          if (job.delivery) {
            captioned = path.join(path.dirname(out), `.likeai-${crypto.randomUUID()}.delivery.mp4`);
            const result = await require('./delivery.cjs').renderDelivery(job, {
              work,
              total,
              sourceTotal,
              input: partial,
              target: captioned,
              signal,
              report,
            });
            usedPlan = result.plan;
          } else if (job.subtitles === true && job.editing.captions.length) {
            fs.writeFileSync(
              path.join(work, 'captions.ass'),
              require('./caption-ass.cjs').captionASS(
                job.editing,
                sourceTotal / 30,
                job.timeline.width,
                job.timeline.height
              )
            );
            fs.mkdirSync(path.join(work, 'fonts'), { recursive: true });
            fs.copyFileSync(captionFont, path.join(work, 'fonts/NotoSansSC.ttf'));
            captioned = path.join(path.dirname(out), `.likeai-${crypto.randomUUID()}.captions.mp4`);
            // libass 按整数毫秒取帧。先将 MP4 时基舍入毫秒，避免整毫秒边界被浮点截断到上一毫秒，烧录后恢复 30 fps。
            const burn = 'settb=1/1000,ass=captions.ass:fontsdir=fonts,settb=1/30';
            await encodeWithFallback(
              {
                tool: 'ffmpeg',
                purpose: 'final',
                width: job.timeline.width,
                height: job.timeline.height,
                fps: 30,
                workDir: work,
                signal,
                report,
              },
              (plan) => {
                const update = timelineProgress('caption-encode', total, job.timeline.fps, report);
                return runMediaTool(
                  process.env.LIKEAI_FFMPEG || 'ffmpeg',
                  [
                    '-y',
                    '-v',
                    'error',
                    '-protocol_whitelist',
                    'file,pipe',
                    '-i',
                    partial,
                    '-vf',
                    burn,
                    ...videoArgs(plan.backend, {
                      purpose: 'final',
                      width: job.timeline.width,
                      height: job.timeline.height,
                      fps: 30,
                      threads: plan.threads,
                    }),
                    '-c:a',
                    'copy',
                    '-movflags',
                    '+faststart',
                    '-stats_period',
                    '2',
                    '-progress',
                    'pipe:1',
                    '-nostats',
                    captioned,
                  ],
                  {
                    cwd: work,
                    signal,
                    label: '字幕合成',
                    duration: total / job.timeline.fps,
                    report: (percent) => update((percent * total) / 100),
                  }
                );
              }
            );
          }
          let verification;
          if (job.verifyMovie === true) {
            const file = captioned || partial;
            report({ stage: 'verify-probe' });
            const measurement = await require('./wholeReview.cjs').measureMovie(
              file,
              job.timeline,
              total,
              signal,
              report
            );
            const hash = crypto.createHash('sha256');
            const update = timelineProgress('verify-hash', fs.statSync(file).size, null, report);
            let bytes = 0;
            for await (const chunk of fs.createReadStream(file, { signal })) {
              hash.update(chunk);
              bytes += chunk.length;
              update(bytes);
            }
            verification = {
              verifiedFrames: total,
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
            path: effects ? 'ffmpeg-effects' : 'mlt-timeline',
            subtitle_pass: job.subtitles === true && job.editing.captions.length > 0,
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
        if (req.method !== 'GET' || !url.pathname.startsWith(prefix)) {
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
        if (url.pathname === prefix) {
          const data = {
            static_media: cachedBase ? prefix + 'cached.mp4' : null,
            automation: job.editing.automation,
            sourceDuration: sourceTotal / 30,
            captions: remapCaptions(job.editing.captions, createTimeMap(undefined, sourceTotal / 30), map),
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
              .replace('__EDITING__', JSON.stringify(data).replace(/</g, '\\u003c'))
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
    if (effectWork) fs.rmSync(effectWork, { recursive: true, force: true });
  }
}
module.exports = { runTimeline, encodingOptions, inspectAssets };
