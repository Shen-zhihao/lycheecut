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
