// 单处停顿的本机试剪与取证。调用方提供已获授权的工程副本，命令不能指定文件路径。
const { randomUUID } = require('node:crypto');
const fs = require('node:fs/promises');
const path = require('node:path');
const { execFile } = require('node:child_process');
const { promisify } = require('node:util');
const { normalizeEditing } = require('./runtime/editing.js');
const { hasAutomation } = require('./runtime/automation.js');
const { checkLinearEdit } = require('./runtime/wholeEdit.js');
const { validateTimeline } = require('./timeline.cjs');
const { runTimeline } = require('./timeline-run.cjs');

const { pauseBounds, pauseCut, projectPause } = require('./runtime/pauseCut.js');
const execute = promisify(execFile);
const samplesPerFrame = 48000 / 30;
const { stereoLevel, bytesPerFrame, quietThreshold } = require('./stereoLevels.cjs');

function inspectPause(source, scope) {
  const { timeline, assets, alignmentConfirmed, protectedRanges } = source;
  const editing = normalizeEditing(source.editing);
  const sourceFrames = validateTimeline(timeline, assets);
  checkLinearEdit(timeline);
  const { start, end, fps, keepFrames } = scope;
  if (
    fps !== 30 ||
    ![start, end, keepFrames].every(Number.isSafeInteger) ||
    start < 1 ||
    end >= sourceFrames ||
    keepFrames < 1 ||
    end - start <= keepFrames
  ) {
    throw Error('请选择两句台词之间可以缩短的停顿。');
  }
  // 首批只处理短、连续、原速的口播。混音和叠化需要分别取证，不能沿用原声的检测结果。
  const track = timeline.tracks.find((item) => item.kind === 'video');
  const clips = [...timeline.clips].sort((a, b) => a.start - b.start);
  if (
    sourceFrames > 900 ||
    hasAutomation(editing.automation) ||
    !track ||
    track.hidden ||
    track.muted ||
    clips.length > 99 ||
    clips.some((clip, index) => {
      const previous = clips[index - 1];
      const file = assets[clip.asset];
      return (
        clip.track !== track.id ||
        clip.start !== (previous ? previous.start + previous.duration : 0) ||
        clip.fade_in ||
        clip.fade_out ||
        clip.volume_db !== 0 ||
        file.kind !== 'video' ||
        !file.has_audio ||
        file.missing
      );
    })
  )
    throw Error('当前试剪仅支持 30 秒以内、无配乐和转场的连续原声片段。');
  const captions = editing.captions;
  const { leftEnd, rightStart } = pauseBounds(captions, scope);
  if (
    captions.some(
      (item, index) =>
        item.end * fps > sourceFrames + 0.01 || (index > 0 && captions[index - 1].end > item.start)
    )
  ) {
    throw Error('停顿与字幕边界不一致，请重新核对。');
  }
  if (
    !Array.isArray(protectedRanges) ||
    protectedRanges.length > 100 ||
    protectedRanges.some(
      (range) =>
        !Number.isSafeInteger(range?.start) ||
        !Number.isSafeInteger(range.end) ||
        range.start < 0 ||
        range.start >= range.end ||
        range.end > sourceFrames
    )
  )
    throw Error('保护区间无效。');
  return {
    leftEnd,
    rightStart,
    sourceFrames,
    aligned: alignmentConfirmed === true,
    music: false,
    protectedRanges: protectedRanges.map(({ start, end }) => ({ start, end })),
  };
}

function preparePauseTrial(source, scope, cut) {
  const inspection = inspectPause(source, scope);
  const { start, end } = cut;
  const removed = end - start;
  if (
    !inspection.aligned ||
    cut.sourceFrames !== inspection.sourceFrames ||
    cut.music !== false ||
    !Number.isSafeInteger(start) ||
    !Number.isSafeInteger(end) ||
    start < inspection.leftEnd ||
    end > inspection.rightStart ||
    removed < 1 ||
    removed > inspection.rightStart - inspection.leftEnd - scope.keepFrames ||
    inspection.protectedRanges.some((range) => start < range.end && end > range.start)
  ) {
    throw Error('试剪超出授权范围或影响受保护内容。');
  }
  const editing = normalizeEditing(source.editing);
  const projected = projectPause(source.timeline.clips, editing.captions, cut);
  const timeline = structuredClone(source.timeline);
  delete timeline.transcriptSource;
  timeline.clips = projected.clips;
  editing.captions = projected.captions;
  if (validateTimeline(timeline, source.assets) !== inspection.sourceFrames - removed)
    throw Error('试剪时长不匹配。');
  return { timeline, editing };
}

async function measure(file, signal) {
  const options = {
    signal,
    windowsHide: true,
    timeout: 30000,
    maxBuffer: 8 * 1024 * 1024,
    encoding: 'buffer',
  };
  const { stdout: probe } = await execute(
    process.env.LIKEAI_FFPROBE || 'ffprobe',
    [
      '-v',
      'error',
      '-count_frames',
      '-select_streams',
      'v:0',
      '-show_entries',
      'stream=nb_read_frames',
      '-of',
      'json',
      file,
    ],
    options
  );
  const frames = Number(JSON.parse(probe.toString()).streams[0]?.nb_read_frames);
  if (!Number.isSafeInteger(frames) || frames < 1 || frames > 900) throw Error('无法核对试剪视频帧数。');
  const { stdout: audio } = await execute(
    process.env.LIKEAI_FFMPEG || 'ffmpeg',
    [
      '-v',
      'error',
      '-xerror',
      '-i',
      file,
      '-map',
      '0:a:0',
      '-ac',
      '2',
      '-ar',
      '48000',
      '-f',
      's16le',
      'pipe:1',
    ],
    options
  );
  const audioSamples = audio.length / 4;
  if (Math.abs(audioSamples - frames * samplesPerFrame) > 1920) throw Error('音画长度偏差超过 40 毫秒。');
  // 每帧测量原声均方根。能量仅用于发现疑点，不能代替用户确认的台词边界。
  const levels = Array.from({ length: frames }, (_, frame) => {
    const start = frame * samplesPerFrame;
    if (start + samplesPerFrame > audioSamples) return null;
    return stereoLevel(audio, frame * bytesPerFrame);
  });
  return { frames, audioSamples, levels };
}

