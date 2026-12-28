// 验证色轮方向、中灰原点、圆周限幅及从完整属性带入的 RGB 颜色。
import assert from 'node:assert/strict';
import test from 'node:test';
import { colorAt, wheelPoint } from './index.ts';

test('中性原点对应渲染器的 #808080，轴线方向与色环一致', () => {
  assert.equal(colorAt(0, 0), '#808080');
  assert.equal(colorAt(1, 0), '#FF0000');
  assert.equal(colorAt(-1, 0), '#00FFFF');
  assert.equal(colorAt(-0.5, Math.sqrt(3) / 2), '#00FF00');
  assert.equal(colorAt(-0.5, -Math.sqrt(3) / 2), '#0000FF');
});

test('远离圆心增加色偏，移出圆周只保留方向', () => {
  assert.equal(colorAt(0.5, 0), '#BF4040');
  assert.equal(colorAt(3, 0), '#FF0000');
  assert.equal(colorAt(3, -4), colorAt(0.6, -0.8));
});

test('原有颜色映射回色轮后不改变 RGB，非中灰也能保留原亮度', () => {
  for (const hex of [
    '#808080',
    '#FF0000',
    '#860e63',
    '#12ABEF',
    '#4d4d4d',
    '#ECCE99',
    '#000000',
    '#FFFFFF',
  ]) {
    const { x, y, lightness } = wheelPoint(hex);
    assert.ok(Math.hypot(x, y) <= 1.000001);
    assert.equal(colorAt(x, y, lightness), hex.toUpperCase());
  }
  assert.deepEqual(wheelPoint(undefined), wheelPoint('#808080'));
  assert.deepEqual(wheelPoint('bad'), wheelPoint('#808080'));
});
