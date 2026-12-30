// 成片、工作台电平和 WAV 共用的轨道与主总线混音，所有接口按 48 kHz 浮点双声道输出。
const { number } = require('./clipClock.cjs');
const { validMixChannel, validRouting, orderedProcessors } = require('./runtime/mixerBounds.js');

const amplitude = (db) => 10 ** (db / 20);
const stereo = 'aformat=sample_fmts=flt:sample_rates=48000:channel_layouts=stereo';

function align(samples) {
  return `${stereo},apad=whole_len=${samples},atrim=end_sample=${samples},asettb=1/48000,asetpts=N`;
}

function sum(labels, weights) {
  const gains = weights ? `:weights='${weights.join(' ')}'` : '';
  return labels.length === 1
    ? labels[0]
    : labels.join('') +
        `amix=inputs=${labels.length}:normalize=0:duration=longest:dropout_transition=0${gains},`;
}

// 保持居中时的原始立体声。推向一侧只降低对侧电平，不把左右声道串在一起。
function fader(channel) {
  const filters = [];
  if (channel.gainDb) filters.push('volume=' + channel.gainDb + 'dB');
  if (channel.pan) {
    const position = channel.pan / 100;
    const left = number(1 - Math.max(0, position));
    const right = number(1 + Math.min(0, position));
    filters.push(`pan=stereo|c0=${left}*c0|c1=${right}*c1`);
  }
  return filters;
}

function automatedFader(channel, clock) {
  const points = channel.mixAutomation;
  if (!points?.length) return fader(channel);
  const frames = points.map((point) => Math.round(clock.map.toOutput(point.frame / clock.fps) * 48000));
  function curve(key) {
    // 用采样号插值，避免音频分包大小改变切点。二分表达式限制每个采样的运算深度。
    function interval(first, last) {
      if (first === last) {
        const left = points[first],
          right = points[first + 1];
        if (!right || left.curve === 'hold' || left[key] === right[key]) return number(left[key]);
        const width = frames[first + 1] - frames[first];
        if (!width) return number(right[key]);
        return (
          '(' +
          number(left[key]) +
          '+(' +
          number(right[key] - left[key]) +
          ')*clip((n-' +
          frames[first] +
          ')/' +
          width +
          ',0,1))'
        );
      }
      const mid = Math.floor((first + last) / 2);
      return 'if(lt(n,' + frames[mid + 1] + '),' + interval(first, mid) + ',' + interval(mid + 1, last) + ')';
    }
    return interval(0, points.length - 1);
  }
  const gain = 'pow(10,(' + curve('gainDb') + ')/20)';
  const balance = curve('pan');
  return [
    `aeval=exprs='val(0)*${gain}*(1-max(0,${balance}/100))|val(1)*${gain}*(1+min(0,${balance}/100))':c=stereo`,
  ];
}

