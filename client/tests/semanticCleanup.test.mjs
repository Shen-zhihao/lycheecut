// 验证本机口播精剪建议能区分口癖、重复、重录与需要保护的金额、否定表达。
import assert from 'node:assert/strict';
import test from 'node:test';
import { planSemanticCleanup } from '../src/domain/semanticCleanup/index.ts';

function fixture(captions, wordTexts = {}) {
  const words = [];
  for (const caption of captions) {
    const parts =
      wordTexts[caption.text] ?? [...caption.text].filter((char) => !/[，。！？、,.!?；: ]/u.test(char));
    const span = (caption.end - caption.start) / Math.max(parts.length, 1);
    let cursor = 0;
    for (const part of parts) {
      words.push({
        start: caption.start + cursor * span,
        end: caption.start + (cursor + 1) * span,
        text: part,
        level: 'token',
      });
      cursor++;
    }
  }
  return { captions, words, silence: [], skipped: 0, unverified: [] };
}

test('识别句首口癖且不触碰受保护的数字和否定词', () => {
  const captions = [
    { id: 'a', start: 0, end: 2, text: '嗯我们去吃饭' },
    { id: 'b', start: 3, end: 5, text: '不要说三万元' },
  ];
  const speech = fixture(captions);
  const plan = planSemanticCleanup(speech, captions);
  assert.equal(plan.requests.length, 1);
  assert.equal(plan.requests[0].reason, 'filler');
  assert.equal(plan.requests[0].wordIds[0], 'w1');
  assert.equal(plan.stats.filler, 1);
});

test('识别同句重复词和重复词组，保留后一次完整表达', () => {
  const captions = [{ id: 'a', start: 0, end: 5, text: '我们今天今天聊一下我们来看一下我们来看一下' }];
  const speech = fixture(captions);
  const plan = planSemanticCleanup(speech, captions);
  assert.ok(plan.requests.length >= 2);
  assert.ok(plan.requests.every((request) => request.reason === 'repetition'));
  assert.ok(plan.stats.repetition >= 2);
});

test('相邻两句是同一段重录时删除较早的不完整版本', () => {
  const captions = [
    { id: 'a', start: 0, end: 2, text: '大家好今天想跟大家聊一下' },
    { id: 'b', start: 3, end: 5, text: '大家好今天想跟大家聊一下河南方言' },
  ];
  const speech = fixture(captions);
  const plan = planSemanticCleanup(speech, captions);
  assert.equal(plan.requests.length, 1);
  assert.equal(plan.requests[0].reason, 'retake');
  assert.equal(plan.requests[0].wordIds[0], 'w1');
  assert.equal(plan.stats.retake, 1);
});

test('题外话只标记不自动删除，金额和否定重录也不自动剪', () => {
  const captions = [
    { id: 'a', start: 0, end: 2, text: '顺便说一句我昨天去了公园' },
    { id: 'b', start: 3, end: 5, text: '不要说三万元不要说三万元' },
  ];
  const speech = fixture(captions);
  const plan = planSemanticCleanup(speech, captions);
  assert.equal(plan.flags[0].reason, 'tangent');
  assert.equal(plan.requests.length, 0);
  assert.ok(plan.stats.skippedProtected >= 1);
});

function lines(...texts) {
  return texts.map((text, index) => ({ id: 'c' + index, start: index * 3, end: index * 3 + 2, text }));
}

test('保留叠字、语气强调、不同结论、相隔的回顾和题外话', () => {
  for (const captions of [
    lines('妈妈今天来了', '谢谢大家', '等等我们再走', '今天非常非常开心'),
    lines('我喜欢吃苹果', '我喜欢吃香蕉'),
    lines('这段我们先介绍拍摄', '接着谈构图', '这段我们先介绍拍摄'),
    lines('顺便说一句今天今天休息', '其实这段很重要'),
    lines('这些这些问题我会再看', '我会好好学习'),
    lines('我只是想说', '我只是想说不要去'),
  ]) {
    assert.deepEqual(planSemanticCleanup(fixture(captions), captions).requests, [], captions[0].text);
  }
});

test('跨分词重复和显式重录只删前一次，不能拆词或使用待核对区间', () => {
  const captions = lines('我们先看我们先看下一段', '说错了重新来', '今天介绍剪辑');
  const speech = fixture(captions, {
    我们先看我们先看下一段: ['我们', '先看', '我', '们', '先看', '下一段'],
  });
  const plan = planSemanticCleanup(speech, captions);
  assert.deepEqual(
    plan.requests.map((item) => item.reason),
    ['repetition', 'retake']
  );
  assert.deepEqual(plan.requests[0].wordIds, ['w1', 'w2']);
  speech.unverified.push({ start: 0, end: 60, reason: 'alignment_unchecked' });
  assert.deepEqual(
    planSemanticCleanup(speech, captions).requests.map((item) => item.reason),
    ['retake']
  );
});

test('两次删词之间的停顿要投回原帧，不重复累加前一刀', async () => {
  const { mapFrameBackAcrossRanges, mapFrameAcrossRanges } =
    await import('../../packages/editor-core/src/speechSelection.ts');
  const ranges = [
    { start: 5, end: 15 },
    { start: 45, end: 58 },
  ];
  for (const frame of [0, 4, 15, 36, 44, 58, 78])
    assert.equal(mapFrameBackAcrossRanges(mapFrameAcrossRanges(frame, ranges), ranges), frame);
});

