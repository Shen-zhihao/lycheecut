// 只测量原素材取用区间，读取 EBU R128 的输入统计，不输出处理后的音频。
const path = require('node:path');
const { runMediaTool } = require('./media-process.cjs');

function readDb(value) {
  if (value === '-inf') return null;
  if (typeof value !== 'string' || !value.trim() || !Number.isFinite(Number(value)))
    throw Error('无法核对选段的响度测量值。');
  return Number(value);
}

async function measureClip(ffmpeg, source, signal) {
  const { path: file, in: start, duration, stem } = source ?? {};
  if (
    typeof file !== 'string' ||
    !file.trim() ||
    file.includes('\0') ||
    !Number.isSafeInteger(start) ||
    start < 0 ||
    start > 108000 ||
    !Number.isSafeInteger(duration) ||
    duration < 1 ||
    duration > 108000 ||
    (stem !== undefined && stem !== 'voice' && stem !== 'background')
  )
    throw Error('请核对素材文件、选段范围和声部。');

  // 先在原采样率下截取选段，防止重采样把相邻的声音带入边界，再按每源帧 1600 个采样裁齐。
  const raw = '[raw0]';
  const graph = [
    '[0:a:0]aresample=48000,aformat=sample_fmts=fltp:channel_layouts=stereo,' +
      'atrim=end_sample=' +
      duration * 1600 +
      ',asetpts=PTS-STARTPTS' +
      raw,
  ];
  const input = stem ? require('./voiceIsolation.cjs').voiceInput(graph, raw, 0, stem) : raw;
  graph.push(input + 'loudnorm=print_format=json[measured]');
  const { stderr } = await runMediaTool(
    ffmpeg,
    [
      '-nostdin',
      '-hide_banner',
      '-nostats',
      '-v',
      'info',
      '-xerror',
      '-abort_on',
      'empty_output',
      '-protocol_whitelist',
      'file',
      '-threads',
      '1',
      '-ss',
      String(start / 30),
      '-t',
      String(duration / 30),
      '-i',
      path.resolve(file),
      '-filter_complex',
      graph.join(';'),
      '-map',
      '[measured]',
      '-f',
      'null',
      '-',
    ],
    { signal, label: '素材响度测量', captureDetails: true }
  );

  const report = stderr.match(/\{\s*"input_i"\s*:[^{}]*\}/g)?.at(-1);
  if (!report) throw Error('未取得选段的响度测量结果。');
  const values = JSON.parse(report);
  return { integrated: readDb(values.input_i), truePeak: readDb(values.input_tp) };
}

module.exports = { measureClip };
