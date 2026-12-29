const fs = require('node:fs'),
  path = require('node:path');
const { normalizeAutomation, automationValue, createTimeMap } = require('./runtime/automation.js');
const { analysisProfile, validateAnalysisOutput } = require('./analysis-profile.cjs');
const {
  VERSION,
  videoArgs,
  encodeWithFallback,
  toolIdentity,
  mltRuntime,
  budget,
} = require('./media-encoding.cjs');
const { cachedMedia, hashFile } = require('./media-cache.cjs');
const { runMediaTool } = require('./media-process.cjs');
function classifyAutomation(value, duration) {
  const { points } = normalizeAutomation(value),
    values = [
      automationValue(points, 0),
      ...points.filter((p) => p.at > 0 && p.at < duration),
      automationValue(points, duration),
    ];
  const speed = values[0].speed,
    gain = values[0].gain,
    constantSpeed = values.every((p) => p.speed === speed),
    constantGain = values.every((p) => p.gain === gain);
  const useMlt = !constantSpeed || (!constantGain && points.length > 32);
  return {
    points,
    speed,
    gain,
    constantSpeed,
    constantGain,
    useMlt,
    identity: constantSpeed && constantGain && speed === 1 && gain === 1,
    path: useMlt
      ? 'mlt-curve'
      : speed !== 1
        ? 'ffmpeg-speed'
        : !constantGain || gain !== 1
          ? 'ffmpeg-volume'
          : 'ffmpeg-normalize',
  };
}
function atempo(speed) {
  const values = [];
  let remaining = speed;
  while (remaining > 2) {
    values.push(2);
    remaining /= 2;
  }
  while (remaining < 0.5) {
    values.push(0.5);
    remaining /= 0.5;
  }
  values.push(remaining);
  return values.map((v) => 'atempo=' + v).join(',');
}
// volume的t为调速后时间；以同一source-time平滑函数评估，保持原有曲线语义。
function volumeExpression(points, speed) {
  let out = String(points.at(-1).gain);
  for (let i = points.length - 2; i >= 0; i--) {
    const a = points[i],
      b = points[i + 1],
      u = `((t*${speed}-${a.at})/${b.at - a.at})`;
    out = `if(lt(t*${speed},${b.at}),${a.gain}+(${b.gain - a.gain})*${u}*${u}*(3-2*${u}),${out})`;
  }
  return `if(isnan(t),${points[0].gain},${out})`;
}
function reusableAnalysis(info, bytes) {
  try {
    validateAnalysisOutput(info, bytes, info.duration, info.hasAudio);
  } catch {
    return false;
  }
  return (
    !!info.isMP4 &&
    info.rotation === 0 &&
    info.squarePixels &&
    info.stableRate &&
    Math.abs(info.videoStart || 0) < 0.01 &&
    Math.abs(info.audioStart || 0) < 0.01
  );
}
function prepareArgs(
  file,
  out,
  info,
  profile,
  operation,
  plan,
  { purpose = 'analysis', copyVideo = false, duration } = {}
) {
  const args = [
    '-nostdin',
    '-v',
    'error',
    '-y',
    '-filter_threads',
    String(plan.threads),
    '-protocol_whitelist',
    'file,pipe',
    '-threads',
    String(plan.threads),
    '-i',
    file,
    '-map',
    '0:v:0',
    '-map',
    '0:a:0?',
  ];
  if (copyVideo) args.push('-c:v', 'copy');
  else {
    const filters = [`setpts=(PTS-STARTPTS)/${operation.speed}`];
    filters.push(`fps=${profile.fps}`, `scale=${profile.width}:${profile.height}`, 'setsar=1');
    args.push(
      '-vf',
      filters.join(','),
      ...videoArgs(plan.backend, { ...profile, purpose, threads: plan.threads })
    );
  }
  if (info.hasAudio) {
    const offset = (info.audioStart || 0) - (info.videoStart || 0),
      filters = [];
    if (offset < 0) filters.push(`atrim=start=${-offset}`);
    filters.push('asetpts=PTS-STARTPTS');
    if (operation.speed !== 1) filters.push(atempo(operation.speed));
    if (offset > 0) filters.push(`adelay=${(offset / operation.speed) * 1000}:all=1`);
    if (!operation.constantGain || operation.gain !== 1)
      filters.push(
        operation.constantGain
          ? `volume=${operation.gain}`
          : `volume='${volumeExpression(operation.points, operation.speed)}':eval=frame`
      );
    filters.push('aresample=48000:async=1:first_pts=0', 'apad');
    args.push('-af', filters.join(','));
  }
  args.push(
    '-c:a',
    'aac',
    '-b:a',
    purpose === 'analysis' ? '64k' : '192k',
    '-ar',
    '48000',
    '-ac',
    '2',
    '-t',
    String(duration),
    '-map_metadata',
    '-1',
    '-map_chapters',
    '-1',
    '-movflags',
    '+faststart',
    '-progress',
    'pipe:1',
    '-nostats',
    out
  );
  return args;
}
async function prepareMedia(
  file,
  { automation, workDir, signal, report = () => {}, maxDuration = 600, purpose = 'analysis' } = {}
) {
  if (!['analysis', 'export'].includes(purpose)) throw Error('未知媒体准备用途');
  const source = path.resolve(file),
    { probeSource } = require('./analysis-video.cjs');
  if (!fs.statSync(source).isFile()) throw Error('原素材不可读');
  const info = await probeSource(source, signal, { editingSource: purpose === 'export' }),
    operation = classifyAutomation(automation, info.duration),
    map = createTimeMap(automation, info.duration);
  if (map.duration > maxDuration + 0.05) throw Error(`调速后超过${maxDuration}秒，请缩短原片或调整速度`);
  if (purpose === 'export' && operation.identity)
    return {
      ...info,
      file: source,
      sourceDuration: info.duration,
      cacheHit: false,
      cleanup: () => {},
      diagnostics: { path: 'original', backend: 'copy' },
    };
  if (purpose === 'analysis' && operation.identity && reusableAnalysis(info, fs.statSync(source).size))
    return {
      ...info,
      file: source,
      sourceDuration: info.duration,
      cacheHit: false,
      cleanup: () => {},
      diagnostics: { path: 'original', backend: 'copy' },
    };
  const profile =
    purpose === 'analysis'
      ? analysisProfile({ ...info, duration: map.duration })
      : {
          width: Math.max(16, Math.floor(info.width / 2) * 2),
          height: Math.max(16, Math.floor(info.height / 2) * 2),
          fps: 30,
          ...budget(),
        };
  const sourceDigest = await hashFile(source, signal),
    ffIdentity = toolIdentity(process.env.LIKEAI_FFMPEG || 'ffmpeg');
  const mltIdentity = operation.useMlt ? toolIdentity(mltRuntime().exe) : null;
  const copyVideo =
    !operation.useMlt &&
    operation.speed === 1 &&
    (purpose === 'analysis'
      ? reusableAnalysis(info, fs.statSync(source).size) && fs.statSync(source).size <= 90_000_000
      : info.rotation === 0 &&
        info.squarePixels &&
        info.videoCodec === 'h264' &&
        Math.abs(info.videoStart || 0) < 0.01 &&
        Math.abs(info.audioStart || 0) < 0.01);
  const expectedBytes =
    purpose === 'analysis'
      ? 100_000_000
      : Math.ceil(
          Math.max(
            fs.statSync(source).size * 2,
            (map.duration * profile.width * profile.height * profile.fps * 0.3) / 8
          )
        );
  const result = await cachedMedia({
    identity: {
      policy: VERSION,
      purpose,
      sourceDigest,
      sourceDuration: info.duration,
      operation: normalizeAutomation(automation),
      profile,
      hasAudio: info.hasAudio,
      ffIdentity,
      mltIdentity,
    },
    workDir,
    signal,
    report,
    expectedBytes,
    validate: async (output) => {
      const actual = await probeSource(output, signal),
        bytes = fs.statSync(output).size;
      if (purpose === 'analysis') validateAnalysisOutput(actual, bytes, map.duration, info.hasAudio);
      else if (
        actual.videoCodec !== 'h264' ||
        actual.width !== (copyVideo ? info.width : profile.width) ||
        actual.height !== (copyVideo ? info.height : profile.height) ||
        Math.abs(actual.duration - map.duration) > 0.3 ||
        (info.hasAudio && (!actual.hasAudio || actual.audioCodec !== 'aac'))
      )
        throw Error('完整质量处理结果规格或音画时长不符');
      return actual;
    },
    produce: async (output, tmp) => {
      report({ stage: operation.path === 'mlt-curve' ? 'retiming-source' : 'preparing' });
      let diagnostics;
      if (operation.useMlt) {
        const timeline = {
          version: 1,
          fps: 30,
          width: Math.max(16, Math.floor(info.width / 2) * 2),
          height: Math.max(16, Math.floor(info.height / 2) * 2),
          tracks: [{ id: 'source', name: '原片', kind: 'video' }],
          clips: [
            {
              id: 'source',
              asset: 'main',
              track: 'source',
              start: 0,
              in: 0,
              duration: Math.floor(info.duration * 30 + 0.001),
              volume_db: 0,
              fade_in: 0,
              fade_out: 0,
            },
          ],
        };
        const result = await require('./timeline-run.cjs').runTimeline(
          {
            timeline,
            editing: { automation },
            assets: { main: { path: source, kind: 'video', duration: info.duration, sha256: sourceDigest } },
            output: { path: output },
          },
          {
            preview: false,
            analysis: purpose === 'analysis',
            cacheBase: false,
            signal,
            workDir: tmp,
            emit: (type, value) => {
              if (type === 'progress') report(value);
            },
          }
        );
        diagnostics = { path: operation.path, backend: result?.backend || 'cpu', tool: 'mlt', purpose };
      } else {
        const { plan } = await encodeWithFallback(
          {
            tool: 'ffmpeg',
            purpose: purpose === 'analysis' ? 'analysis' : 'final',
            ...profile,
            workDir,
            signal,
            report,
          },
          async (plan) => {
            await runMediaTool(
              process.env.LIKEAI_FFMPEG || 'ffmpeg',
              prepareArgs(source, output, info, profile, operation, plan, {
                purpose: purpose === 'analysis' ? 'analysis' : 'final',
                copyVideo,
                duration: map.duration,
              }),
              {
                signal,
                label: '准备媒体副本',
                duration: map.duration,
                report: (percent) => report({ stage: 'preparing', percent }),
              }
            );
          },
          copyVideo ? { backends: [] } : undefined
        );
        diagnostics = {
          path: operation.path,
          backend: copyVideo ? 'video-copy' : plan.backend,
          tool: 'ffmpeg',
          purpose,
        };
      }
      return {
        diagnostics: { ...diagnostics, execution: require('./media-encoding.cjs').executionLocation() },
      };
    },
  });
  report({ stage: result.cacheHit ? 'cache-hit' : 'preparing', percent: 100 });
  return { ...result, sourceDuration: info.duration };
}
// 代理只调整画幅和采样帧率，工程的裁剪、变速、混音均在预览合成时应用。
async function preparePreviewProxy(
  asset,
  { streams, sourceDigest, checkSource, fps, maxSide, start, end, workDir, signal, report }
) {
  const source = path.resolve(asset.path);
  const { sourceInfo } = require('./analysis-video.cjs');
  const { renderSize } = require('./timeline.cjs');
  const info = sourceInfo({ streams, format: { duration: asset.duration } });
  const inputOffset = streams.find((stream) => stream.codec_type === 'video').inputOffset ?? 0;
  const { width, height } = renderSize(info, true, maxSide);
  const frames = end - start;
  const duration = frames / fps;
  const profile = { width, height, fps };
  const program = process.env.LIKEAI_FFMPEG || 'ffmpeg';
  const result = await cachedMedia({
    identity: {
      policy: VERSION,
      purpose: 'preview-proxy-v1',
      sourceDigest,
      maxSide,
      profile,
      start,
      end,
      hasAudio: info.hasAudio,
      tool: toolIdentity(program),
    },
    workDir,
    signal,
    report,
    expectedBytes: Math.ceil((1800 + 192) * 125 * duration * 1.1),
    produce: async (output) => {
      report({ stage: 'preparing', percent: 0 });
      const { plan } = await encodeWithFallback(
        { tool: 'ffmpeg', purpose: 'preview', ...profile, workDir, signal, report },
        async (plan) => {
          // 输入定位相对容器起点。以视频首帧为零，按音频实际时间戳补齐前导静音。
          const args = [
            '-nostdin',
            '-v',
            'error',
            '-xerror',
            '-y',
            '-stats_period',
            '2',
            '-filter_threads',
            String(plan.threads),
            '-protocol_whitelist',
            'file,pipe',
            '-threads',
            String(plan.threads),
            '-ss',
            String(inputOffset + start / fps),
            '-i',
            source,
            '-map',
            '0:v:0',
            '-map',
            '0:a:0?',
            '-vf',
            `fps=${fps}:start_time=0,scale=${width}:${height},setsar=1`,
            ...videoArgs(plan.backend, { ...profile, purpose: 'preview', threads: plan.threads }),
            '-g',
            String(Math.ceil(fps / 2)),
            '-bf',
            '0',
            ...(info.hasAudio
              ? [
                  '-af',
                  'aresample=48000:async=1:first_pts=0,apad',
                  '-c:a',
                  'aac',
                  '-b:a',
                  '192k',
                  '-ar',
                  '48000',
                  '-ac',
                  '2',
                ]
              : []),
            '-t',
            String(duration),
            '-map_metadata',
            '-1',
            '-map_chapters',
            '-1',
            '-movie_timescale',
            '48000',
            '-video_track_timescale',
            String(fps * 1000),
            '-movflags',
            '+faststart',
            '-progress',
            'pipe:1',
            '-nostats',
            output,
          ];
          await runMediaTool(program, args, {
            signal,
            label: '生成预览代理',
            duration,
            report: (percent) => report({ stage: 'preparing', percent }),
          });
        }
      );
      // 发布缓存前确认编码期间没有换源，避免让旧摘要指向新素材。
      checkSource(asset.path);
      return { diagnostics: { path: 'preview-proxy', backend: plan.backend } };
    },
    validate: async (file) => {
      const text = await runMediaTool(
        process.env.LIKEAI_FFPROBE || 'ffprobe',
        [
          '-v',
          'error',
          '-protocol_whitelist',
          'file',
          '-f',
          'mov',
          '-show_entries',
          'stream=codec_type,codec_name,width,height,pix_fmt,sample_aspect_ratio,avg_frame_rate,r_frame_rate,nb_frames,start_time,duration,sample_rate,channels',
          '-of',
          'json',
          file,
        ],
        { signal, label: '核对预览代理' }
      );
      const { streams } = JSON.parse(text);
      const [video, audio] = streams;
      if (
        streams.length !== 1 + Number(info.hasAudio) ||
        video?.codec_name !== 'h264' ||
        video.width !== width ||
        video.height !== height ||
        video.pix_fmt !== 'yuv420p' ||
        video.sample_aspect_ratio !== '1:1' ||
        video.avg_frame_rate !== fps + '/1' ||
        Number(video.nb_frames) !== frames ||
        Number(video.start_time) !== 0 ||
        !(Math.abs(Number(video.duration) - duration) < 0.001) ||
        (info.hasAudio &&
          (audio?.codec_name !== 'aac' ||
            audio.channels !== 2 ||
            audio.sample_rate !== '48000' ||
            Number(audio.start_time) !== 0 ||
            !(Math.abs(Number(audio.duration) - duration) < 0.025)))
      ) {
        throw Error('预览代理画面或声音校验失败。');
      }
      return { streams, hasAudio: info.hasAudio };
    },
  });
  if (!result.cacheHit) report({ stage: 'preparing', percent: 100 });
  return result;
}
module.exports = {
  classifyAutomation,
  atempo,
  volumeExpression,
  reusableAnalysis,
  prepareArgs,
  prepareMedia,
  preparePreviewProxy,
};