function proposeLabels(captions, parts) {
  const source = fixture(captions, parts);
  return planSemanticCleanup(source, captions).requests.map(({ reason, wordIds }) => [
    reason,
    wordIds.map((id) => source.words[Number(id.slice(1)) - 1].text).join(''),
  ]);
}
test('说到一半重录，跨句或同句重启，只删旧开头和录制指令', () => {
  assert.deepEqual(proposeLabels(lines('接下來我們聊攝影…', '剛才說錯了，重來', '接下來我們聊攝影技巧')), [
    ['retake', '接下來我們聊攝影…'],
    ['retake', '剛才說錯了重來'],
  ]);
  assert.deepEqual(proposeLabels(lines('先介绍今天我准备', '今天我准备讲调色')), [['retake', '今天我准备']]);
  assert.deepEqual(proposeLabels(lines('我们现在开始，重来，我们现在开始介绍时间线')), [
    ['retake', '我们现在开始重来'],
  ]);
});
test('相邻同义赘述只选前一次，保留后一句完整表达，口头过渡不打断比较', () => {
  assert.deepEqual(proposeLabels(lines('接下来我们来看看这个步骤', '嗯', '然后我们来看这个步骤')), [
    ['repetition', '接下来我们来看看这个步骤'],
    ['filler', '嗯'],
  ]);
  assert.deepEqual(proposeLabels(lines('今天我们讲一下如何转写', '今天我们讲一下如何转写')), [
    ['repetition', '今天我们讲一下如何转写'],
  ]);
});
test('同句多个独立口癖、分词不同、简繁标点都能识别，不把有实际指代的那个当口癖', () => {
  assert.deepEqual(proposeLabels(lines('开头，嗯，接着讲，怎么说呢，回到剪辑')), [
    ['filler', '嗯'],
    ['filler', '怎么说呢'],
  ]);
  assert.deepEqual(
    proposeLabels(lines('好的，怎麼講呢，這個方法很簡單'), {
      '好的，怎麼講呢，這個方法很簡單': ['好的', '怎麼', '講呢', '這個', '方法', '很', '簡單'],
    }),
    [['filler', '怎麼講呢']]
  );
  assert.deepEqual(proposeLabels(lines('我们来看那个文件', '你说的是那个，还是这个', '就是这样')), []);
});
test('强调、列举、指令引用、不同信息和远距离回顾均保留，跑题只进审片', () => {
  for (const input of [
    ['请大家注意', '请大家注意', '请大家注意'],
    ['这点很重要', '我再说一遍', '这点很重要'],
    ['我们现在看北京的风景', '我们现在看上海的风景'],
    ['新版本支持导出', '新版本不支持导出'],
    ['文件会保存到本机。', '文件会保存到本机目录以外'],
    ['我們叫它「重來」', '今天來試試'],
    ['大家好，大家好，大家好'],
    ['上市前我们再说说', '上市前我们再说说退款政策'],
    ['谢谢大家', '谢谢大家'],
    ['我今天说的数字是二百元', '我今天说的数字是二百元'],
  ])
    assert.deepEqual(proposeLabels(lines(...input)), [], input.join('/'));
  const aside = lines('說句題外話我昨天去爬山', '我们继续');
  const plan = planSemanticCleanup(fixture(aside), aside);
  assert.equal(plan.flags.length, 1);
  assert.deepEqual(plan.requests, []);
});

test('重录夹着犹豫词时合成一刀，保留后一次完整表达与后面的新信息', () => {
  const [line] = lines('我们来看看，嗯，我们来看看视频效果');
  assert.deepEqual(proposeLabels([line]), [['retake', '我们来看看嗯']]);
  assert.deepEqual(proposeLabels(lines('先说天空，嗯，先说海洋')), [['filler', '嗯']]);
  assert.deepEqual(proposeLabels(lines('嗯哼是一个肯定回答', '拟声词呃逆不能乱删', '别说“那个”')), []);
});

test('整片审片支持有意义的重复回指提示、重录和跑题分类，提示本身不执行删减', async () => {
  const { captionCleanupFindings } = await import('../src/domain/semanticCleanup/index.ts');
  const captions = lines(
    '说句题外话今天天气很好',
    '我说错了重来',
    '视频可以播放',
    '先给画面调色，嗯，先给画面调色然后导出',
    '我们来看那个文件',
    '怎么说呢，先看例子'
  );
  const findings = captionCleanupFindings(captions);
  assert.ok(findings.some((v) => v.kind === 'possible_retake' && v.startFrame === 270));
  assert.ok(findings.some((v) => v.kind === 'possible_tangent' && v.startFrame === 0));
  assert.ok(findings.some((v) => v.kind === 'possible_filler' && v.startFrame === 450));
  assert.equal(
    findings.some((v) => v.startFrame === 360),
    false
  );
});

test('独立双侧停顿与语法共同支持时识别占位词，保护指代和数字，普通连读保留', () => {
  for (const [left, word, right, expected] of [
    ['所以', '这个', '每一个都要讲清楚', true],
    ['然后', '這個', '每一項都要核對', true],
    ['所以', '這個', '文件很有用', false],
    ['你点', '这个', '每一个都能看到', false],
    ['因此', '那', '其实我们可以先试试', true],
    ['我选', '那个', '其实也不错', false],
    ['所以', '这个', '不是每一个都要写', false],
  ]) {
    const captions = [{ id: 'one', start: 0, end: 4, text: left + word + right }];
    const speech = {
      captions,
      unverified: [],
      words: [left, word, right].map((text, i) => ({
        text,
        start: [0, 1.4, 2.2][i],
        end: [1.2, 1.8, 4][i],
        level: 'token',
      })),
    };
    assert.deepEqual(
      planSemanticCleanup(speech, captions).requests.map((v) => v.wordIds),
      expected ? [['w2']] : [],
      captions[0].text
    );
    speech.words[0].end = 1.4;
    assert.equal(planSemanticCleanup(speech, captions).requests.length, 0);
  }
});
