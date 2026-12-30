// 组操作不携带其他效果、时间线切点或整体停用状态。
import assert from 'node:assert/strict';
import test from 'node:test';
import { effectGroups, groupValues, mergeEffects, pasteProblem } from './index.ts';

test('粘贴调色清除目标旧 LUT，保留目标构图、对白、淡变、停用状态', () => {
  const source = {
    look: 'warm',
    temperature: 32,
    exposure: 0,
    voice: false,
    scale: 120,
    transition: 'black',
  };
  const target = {
    look: 'custom',
    lut: { name: 'old.cube', size: 2, values: Array(24).fill(0) },
    contrast: 5,
    scale: 99,
    voice: true,
    transition: 'wipe',
    disabled: true,
  };
  assert.deepEqual(mergeEffects(target, groupValues('grade', source)), {
    look: 'warm',
    temperature: 32,
    exposure: 0,
    scale: 99,
    voice: true,
    transition: 'wipe',
    disabled: true,
  });
  assert.equal(target.lut.values.length, 24);
});
test('各组不交叉，重置到最后一组后不留空效果对象', () => {
  const keys = Object.values(effectGroups).flatMap((group) => group.keys);
  assert.equal(new Set(keys).size, keys.length);
  for (const group of Object.keys(effectGroups)) {
    const values = groupValues(group);
    const changed = Object.fromEntries(effectGroups[group].keys.map((key) => [key, 1]));
    assert.equal(mergeEffects(changed, values), undefined);
    assert.deepEqual(mergeEffects({ ...changed, curve: 'out', transition: 'dissolve' }, values), {
      curve: 'out',
      transition: 'dissolve',
    });
  }
  assert.deepEqual(mergeEffects({ disabled: true, freeze: 0 }, { disabled: undefined }), { freeze: 0 });
});
test('切换幕色与整体旁通保留抠像细节，关闭抠像只清除键色及其附属参数', () => {
  const other = { mask: 'round', feather: 12, alphaMode: 'opaque', blend: 'screen', scale: 115 };
  const keyed = {
    ...other,
    chroma: '#00FF00',
    similarity: 1,
    chromaSoftness: 0,
    spillSuppression: 100,
    invertKey: true,
  };
  const blue = mergeEffects(keyed, { chroma: '#0000FF' });
  assert.deepEqual(blue, { ...keyed, chroma: '#0000FF' });
  const bypassed = mergeEffects(blue, { disabled: true });
  assert.deepEqual(bypassed, { ...blue, disabled: true });
  assert.deepEqual(mergeEffects(bypassed, { disabled: undefined }), blue);
  assert.deepEqual(mergeEffects(blue, { chroma: undefined }), other);
  assert.deepEqual(mergeEffects(keyed, groupValues('chroma')), other);
  assert.equal(mergeEffects({ similarity: 25 }, { invertKey: false, chromaSoftness: 0 }), undefined);
});
test('新旧抠像互相粘贴，缺省字段清掉目标旧值，保留目标的混合、透明输入与旁通', () => {
  const legacy = { chroma: '#1aB234', similarity: 100 };
  const modern = { chroma: '#0000FF', chromaSoftness: 100, spillSuppression: 0, invertKey: false };
  const target = { blend: 'overlay', alphaMode: 'premultiplied', disabled: true };
  assert.deepEqual(
    mergeEffects({ ...target, ...legacy }, groupValues('chroma', { ...modern, alphaMode: 'opaque' })),
    { ...target, ...modern }
  );
  assert.deepEqual(mergeEffects({ ...target, ...modern }, groupValues('chroma', legacy)), {
    ...target,
    ...legacy,
  });
  const inactive = groupValues('chroma', { similarity: 8, chromaSoftness: 70, invertKey: true });
  assert.deepEqual(inactive, groupValues('chroma'));
  assert.deepEqual(mergeEffects({ ...target, ...modern }, inactive), target);
});
test('混合组独立复制、重置 Alpha 输入，旧片段粘贴后恢复默认输入模式', () => {
  const keyed = { chroma: '#00FF00', similarity: 20, invertKey: true, disabled: true };
  const texture = { grain: 0, blend: 'softlight', alphaMode: 'premultiplied' };
  const pasted = mergeEffects(keyed, groupValues('texture', { ...texture, chroma: '#0000FF' }));
  assert.deepEqual(pasted, { ...keyed, ...texture });
  assert.deepEqual(mergeEffects(pasted, groupValues('texture')), keyed);
  assert.deepEqual(mergeEffects(pasted, groupValues('texture', { blend: 'multiply' })), {
    ...keyed,
    blend: 'multiply',
  });
});
test('粘贴到短片段不能越过定格末帧或超过可用的声音淡变范围', () => {
  const target = { duration: 10, fade_in: 4, fade_out: 0 };
  const freezeAt = (freeze) => pasteProblem(target, { group: 'freeze', values: { freeze } });
  assert.equal(freezeAt(0), '');
  assert.equal(freezeAt(9), '');
  assert.match(freezeAt(10), /定格/);
  const audioFade = (values) => pasteProblem(target, { group: 'audioFade', values });
  assert.match(audioFade({ audioOut: 7 }), /声音/);
  assert.equal(audioFade({ audioIn: 0, audioOut: 10 }), '');
  assert.equal(audioFade({ audioOut: 6 }), '');
});
