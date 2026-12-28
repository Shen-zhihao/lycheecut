import assert from 'node:assert/strict';
import test from 'node:test';
import { episodeIntent, parseEpisodeAccess, parseEpisodeResult } from '../src/domain/episodeJoin/index.ts';

test('本机拼接只处理明确连续集数，保留素材和输出范围', () => {
  for (const text of ['再走一遍测试，还是那个目录，直接帮我把4-8集拼接一下，输出到上层目录', '请把第04集至第08集合并，保存到父目录', '把第4到8集拼接，输出到上层目录']) {
    assert.deepEqual(episodeIntent(text), { first: 4, last: 8, parent: true });
  }
  assert.deepEqual(episodeIntent('把《测试剧》第8到12集合并'), { first: 8, last: 12, parent: false, source: '测试剧' });
  for (const text of ['把8到4集拼接', '合并1-101集', '拼接4-8集和11-12集', '合并4-8集并删除原片', '拼接第4-8集，输出到共享盘']) {
    assert.equal(typeof episodeIntent(text), 'string');
  }
  assert.deepEqual(episodeIntent('把4-8集拼接，输出到当前目录'), { first: 4, last: 8, parent: false, sameFolder: true });
  assert.equal(episodeIntent('把4-8集拼接到当前目录').sameFolder, true);
  assert.equal(episodeIntent('拼接4-8集，输出到这个目录').sameFolder, true);
  assert.equal(episodeIntent('帮我把/Users/演示/剧名里的第4到8集拼接').source, '/Users/演示/剧名');
  assert.equal(episodeIntent('把今天采集的视频合成一条'), undefined);
  assert.equal(episodeIntent('把/素材/访谈里的视频合并成一条'), undefined);
  for (const text of ['《合成》第4到8集', '如何拼接4-8集', '帮我把4-8集剪个预告片', '拼接后精剪第3集', '不要拼接第4到8集', '查看项目']) {
    assert.equal(episodeIntent(text), undefined);
  }
});

test('未经核验的结果无法显示为成片', () => {
  assert.equal(parseEpisodeAccess(null), undefined);
  assert.throws(() => parseEpisodeAccess({ generation: 'a' }));
  const output = { id: '1', revision: 'r', path: '/clip.mp4', frames: 123, fullDecode: true, name: '样片', width: 1080, height: 1920 };
  assert.deepEqual(parseEpisodeResult(output), output);
  assert.throws(() => parseEpisodeResult({ ...output, fullDecode: false }));
  assert.throws(() => parseEpisodeResult({ ...output, frames: 0 }));
});
