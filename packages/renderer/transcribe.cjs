/** 本地逐词转写：FFmpeg 提取 16kHz 单声道，whisper.cpp 输出 token 级时间，再归并成句子字幕。 */
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { spawn } = require('node:child_process');
const { speechEnergy, alignTokens } = require('./wordAlignment.cjs');
const { mediaFailure } = require('./media-process.cjs');
const { WHISPER_MODEL, MEDIUM_MODEL, ensureWhisperModel } = require('./whisper-model.cjs');

const ROOT = path.resolve(__dirname, '../..');
const FFMPEG = process.env.LIKEAI_FFMPEG || 'ffmpeg';
const WHISPER_VERSION = 'v1.9.6';
const PUNCTUATION = /^[\s，。！？、；：,.!?;:…"'“”‘’（）()【】\[\]—–-]+$/;
const SPECIAL_INLINE = /\[_[^\]]*\]/g;
const CJK = /[㐀-鿿豈-﫿]/;

const WINDOWS_BINARIES = [
  'whisper-cli.exe',
  'whisper.dll',
  'ggml.dll',
  'ggml-base.dll',
  'ggml-cpu-x64.dll',
  'ggml-cpu-sse42.dll',
  'ggml-cpu-sandybridge.dll',
  'ggml-cpu-haswell.dll',
  'ggml-cpu-skylakex.dll',
  'ggml-cpu-cascadelake.dll',
  'ggml-cpu-cannonlake.dll',
  'ggml-cpu-icelake.dll',
  'ggml-cpu-alderlake.dll',
  'msvcp140.dll',
  'vcruntime140.dll',
  'vcruntime140_1.dll',
];

function whisperPlatformDirectory(platform = process.platform, arch = process.arch) {
  if (platform === 'darwin') return `${platform}-${arch === 'arm64' ? 'arm64' : 'x64'}`;
  if (platform === 'win32') {
    if (arch !== 'x64') throw new Error('Windows 本地转写仅提供 x64 版本');
    return 'win32-x64';
  }
  throw new Error('当前系统暂不支持本地转写');
}

// 同一平台目录内含可执行文件与随包 DLL；开发目录按 版本/<平台>-<架构>/bin 存放，兼容旧的 版本/bin。
function whisperCandidates(platform, arch) {
  const base = path.join(ROOT, 'runtime/toolchain/whisper', WHISPER_VERSION);
  const folders = [];
  try {
    folders.push(path.join(base, whisperPlatformDirectory(platform, arch), 'bin'));
  } catch {}
  folders.push(path.join(base, 'bin'));
  return { binary: platform === 'win32' ? 'whisper-cli.exe' : 'whisper-cli', folders, base };
}

function resolveWhisperTools({
  bin = process.env.LIKEAI_WHISPER_BIN,
  model = process.env.LIKEAI_WHISPER_MODEL,
  platform = process.platform,
  arch = process.arch,
} = {}) {
  const candidates = whisperCandidates(platform, arch);
  const executable =
    bin ||
    candidates.folders
      .map((folder) => path.join(folder, candidates.binary))
      .find((file) => fs.existsSync(file));
  const weights = model || path.join(candidates.base, 'models', WHISPER_MODEL.name);
  if (!executable || !fs.existsSync(executable) || !fs.statSync(executable).isFile())
    throw new Error('本地转写组件未安装：缺少 whisper-cli');
  if (!fs.existsSync(weights) || !fs.statSync(weights).isFile())
    throw new Error('本地转写组件未安装：缺少语音模型');
  return { bin: executable, model: weights };
}

