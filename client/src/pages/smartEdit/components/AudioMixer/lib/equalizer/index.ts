// 在和渲染端相同的采样率下计算各参数均衡段、高通与低通的级联幅度。
import type { ChannelEqualizer } from '@/domain/timeline';

function coefficients(frequency: number, q: number, gainDb: number, kind: 'band' | 'high' | 'low') {
  const angle = (2 * Math.PI * frequency) / 48000;
  const cos = Math.cos(angle),
    alpha = Math.sin(angle) / (2 * q),
    a = 10 ** (gainDb / 40);
  const b0 = kind === 'high' ? (1 + cos) / 2 : kind === 'low' ? (1 - cos) / 2 : 1 + alpha * a;
  const b1 = kind === 'high' ? -(1 + cos) : kind === 'low' ? 1 - cos : -2 * cos;
  const b2 = kind === 'band' ? 1 - alpha * a : b0;
  return (omega: number) => {
    const power = (p: number, m: number, n: number) =>
      ((p + n) * Math.cos(omega) + m) ** 2 + ((p - n) * Math.sin(omega)) ** 2;
    return (
      10 * Math.log10(Math.max(1e-12, power(b0, b1, b2) / power(1 + alpha / a, -2 * cos, 1 - alpha / a)))
    );
  };
}
export function responseCurve(eq: ChannelEqualizer) {
  const bands = eq.bands
    .filter((band) => !band.disabled && band.gainDb)
    .map((band) => coefficients(band.frequencyHz, band.q, band.gainDb, 'band'));
  if (eq.highPassHz) bands.push(coefficients(eq.highPassHz, Math.SQRT1_2, 0, 'high'));
  if (eq.lowPassHz) bands.push(coefficients(eq.lowPassHz, Math.SQRT1_2, 0, 'low'));
  return Array.from({ length: 241 }, (_, x) => {
    const omega = (2 * Math.PI * 20 * 10 ** (x / 80)) / 48000;
    const db = bands.reduce((value, band) => value + band(omega), 0);
    return x + ',' + Math.min(103, Math.max(1, 52 - 2 * db)).toFixed(2);
  }).join(' ');
}
