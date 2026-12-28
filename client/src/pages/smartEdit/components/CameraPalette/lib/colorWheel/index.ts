// 色相从正右方的红色顺时针递增。半径为 HSL 饱和度，沿用完整属性中的亮度。
export const neutralTone = '#808080';

export function wheelPoint(color?: string) {
  const hex = color && /^#[0-9a-f]{6}$/i.test(color) ? color : neutralTone;
  const [red, green, blue] = [1, 3, 5].map((start) => Number.parseInt(hex.slice(start, start + 2), 16));
  const high = Math.max(red, green, blue);
  const low = Math.min(red, green, blue);
  const delta = high - low;
  const lightness = hex === neutralTone ? 127.5 : (high + low) / 2;
  if (!delta) return { x: 0, y: 0, lightness };
  const hue =
    high === red
      ? (green - blue) / delta
      : high === green
        ? 2 + (blue - red) / delta
        : 4 + (red - green) / delta;
  const angle = (hue * Math.PI) / 3;
  const radius = delta / (2 * Math.min(lightness, 255 - lightness));
  return { x: radius * Math.cos(angle), y: radius * Math.sin(angle), lightness };
}

export function colorAt(x: number, y: number, lightness = 127.5) {
  const radius = Math.min(1, Math.hypot(x, y));
  const hue = (Math.atan2(y, x) * 3) / Math.PI + 6;
  // 纯黑、纯白没有色相。第一次偏离原点时使用与新色轮相同的中性亮度。
  const center = radius && (lightness === 0 || lightness === 255) ? 127.5 : lightness;
  const amplitude = radius * Math.min(center, 255 - center);
  return (
    '#' +
    [0, 4, 2]
      .map((offset) => {
        const phase = Math.abs(((hue + offset) % 6) - 3);
        const weight = Math.max(-1, Math.min(1, 2 * phase - 3));
        return Math.round(center + amplitude * weight)
          .toString(16)
          .padStart(2, '0');
      })
      .join('')
      .toUpperCase()
  );
}
