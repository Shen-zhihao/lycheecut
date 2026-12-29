// 按画布实际尺寸绘制 SDR 示波器，密度越高的分箱越亮。
import type { HistogramChannel, ScopeView } from '@/pages/smartEdit/components/VideoScopes/data/scopeViews';
import {
  columns,
  levels,
  samples,
  type ScopeSignal,
} from '@/pages/smartEdit/components/VideoScopes/lib/scopeSignal';

export function drawScope(
  canvas: HTMLCanvasElement,
  view: ScopeView,
  channel: HistogramChannel,
  signal?: ScopeSignal
) {
  const owner = canvas.ownerDocument.defaultView;
  const context = canvas.getContext('2d');
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!context || !owner || !width || !height) return;
  const scale = owner.devicePixelRatio;
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  context.scale(scale, scale);
  const style = owner.getComputedStyle(canvas);
  const ink = style.color;
  const rgb = ['red', 'green', 'blue'].map((name) => style.getPropertyValue('--scope-' + name));
  context.font = style.fontSize + ' ' + style.fontFamily;
  context.textBaseline = 'middle';
  context.textAlign = 'center';
  context.strokeStyle = context.fillStyle = ink;

  const gridLine = (x: number, y: number, endX: number, endY: number) => {
    context.globalAlpha = 0.22;
    context.beginPath();
    context.moveTo(x, y);
    context.lineTo(endX, endY);
    context.stroke();
    context.globalAlpha = 1;
  };

  if (view === 'vectors') {
    const radius = Math.max(1, Math.min(width - 68, height - 42) / 2);
    context.translate(width / 2, height / 2);
    gridLine(-radius, 0, radius, 0);
    gridLine(0, -radius, 0, radius);
    for (const fraction of [0.25, 0.5, 0.75, 1]) {
      context.globalAlpha = fraction === 1 ? 0.4 : 0.2;
      context.beginPath();
      context.arc(0, 0, radius * fraction, 0, Math.PI * 2);
      context.stroke();
    }
    context.globalAlpha = 1;
    context.fillText('+Cr', 12, -radius - 5);
    context.fillText('+Cb', radius + 12, -8);
    // 100% Rec.709 色条的色差坐标，以 ±0.5 为单位。互补色关于中点对称。
    const targets = [
      { x: -0.229, y: 1, name: 'R', color: rgb[0] },
      { x: -0.771, y: -0.908, name: 'G', color: rgb[1] },
      { x: 1, y: -0.092, name: 'B', color: rgb[2] },
      { x: 0.229, y: -1, name: 'Cy', color: '#60e6ed' },
      { x: 0.771, y: 0.908, name: 'Mg', color: '#f486e2' },
      { x: -1, y: 0.092, name: 'Y', color: '#ffe283' },
    ];
    for (const { x, y, name, color } of targets) {
      context.strokeStyle = context.fillStyle = color;
      context.fillText(name, x * (radius + 13), -y * (radius + 13));
      for (const size of [0.75, 1]) context.strokeRect(x * radius * size - 4, -y * radius * size - 4, 8, 8);
    }
    if (!signal) return;
    context.fillStyle = ink;
    signal.vectors.forEach((count, index) => {
      if (!count) return;
      const x = ((index % levels) - 50) / 50;
      const y = (Math.floor(index / levels) - 50) / 50;
      context.globalAlpha = Math.min(1, 0.3 + Math.log2(count + 1) / 10);
      context.fillRect(radius * x - 1, -radius * y - 1, 2.5, 2.5);
    });
    return;
  }

  const histogram = view === 'histogram';
  const left = histogram ? 48 : 34;
  const right = width - 20;
  const top = 14;
  const bottom = height - 25;
  const span = right - left;
  const rise = bottom - top;
  const peak = histogram && signal ? Math.ceil((Math.max(...signal.histogram) * 100) / samples) : 100;
  context.textAlign = 'right';
  for (let tick = 0; tick <= 4; tick++) {
    const y = bottom - (tick * rise) / 4;
    gridLine(left, y, right, y);
    context.fillText(String((tick * peak) / 4) + (histogram ? '%' : ''), left - 6, y);
  }
  context.textAlign = 'center';
  const lanes = view === 'parade' ? 3 : 1;
  const laneWidth = span / lanes;
  for (let lane = 0; lane < lanes; lane++) {
    const start = left + lane * laneWidth;
    if (lanes === 3) {
      gridLine(start, top, start, bottom);
      context.fillStyle = rgb[lane];
      context.fillText('RGB'[lane], start + laneWidth / 2, bottom + 13);
    } else {
      for (let tick = 0; tick <= 4; tick++) {
        const x = left + (tick * span) / 4;
        gridLine(x, top, x, bottom);
        context.fillText(histogram ? String(Math.min(255, tick * 64)) : tick * 25 + '%', x, bottom + 13);
      }
    }
  }
  if (!signal) return;
  if (histogram) {
    context.globalCompositeOperation = 'screen';
    signal.histogram.forEach((count, index) => {
      const component = Math.floor(index / 256);
      if (!count || (channel !== 'RGB' && channel !== 'RGB'[component])) return;
      context.fillStyle = rgb[component];
      const barHeight = (count * 100 * rise) / (samples * peak);
      context.fillRect(
        left + ((index % 256) * span) / 256,
        bottom - barHeight,
        Math.max(1, span / 256),
        barHeight
      );
    });
    return;
  }

  const plane = columns * levels;
  for (let lane = 0; lane < lanes; lane++) {
    context.fillStyle = lanes === 3 ? rgb[lane] : ink;
    const offset = lanes === 3 ? (lane + 1) * plane : 0;
    const cell = laneWidth / columns;
    for (let index = 0; index < plane; index++) {
      const count = signal.waveform[offset + index];
      if (!count) continue;
      const x = left + lane * laneWidth + Math.floor(index / levels) * cell;
      const y = bottom - ((index % levels) * rise) / 100;
      context.globalAlpha = Math.min(1, 0.25 + Math.log2(count + 1) / 8);
      context.fillRect(x, y - 1, cell + 0.25, Math.max(2, rise / 100));
    }
  }
}