function whisperArgs({ model, audio, language = 'auto', prefix, threads = 4, terms = [], dialect } = {}) {
  if (!model || !audio || !prefix) throw new Error('转写命令参数不完整');
  if (!Number.isSafeInteger(threads) || threads < 1 || threads > 64) throw new Error('转写线程数无效');
  if (!/^(auto|[a-z]{2,3}(?:-[a-z]{2})?)$/i.test(String(language))) throw new Error('转写语言无效');
  if (
    dialect !== undefined &&
    (typeof dialect !== 'string' ||
      !dialect ||
      dialect !== dialect.trim() ||
      Array.from(dialect).length > 24 ||
      /[\p{Cc}]/u.test(dialect))
  )
    throw Error('转写方言提示无效');
  // 此版 CLI 开启 flash attention 时不返回有效 DTW 点。独立解码各窗口，避免前段台词在静音处重复。
  const size =
    path.basename(model) === MEDIUM_MODEL.name
      ? 'medium'
      : path.basename(model) === WHISPER_MODEL.name
        ? 'small'
        : null;
  const alignment = size ? ['-nfa', '-dtw', size, '-mc', '0'] : [];
  if (
    !Array.isArray(terms) ||
    terms.length > 24 ||
    new Set(terms).size !== terms.length ||
    terms.some(
      (term) =>
        typeof term !== 'string' ||
        !term ||
        term !== term.trim() ||
        Array.from(term).length > 24 ||
        /[\p{Cc}]/u.test(term)
    )
  )
    throw Error('转写术语无效');
  const termPrompt = terms.join(language === 'zh' ? '、' : ', ');
  const dialectPrompt = dialect
    ? language === 'zh' || language === 'auto'
      ? `以下是带${dialect}口音的中文口语，请按实际表达准确转写，保留地名、人名和数字。`
      : `Speaker has a ${dialect} accent; transcribe accurately, preserving names and numbers.`
    : '';
  const prompt = dialectPrompt
    ? dialectPrompt +
      (termPrompt
        ? (language === 'zh' || language === 'auto' ? '可参考专有名词：' : ' Terms: ') +
          (language === 'zh' || language === 'auto' ? terms.join('，') : termPrompt) +
          (language === 'zh' || language === 'auto' ? '。' : '')
        : '')
    : termPrompt;
  if (prompt) {
    // `-mc 0` 会忽略初始提示。带提示时保留有限上下文，让方言/术语提示真正参与解码；
    // 无提示仍用 0，避免跨窗口把前段台词重复带入。
    const maxContext = alignment.indexOf('-mc');
    if (maxContext >= 0) alignment[maxContext + 1] = '32';
    alignment.push('--prompt', prompt, '--carry-initial-prompt');
  }
  return [
    '-m',
    model,
    '-f',
    audio,
    '-l',
    String(language),
    '-t',
    String(threads),
    ...alignment,
    '-ojf',
    '-pp',
    '-of',
    prefix,
  ];
}

const CJK_PUNCTUATION = [
  ['，', ','],
  ['？', '?'],
  ['！', '!'],
  ['；', ';'],
].map(([full, half]) => [new RegExp(`(${CJK.source})\\s*\\${half}\\s*`, 'g'), `$1${full}`]);

function validOffsets(offsets) {
  return (
    Number.isFinite(offsets?.from) &&
    Number.isFinite(offsets.to) &&
    offsets.from >= 0 &&
    offsets.to >= offsets.from
  );
}