function checkEdge(original, trial, edge, anchor, limit, direction, removed, quiet = 0.003) {
  // 字幕可能包含留白。沿本句范围向外查找最近的可听帧，不再限制 0.6 秒。
  let frame = anchor;
  for (; (limit - frame) * direction >= 0; frame += direction) {
    if (!Number.isFinite(original[frame])) return 'unknown';
    if (original[frame] >= quiet) break;
  }
  if ((limit - frame) * direction < 0 || !Number.isFinite(original[frame]) || original[frame] < quiet)
    return 'unknown';
  const retained = trial[frame - removed];
  if (!Number.isFinite(retained) || retained < quiet) return 'unknown';
  if (!edge.length || edge.some((value) => !Number.isFinite(value))) return 'unknown';
  if (edge.some((value) => value >= quiet)) return 'clipped';
  return 'clear';
}

async function renderPauseTrial(source, scope, cut, { workDir, signal }) {
  signal.throwIfAborted();
  const candidate = preparePauseTrial(source, scope, cut);
  await fs.mkdir(workDir, { recursive: true });
  const scratch = await fs.mkdtemp(path.join(workDir, 'pause-'));
  try {
    const render = async (draft, name) => {
      const file = path.join(scratch, name + '.mp4');
      const assets = Object.fromEntries(
        draft.timeline.clips.map((clip) => [clip.asset, { ...source.assets[clip.asset] }])
      );
      await runTimeline(
        {
          timeline: draft.timeline,
          editing: draft.editing,
          subtitles: false,
          assets,
          preferFfmpeg: true,
          output: { path: file },
        },
        { preview: false, cacheBase: false, workDir: path.join(scratch, name), signal, emit: () => {} }
      );
      return measure(file, signal);
    };
    const before = await render(source, 'before');
    signal.throwIfAborted();
    const after = await render(candidate, 'after');
    signal.throwIfAborted();
    const quiet = quietThreshold(before.levels);
    if (before.frames !== cut.sourceFrames) throw Error('原片与工程时长不一致。');
    const { start, end, sourceFrames, music } = cut;
    const removed = end - start;
    const middle = Math.floor((start + end) / 2);
    const { captions } = normalizeEditing(source.editing);
    const left = captions.findIndex(
      (item, index) =>
        Math.round(item.end * 30) === scope.start && Math.round(captions[index + 1]?.start * 30) === scope.end
    );
    const tail = checkEdge(
      before.levels,
      after.levels,
      before.levels.slice(start, Math.max(start + 1, middle)),
      scope.start - 1,
      Math.ceil(captions[left].start * 30),
      -1,
      0,
      quiet
    );
    const head = checkEdge(
      before.levels,
      after.levels,
      before.levels.slice(middle, end),
      scope.end,
      Math.floor(captions[left + 1].end * 30) - 1,
      1,
      removed,
      quiet
    );
    const overlap = candidate.editing.captions.some(
      (item, index, rows) => index > 0 && rows[index - 1].end > item.start
    );
    const evidence = {
      cut: { start, end, sourceFrames, music },
      candidateRef: randomUUID(),
      frames: after.frames,
      audioSamples: after.audioSamples,
      tail,
      head,
      captions: overlap ? 'overlap' : 'clear',
      music: 'absent',
    };
    return { candidate, evidence };
  } finally {
    await fs.rm(scratch, { recursive: true, force: true });
  }
}

// 桌面只委托本机副本试剪。回执不含素材、路径或字幕内容。
async function runPauseTrial(job, { signal, emit }) {
  if (job.schema_version !== 1 || job.output || job.resume_from || job.template_id || !job.scope) {
    throw Error('试剪任务格式不支持。');
  }
  if (job.scope.mode === 'whole') {
    return require('./wholeReview.cjs').runWholeReview(job, { signal, emit, checkEdge });
  }
  const source = {
    timeline: job.timeline,
    editing: job.editing,
    assets: job.assets,
    protectedRanges: job.protectedRanges ?? [],
    alignmentConfirmed: job.reviewed === true,
  };
  const inspection = inspectPause(source, job.scope);
  if (!inspection.aligned) throw Error('请先试听并核对两句字幕的起止时间。');
  const attempts = [];
  let status = 'preserved';
  for (let index = 0; index < 2; index++) {
    const cut = pauseCut(inspection, job.scope.keepFrames, inspection.sourceFrames, attempts[0]);
    if (cut.end <= cut.start) break;
    emit('progress', { stage: index ? 'pause-repair' : 'pause-trial' });
    const { evidence } = await renderPauseTrial(source, job.scope, cut, {
      workDir: process.env.LIKEAI_WORK_DIR,
      signal,
    });
    attempts.push(evidence);
    if (
      evidence.frames !== cut.sourceFrames - (cut.end - cut.start) ||
      evidence.captions !== 'clear' ||
      evidence.tail === 'unknown' ||
      evidence.head === 'unknown'
    )
      break;
    if (evidence.tail === 'clear' && evidence.head === 'clear') {
      status = 'ready';
      break;
    }
  }
  signal.throwIfAborted();
  emit('pause-trial', { status, attempts });
}

module.exports = { inspectPause, preparePauseTrial, renderPauseTrial, runPauseTrial };
