// 从已裁好的 48 kHz 双声道音频估算中置对白，背景保留左右声道各自的残差。
function voiceInput(graph, raw, index, part) {
  if (
    !Number.isSafeInteger(index) ||
    index < 0 ||
    !/^\[[\w:.-]+\]$/.test(raw) ||
    (part !== 'voice' && part !== 'background')
  ) {
    throw Error('声部分离参数无效。');
  }
  const name = 'isolate_' + part + '_' + index;
  const original = '[' + name + '_original]';
  const analysis = '[' + name + '_analysis]';
  const center = '[' + name + '_center]';
  const output = '[' + name + ']';
  graph.push(
    raw +
      'aformat=sample_fmts=fltp:sample_rates=48000:channel_layouts=stereo,' +
      'asetpts=N/SR/TB,asplit=2' +
      original +
      analysis
  );

  // 48 kHz 下 dialoguenhance 的 2048 点窗每次前进 512 点。尾部补齐余下三跳，
  // 再去掉窗延迟和线性相位 FIR 的 20 ms 延迟，让片头和片尾都能参与分离。
  const windowDelay = 2048 - 512;
  const bandDelay = 0.02;
  const filters = [
    'apad=pad_len=' + windowDelay,
    // 以频谱中置为主，语音检测只做轻量加权，避免侧向声音较强时对白被压得过低。
    'dialoguenhance=original=0.65:enhance=0.10:voice=8',
    'pan=mono|c0=c2',
    'firequalizer=scale=linlin:delay=' + bandDelay + ":gain='clip((f-50)/85,0,1)*clip((10500-f)/4000,0,1)'",
    'atrim=start_sample=' + (windowDelay + Math.round(48000 * bandDelay)),
    'asetpts=N/SR/TB',
    'pan=stereo|c0=c0|c1=c0',
  ];
  // 关闭归一化时 amix 的负权重在部分版本会取绝对值，显式反相后再相加。
  if (part === 'background') filters.push('volume=-1');
  graph.push(analysis + filters.join(',') + center);
  // 两路都以原始采样数为准，避免 FIR 尾音延长片段。人声支路仅借用原始信号的长度。
  const weights = part === 'voice' ? '0 1' : '1 1';
  graph.push(
    original +
      center +
      "amix=inputs=2:duration=first:normalize=0:dropout_transition=0:weights='" +
      weights +
      "',asetpts=N/SR/TB" +
      output
  );
  return output;
}

module.exports = { voiceInput };