function channelStrip(graph, input, channel, name, clock, master = false) {
  const effects = channel.bypass ? {} : channel;
  let filters = [];
  for (const processor of orderedProcessors(channel)) {
    if (!effects[processor] || effects.disabledProcessors?.includes(processor)) continue;
    if (processor === 'equalizer') {
      const eq = effects.equalizer;
      if (eq.highPassHz) filters.push('highpass=f=' + eq.highPassHz + ':p=2');
      for (const band of eq.bands) {
        if (!band.disabled && band.gainDb)
          filters.push(`equalizer=f=${band.frequencyHz}:t=q:w=${band.q}:g=${band.gainDb}`);
      }
      if (eq.lowPassHz) filters.push('lowpass=f=' + eq.lowPassHz + ':p=2');
    }
    if (processor === 'noiseReduction' || processor === 'dereverb') {
      const strength = effects[processor] / 100;
      // 48 kHz 下实测的 FFT 重叠窗口延迟。先补齐尾样本，再从头部扣回同样的采样数。
      const noise = processor === 'noiseReduction';
      const latency = noise ? 1200 : 192;
      const filter = noise
        ? `afftdn=nr=${number(1 + strength * 27)}:nf=${number(-57 + strength * 20)}:tn=1:gs=4`
        : `adrc=transfer='p-${number(strength * 0.82)}*clip(-32-p,0,30)':attack=4:release=80`;
      filters.push('apad=pad_len=' + latency, filter, 'atrim=start_sample=' + latency, 'asetpts=N/SR/TB');
    }
    if (processor === 'deEss') {
      const amount = effects.deEss / 100;
      filters.push(`deesser=i=${number(0.45 + 0.35 * amount)}:m=${number(1 - 0.4 * amount)}:f=0.5:s=o`);
    }
    if (processor === 'compressor') {
      const { thresholdDb, ratio } = effects.compressor;
      filters.push(
        `acompressor=threshold=${amplitude(thresholdDb)}:ratio=${ratio}:attack=10:release=120:link=maximum`
      );
    }
    if (processor === 'reverb') {
      // 用同一段确定性房间脉冲响应做卷积。第 0 个采样保留直达声，其后是早期反射和扩散尾音。
      const response = `[room${name}]`;
      const reflections = '0.23*eq(n,1008)+0.18*eq(n,1488)-0.13*eq(n,1920)';
      const tail = 'gte(n,2000)*0.02*(2*random(0)-1)*exp(-8*t)';
      graph.push(
        `aevalsrc='eq(n,0)+${effects.reverb / 100}*(${reflections}+${tail})':s=48000:d=0.8${response}`
      );
      if (filters.length) {
        const processed = `[beforeRoom${name}]`;
        graph.push(input + filters.join(',') + processed);
        input = processed;
      }
      input += response;
      filters = ['afir=irfmt=mono:irnorm=-1:minp=256:maxp=4096'];
    }
  }
  filters.push(...automatedFader(channel, clock));
  if (channel.muted) filters.push('volume=0');
  // 用户旁路不关闭原有的主输出防削波。轨道未设置限幅时保留超过 0 dBFS 的浮点峰值。
  const ceiling = effects.limiterDb === undefined ? 1 : amplitude(effects.limiterDb);
  if (master || effects.limiterDb !== undefined) {
    filters.push(`alimiter=level=false:limit=${master ? Math.min(0.98, ceiling) : ceiling}:latency=true`);
  }
  const output = `[strip${name}]`;
  graph.push(input + [...filters, stereo].join(',') + output);
  return output;
}

// 旧片段级压低仍由未开启压低的片段混合触发。单独分出检测信号，不把检测声混进导出的轨道。
function duckClips(graph, sounds) {
  const beds = sounds.filter((sound) => sound.duck);
  if (!beds.length) return;
  const dry = sounds.filter((sound) => !sound.duck);
  if (!dry.length) return;
  const taps = dry.map((sound) => {
    const { label, index, track } = sound;
    const tap = `[clipTap${index}]`;
    const levels = fader(track);
    sound.label = `[clipDirect${index}]`;
    graph.push(`${label}asplit${sound.label}${levels.length ? '[clipKey' + index + ']' : tap}`);
    if (levels.length) graph.push(`[clipKey${index}]${levels.join(',')}${tap}`);
    return tap;
  });
  const keys = beds.map((sound) => `[bedKey${sound.index}]`).join('');
  // 两输入侧链会在任一路先报告 EOF 时丢掉另一侧尚未消费的采样。两侧补零后由输出精确截断。
  graph.push(sum(taps) + `apad,asplit=${beds.length}${keys}`);
  for (const sound of beds) {
    const { label, index, duck, endSample } = sound;
    sound.label = `[bed${index}]`;
    graph.push(`${label}apad[bedInput${index}]`);
    graph.push(
      `[bedInput${index}][bedKey${index}]sidechaincompress=threshold=0.025:ratio=${1 + duck / 2}:attack=25:release=330:mix=${number(1 - amplitude(-duck))},atrim=end_sample=${endSample}${sound.label}`
    );
  }
}