function parseWhisperJson(json, duration = Infinity, energy) {
  if (!Array.isArray(json?.transcription)) throw Error('本地语音识别结果不完整');
  const language = json?.result?.language || null;
  const words = [];
  const reviewRanges = [];
  for (const segment of json.transcription) {
    const tokens = Array.isArray(segment?.tokens) ? segment.tokens : null;
    const spoken = tokens?.filter((token) => {
      const text = String(token?.text ?? '')
        .replace(SPECIAL_INLINE, '')
        .trim();
      return text && !PUNCTUATION.test(text);
    });
    const validWords =
      spoken?.length &&
      spoken.every(
        (token, i) => validOffsets(token.offsets) && (!i || token.offsets.from >= spoken[i - 1].offsets.from)
      );
    const previousEnd = words.at(-1)?.end ?? 0;
    const from = (validWords ? spoken[0].offsets : segment?.offsets)?.from / 1000;
    const to = (validWords ? spoken.at(-1).offsets : segment?.offsets)?.to / 1000;
    const text = typeof segment?.text === 'string' ? segment.text.replace(SPECIAL_INLINE, '').trim() : '';
    // t_dtw 是原音轨上的百分之一秒定位点，不能当作完整词边界或再叠加分段偏移。
    const points = spoken?.map((token) => token.t_dtw) ?? [];
    if (
      points.length &&
      points.every((point, i) => Number.isSafeInteger(point) && point >= 0 && (!i || point >= points[i - 1]))
    ) {
      const first = points[0] / 100,
        last = points.at(-1) / 100;
      if (energy && last <= duration && Math.abs(first - from) < 2 && Math.abs(last - to) < 2) {
        const usable = tokens
          .filter((token) => typeof token?.text === 'string' && token.text.replace(SPECIAL_INLINE, '').trim())
          .map((token) => ({ ...token, text: token.text.replace(SPECIAL_INLINE, '') }));
        const aligned = alignTokens(usable, text, previousEnd, energy);
        if (aligned) {
          words.push(...aligned);
          continue;
        }
      }
      const collapsed = points.length > 1 && last - first < (points.length - 1) * 0.04;
      const drift = Math.max(Math.abs(first - from), Math.abs(last - to));
      if (!validWords || collapsed || drift > 0.45 || from < previousEnd || last > duration) {
        if (!text) throw Error('本地语音识别分段缺少文字。');
        if (collapsed || first === last || last > duration + 0.05 || first < previousEnd - 0.25) {
          // 同点堆叠时只保留整句粗定位。两种时间估计之间的区域不参与自动剪切。
          const range = {
            start: Math.max(0, Math.min(from, first) - 0.12),
            end: Math.min(duration, Math.max(to, last) + 0.16),
          };
          if (!Number.isFinite(range.start) || !Number.isFinite(range.end) || range.start >= range.end)
            throw Error('原声定位超出音轨，请核对素材。');
          reviewRanges.push(range);
          const isolatedTail =
            segment === json.transcription.at(-1) && words.length && first - previousEnd > 2;
          if (
            isolatedTail &&
            first === last &&
            (spoken.every((token) => Number.isFinite(token.p) && token.p < 0.05) ||
              (points.length > 1 && Math.abs(duration - last) < 0.05))
          )
            continue;
          const start = Math.max(previousEnd, from),
            end = Math.min(duration, to);
          if (end > start) words.push({ start, end, text, level: 'segment' });
          else if (words.length) {
            const previous = words.at(-1);
            previous.text = joinWords([previous, { text }]);
            previous.level = 'segment';
          } else throw Error('语音与字幕时码无法可靠对齐，请分段核对原声。');
          continue;
        }
        // 错位时只给出整句范围，前后留少量余量供试听，不按字数分摊时间。
        const start = Math.max(previousEnd, first - 0.12);
        const end = Math.min(duration, last + 0.16);
        if (end <= start) throw Error('语音与字幕时码无法可靠对齐，请分段核对原声。');
        words.push({ start, end, text, level: 'segment' });
        continue;
      }
    }
    if (!validWords) {
      if (!text || !validOffsets(segment?.offsets) || to <= Math.max(from, previousEnd)) {
        throw Error('本地语音识别分段缺少有效的时间或文字');
      }
      words.push({ start: Math.max(previousEnd, from), end: to, text, level: 'segment' });
      continue;
    }
    const segmentStart = words.length;
    for (const token of tokens) {
      const raw = String(token?.text ?? '');
      if (!raw) continue;
      const text = raw.replace(SPECIAL_INLINE, '').trim();
      if (!text) continue;
      if (!validOffsets(token.offsets)) {
        if (words.length > segmentStart && PUNCTUATION.test(text)) words.at(-1).text += text;
        continue;
      }
      const start = token.offsets.from / 1000;
      const end = token.offsets.to / 1000;
      const leadingSpace = /^\s/.test(raw);
      const previous = words.length > segmentStart ? words.at(-1) : undefined;
      if (previous && PUNCTUATION.test(text)) {
        previous.text += text;
        previous.end = Math.max(previous.end, end);
        continue;
      }
      // 拉丁词的分词片段没有前导空格，拼回上一个词；中文字符各自成词。
      if (previous && !leadingSpace && !CJK.test(text) && !CJK.test(previous.text.slice(-1))) {
        previous.text += text;
        previous.end = Math.max(previous.end, end);
        continue;
      }
      const timed = spoken.length > 1 && end > start;
      words.push({ start, end, text, level: timed ? 'token' : 'segment' });
    }
  }
  if (json.transcription.length && !words.length) throw Error('本地语音识别没有返回有效的时间和文字');
  for (const word of words)
    for (const [pattern, replacement] of CJK_PUNCTUATION) word.text = word.text.replace(pattern, replacement);
  return { language, words, ...(reviewRanges.length ? { reviewRanges } : {}) };
}

function joinWords(words) {
  let text = '';
  for (const word of words) {
    if (!text) {
      text = word.text;
      continue;
    }
    const left = text.slice(-1),
      right = word.text[0];
    text += (!CJK.test(left) && !CJK.test(right) && !PUNCTUATION.test(right) ? ' ' : '') + word.text;
  }
  return text;
}

