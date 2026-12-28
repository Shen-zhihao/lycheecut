// 使用内存生成的三维色表验证格式校验、轴顺序与降采样。
import assert from 'node:assert/strict';
import test from 'node:test';
import { parseCube } from './index.ts';

function identity(size) {
  const lines = [
    '\uFEFF# identity',
    'TITLE "test"',
    'LUT_3D_SIZE ' + size,
    'DOMAIN_MIN 0 0 0',
    'DOMAIN_MAX 1 1 1',
  ];
  for (let blue = 0; blue < size; blue++)
    for (let green = 0; green < size; green++)
      for (let red = 0; red < size; red++) {
        lines.push([red, green, blue].map((value) => value / (size - 1)).join(' '));
      }
  return lines.join('\r\n');
}

test('只保留文件名、阶数和数值，接受注释、科学计数和 Windows 行尾', () => {
  const text = identity(2).replace('1 0 0', '+1e0 .0 0. # red');
  const lut = parseCube('C:\\media\\identity.CUBE', text);
  assert.deepEqual(lut, {
    name: 'identity.CUBE',
    size: 2,
    values: [0, 0, 0, 1, 0, 0, 0, 1, 0, 1, 1, 0, 0, 0, 1, 1, 0, 1, 0, 1, 1, 1, 1, 1],
  });
});

test('17 阶保留原精度，18、33 阶都采到 17 阶，红绿蓝三轴和边界不漂移', () => {
  for (const sourceSize of [17, 18, 33]) {
    const lut = parseCube('test.cube', identity(sourceSize));
    assert.equal(lut.size, 17);
    assert.equal(lut.values.length, 17 ** 3 * 3);
    for (let row = 0; row < 17 ** 3; row++) {
      for (let channel = 0; channel < 3; channel++) {
        const expected = (Math.floor(row / 17 ** channel) % 17) / 16;
        const actual = lut.values[row * 3 + channel];
        assert.ok(actual >= 0 && actual <= 1 && Math.abs(actual - expected) < 1e-12);
      }
    }
  }
});

test('拒绝无效扩展名、错误阶数、非三维格式、重复文件头、缺行、多行及越界数据', () => {
  const source = identity(2);
  assert.throws(() => parseCube('fake.txt', source), /cube/);
  for (const invalid of [
    '',
    'LUT_3D_SIZE 1',
    'LUT_3D_SIZE 2.5',
    'LUT_3D_SIZE 9999999999',
    source.replace('LUT_3D_SIZE', 'LUT_1D_SIZE'),
    source.replace('TITLE', 'LUT_3D_SIZE 2\nTITLE'),
    source.replace('DOMAIN_MAX 1', 'DOMAIN_MAX 0'),
    source.slice(0, -6),
    source + '\n0 0 0',
    ...['NaN', 'Infinity', '1.1', '-0.01', '0xff', '1e999', '0 0'].map((value) =>
      source.replace('1 0 0', value + ' 0 0')
    ),
  ])
    assert.throws(() => parseCube('bad.cube', invalid));
});