// 各轨先取推子后、闪避前的检测信号。相互指定或共用触发轨均不形成反馈。
function duckTracks(graph, buses, samples) {
  const targets = [];
  for (const source of buses) {
    const receivers = buses.filter((bus) => bus.track.duckUnder === source.track.id && bus.track.duckDb);
    if (!receivers.length) continue;
    const { label, index } = source;
    source.label = `[direct${index}]`;
    graph.push(`${label}asplit${source.label}[tap${index}]`);
    const keys = receivers.map((bus) => `[trigger${bus.index}]`).join('');
    // sidechaingate 对片头精确零信号会放行。只给检测支路加极小偏置。
    graph.push(`[tap${index}]apad,dcshift=shift=0.0000001,asplit=${receivers.length}${keys}`);
    targets.push(...receivers);
  }
  for (const bus of targets) {
    const { index, label, track } = bus;
    const reduction = number(1 - amplitude(-track.duckDb));
    graph.push(`${label}asplit[full${index}][gated${index}]`);
    graph.push(`[gated${index}]apad[gateInput${index}]`);
    graph.push(
      `[gateInput${index}][trigger${index}]sidechaingate=threshold=0.02:range=0:ratio=2:attack=25:release=330,atrim=end_sample=${samples},volume=-${reduction}[subtract${index}]`
    );
    bus.label = `[ducked${index}]`;
    graph.push(`[full${index}][subtract${index}]amix=inputs=2:normalize=0:duration=first${bus.label}`);
  }
}

function mixOutputs(graph, sounds, timeline, samples, { trackId = null, meters = false, map } = {}) {
  const { tracks, master = {} } = timeline;
  if (!validRouting(timeline) || !validMixChannel(master) || !tracks.every(validMixChannel))
    throw Error('轨道或主输出混音参数无效。');
  const clock = { map, fps: timeline.fps ?? 30 };
  const groups = master.buses ?? [];
  const group = groups.find((item) => item.id === trackId);
  const isolated = !meters && trackId !== null;
  if (
    isolated &&
    (group?.muted || !sounds.some((sound) => (group ? sound.track.busId : sound.track.id) === trackId))
  )
    throw Object.assign(Error('所选轨道没有可导出的声音，请检查静音、独奏和片段状态。'), { code: 'silent' });

  duckClips(graph, sounds);
  const buses = [];
  for (const [index, track] of tracks.entries()) {
    const labels = sounds.filter((sound) => sound.track === track).map((sound) => sound.label);
    if (!labels.length) continue;
    const lane = `[lane${index}]`;
    // 同一轨道的所有片段先相加，再整体处理，保留跨片段压缩包络和间隙里的混响尾音。
    graph.push(sum(labels) + align(samples) + lane);
    buses.push({ index, track, label: channelStrip(graph, lane, track, index, clock) });
  }
  duckTracks(graph, buses, samples);

  if (isolated) {
    // 所有轨道同步取样。把其他轨直接交给 anullsink 会提前耗尽侧链，导致分轨提前停止闪避。
    const weights = buses.map((bus) => ((group ? bus.track.busId : bus.track.id) === trackId ? 1 : 0));
    const selected = sum(
      buses.map((bus) => bus.label),
      weights
    );
    if (group) {
      graph.push(selected + align(samples) + '[groupSelect]');
      const processed = channelStrip(graph, '[groupSelect]', group, 'Bus', clock);
      graph.push(processed + align(samples) + '[selectedTrack]');
    } else graph.push(selected + align(samples) + '[selectedTrack]');
    return [{ id: trackId, label: '[selectedTrack]' }];
  }
  const outputs = [];
  const mix = [];
  const routed = new Map(groups.map((bus) => [bus.id, []]));
  for (const { index, track, label } of buses) {
    const destination = routed.get(track.busId) ?? mix;
    if (meters) {
      const output = `[track${index}]`;
      const send = `[send${index}]`;
      graph.push(label + align(samples) + ',asplit' + output + send);
      destination.push(send);
      outputs.push({ id: track.id, label: output });
    } else destination.push(label);
  }
  for (const [index, bus] of groups.entries()) {
    const members = routed.get(bus.id);
    if (!members.length) continue;
    const input = '[group' + index + ']';
    graph.push(sum(members) + align(samples) + input);
    const label = channelStrip(graph, input, bus, 'Group' + index, clock);
    if (meters) {
      const meter = '[busMeter' + index + ']';
      const send = '[busSend' + index + ']';
      graph.push(label + align(samples) + ',asplit' + meter + send);
      outputs.push({ id: bus.id, label: meter });
      mix.push(send);
    } else mix.push(label);
  }
  const input = mix.length ? sum(mix) : 'anullsrc=r=48000:cl=stereo,';
  graph.push(input + align(samples) + '[masterIn]');
  const masterOut = channelStrip(graph, '[masterIn]', master, 'Master', clock, true);
  graph.push(masterOut + align(samples) + '[audio]');
  outputs.push({ id: null, label: '[audio]' });
  return outputs;
}

module.exports = { mixOutputs };