// 仅在必须换句时回看最近的完整词。时间仍取自这些词，标点和排版不参与声学切点判断。
function captionBreak(group, incoming, length) {
  const number = /[0-9０-９零〇一二三四五六七八九十百千万億亿]$/u;
  const unit = /^[0-9０-９零〇一二三四五六七八九十百千万億亿点點元块年个月日岁次天分秒时小%％]/u;
  let best = group.length,
    score = -Infinity;
  let chars = length;
  let suffix = incoming.text;
  for (let index = group.length; index > 0; index--) {
    const previous = group[index - 1];
    if (chars < length * 0.45 && score > -Infinity) break;
    const next = group[index] ?? incoming;
    if (!number.test(previous.text) || !unit.test(next.text)) {
      const pause = next.start - previous.end;
      const priority = /[，,：:]$/u.test(previous.text)
        ? 4
        : pause >= 0.25
          ? 3 + Math.min(0.5, pause)
          : /^(?:但是|不[过過]|所以|然[后後]|接下[来來]|另外|因[为為]|如果|其次|最[后後])/u.test(suffix)
            ? 2
            : 1;
      if (priority > score) {
        score = priority;
        best = index;
      }
    }
    suffix = (previous.text + suffix).slice(0, 8);
    chars -= Array.from(previous.text).length;
  }
  return best;
}

function buildCaptions(words, { maxChars = 20, maxSeconds = 5, gap = 0.6 } = {}) {
  const captions = [];
  let group = [];
  const length = () => group.reduce((total, word) => total + Array.from(word.text).length, 0);
  const flush = (nextStart = Infinity) => {
    if (!group.length) return;
    const text = joinWords(group).trim();
    const start = group[0].start;
    const end = Math.max(group.at(-1).end, Math.min(nextStart, start + 0.2));
    if (text) captions.push({ start, end, text });
    group = [];
  };
  for (const word of words) {
    const last = group.at(-1);
    if (last && (word.start - last.end > gap || /[。！？!?；;]$/u.test(last.text))) flush(word.start);
    while (group.length) {
      const chars = length();
      if (word.start - group[0].start <= maxSeconds && chars + Array.from(word.text).length <= maxChars)
        break;
      const split = captionBreak(group, word, chars);
      const remaining = group.splice(split);
      flush(remaining[0]?.start ?? word.start);
      group = remaining;
    }
    group.push(word);
  }
  flush();
  return captions;
}

function buildTranscript(parsed, options = {}) {
  if (Array.isArray(parsed?.words) && !parsed.words.length) {
    return { language: parsed.language, noSpeech: true, words: [], captions: [], text: '', duration: 0 };
  }
  const words = (parsed?.words || []).filter(
    (word) =>
      word && word.text && Number.isFinite(word.start) && Number.isFinite(word.end) && word.end >= word.start
  );
  const captions = buildCaptions(words, options);
  return {
    language: parsed?.language || null,
    words,
    captions,
    text: joinWords(words),
    duration: words.length ? words.at(-1).end : 0,
    ...(parsed.reviewRanges ? { reviewRanges: parsed.reviewRanges } : {}),
  };
}

function wordLines(words) {
  return words
    .map(
      (word) =>
        `${word.start.toFixed(2)} ${word.end.toFixed(2)} ${String(word.text).replace(/\s+/g, ' ').trim()}`
    )
    .join('\n');
}

function runTool(program, args, { signal, label, onStderr } = {}) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) {
      reject(mediaFailure(label, { aborted: true }));
      return;
    }
    let child;
    try {
      child = spawn(program, args, { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], signal });
    } catch {
      reject(mediaFailure(label));
      return;
    }
    let stdout = '',
      stderr = '',
      settled = false;
    const fail = (code, stoppedBy, aborted = false) => {
      if (settled) return;
      settled = true;
      reject(mediaFailure(label, { code, signal: stoppedBy, stderr, aborted }));
    };
    child.stdout.on('data', (data) => {
      stdout += data;
    });
    child.stderr.on('data', (data) => {
      const text = String(data);
      stderr = (stderr + text).slice(-8000);
      onStderr?.(text);
    });
    child.once('error', (error) => {
      stderr = (stderr + String(error.message)).slice(-8000);
      fail(null, null, signal?.aborted);
    });
    child.once('close', (code, stoppedBy) => {
      if (settled) return;
      settled = true;
      if (code === 0 && !signal?.aborted) resolve({ stdout, stderr });
      else reject(mediaFailure(label, { code, signal: stoppedBy, stderr, aborted: signal?.aborted }));
    });
  });
}

