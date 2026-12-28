import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import {
  appIdentifier,
  checkMacIdentity,
  developmentRequirementDigest,
  selectDevelopmentIdentity,
} from '../scripts/macosSigning.mjs';

test('LycheeCut 的包名、应用标识和指定签名要求一致，旧标识和缺失的要求均被拒绝', () => {
  const config = JSON.parse(readFileSync(new URL('../src-tauri/tauri.conf.json', import.meta.url), 'utf8'));
  const mac = JSON.parse(
    readFileSync(new URL('../src-tauri/tauri.macos.conf.json', import.meta.url), 'utf8')
  );
  assert.equal(config.identifier, appIdentifier);
  assert.equal(config.productName, 'LycheeCut');
  assert.equal(mac.bundle.macOS.bundleName, config.productName);
  assert.equal(config.mainBinaryName, 'lycheecut');
  const baseline = 'designated => identifier "com.likeai.talk" and anchor apple generic';
  const current = baseline.replace('com.likeai.talk', appIdentifier);
  const expected = createHash('sha256').update(baseline).digest('hex');
  assert.equal(developmentRequirementDigest(current), expected);
  assert.notEqual(developmentRequirementDigest(current + ' and another condition'), expected);
  assert.throws(() => developmentRequirementDigest(baseline));
  assert.throws(() => developmentRequirementDigest(undefined));
});

test('Mac 打包拒绝无证书、临时签名和其他团队，不任意挑选签名身份', () => {
  const valid = { id: 'A'.repeat(40), team: 'TEAM', subjectDigest: 'expected', expires: 200 };
  const policy = { team: 'TEAM', subjectDigest: 'expected' };
  assert.throws(() => selectDevelopmentIdentity([], policy, 100));
  for (const change of [{ team: 'OTHER' }, { subjectDigest: 'another' }, { expires: 99 }, { id: '-' }]) {
    assert.throws(() => selectDevelopmentIdentity([{ ...valid, ...change }], policy, 100));
  }
  const renewal = { ...valid, id: 'B'.repeat(40), expires: 400 };
  assert.equal(selectDevelopmentIdentity([renewal, valid], policy, 100), renewal.id);
});

test('每次交付都核对团队、包标识和指定要求，允许同身份的构建内容变化', () => {
  const policy = { team: 'TEAM', identifier: 'com.likeai.lycheecut', requirementDigest: 'stable' };
  const valid = { ...policy, cdhash: 'new-build' };
  assert.doesNotThrow(() => checkMacIdentity(valid, policy));
  for (const change of [
    { team: '' },
    { team: 'OTHER' },
    { identifier: 'other' },
    { requirementDigest: 'changed' },
  ]) {
    assert.throws(() => checkMacIdentity({ ...valid, ...change }, policy));
  }
});