async function runTranscribe({
  file,
  language = 'auto',
  terms,
  dialect,
  workDir,
  signal,
  report = () => {},
} = {}) {
  if (typeof file !== 'string' || !file) throw new Error('转写素材路径无效');
  let model = process.env.LIKEAI_WHISPER_MODEL;
  if (!model && process.env.LYCHEECUT_SPEECH_DIR) {
    if (!process.env.LIKEAI_WHISPER_BIN) throw Error('本地转写组件缺失，请重新安装应用。');
    try {
      model = await ensureWhisperModel(process.env.LYCHEECUT_SPEECH_DIR, signal, report);
    } catch (error) {
      signal?.throwIfAborted();
      if (error.message === 'download' || error.message === 'integrity') throw error;
      throw Error('storage');
    }
  }
  const tools = resolveWhisperTools({ model });
  const directory = workDir || fs.mkdtempSync(path.join(os.tmpdir(), 'likeai-transcribe-'));
  fs.mkdirSync(directory, { recursive: true });
  const audio = path.join(directory, 'audio.wav');
  const prefix = path.join(directory, 'whisper');
  try {
    report({ stage: 'extract', progress: 0.05 });
    // 在同一次音频抽取中记录连续低能量区间。静音只作为建议依据，不能直接剪切。
    const silence = [];
    let from,
      remainder = '';
    const onStderr = (chunk) => {
      const lines = (remainder + chunk).split(/[\r\n]/);
      remainder = lines.pop().slice(-1024);
      for (const line of lines) {
        if (!line.includes('silencedetect')) continue;
        const match = line.match(/silence_(start|end):\s*([\d.e+-]+)/i);
        if (!match) continue;
        const time = Number(match[2]);
        if (!Number.isFinite(time) || time < 0) continue;
        if (match[1] === 'start') from = time;
        else {
          if (from !== undefined && time > from) silence.push({ start: from, end: time });
          from = undefined;
        }
      }
    };
    const { stdout } = await runTool(
      FFMPEG,
      [
        '-y',
        '-hide_banner',
        '-nostats',
        '-progress',
        'pipe:1',
        '-loglevel',
        'info',
        '-i',
        file,
        '-vn',
        '-af',
        'silencedetect=noise=-45dB:d=0.10',
        '-ac',
        '1',
        '-ar',
        '16000',
        '-c:a',
        'pcm_s16le',
        audio,
      ],
      { signal, label: '提取转写音频', onStderr }
    );
    report({ stage: 'transcribe', progress: 0.2 });
    let last = 0.2;
    const threads = Math.max(1, Math.min(8, os.availableParallelism()));
    await runTool(
      tools.bin,
      whisperArgs({ model: tools.model, audio, language, prefix, threads, terms, dialect }),
      {
        signal,
        label: '本地语音识别',
        onStderr: (text) => {
          for (const match of String(text).matchAll(/progress\s*=\s*(\d+)%/g)) {
            const progress = Math.min(0.9, 0.2 + (Number(match[1]) / 100) * 0.7);
            if (progress > last + 0.01) {
              last = progress;
              report({ stage: 'transcribe', progress });
            }
          }
        },
      }
    );
    const jsonFile = prefix + '.json';
    if (!fs.existsSync(jsonFile)) throw new Error('本地语音识别没有返回结果');
    const duration = Number([...stdout.matchAll(/^out_time_us=(\d+)/gm)].at(-1)?.[1]) / 1e6;
    if (!Number.isFinite(duration) || duration <= 0) throw Error('无法核对转写音轨时长。');
    const energy = speechEnergy(audio);
    const transcript = buildTranscript(
      parseWhisperJson(JSON.parse(fs.readFileSync(jsonFile, 'utf8')), duration, energy)
    );
    if (!transcript.noSpeech && !transcript.words.length) throw new Error('本地语音识别结果无效');
    report({ stage: 'transcribe', progress: 0.95 });
    return { ...transcript, silence, quietEdges: energy.silence };
  } finally {
    for (const name of ['audio.wav', 'whisper.json']) {
      try {
        fs.unlinkSync(path.join(directory, name));
      } catch {}
    }
    if (!workDir) {
      try {
        fs.rmSync(directory, { recursive: true, force: true });
      } catch {}
    }
  }
}

module.exports = {
  ROOT,
  WHISPER_VERSION,
  WINDOWS_BINARIES,
  whisperPlatformDirectory,
  whisperCandidates,
  resolveWhisperTools,
  whisperArgs,
  parseWhisperJson,
  joinWords,
  buildCaptions,
  buildTranscript,
  wordLines,
  runTranscribe,
};
