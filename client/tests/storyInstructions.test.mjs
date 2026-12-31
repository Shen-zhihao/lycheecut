// 本地解析不触发请求，外部模型只能填写有界的候选参数。
import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier.startsWith('@/'))
      return next(new URL('../src/' + specifier.slice(2) + '/index.ts', import.meta.url).href, context);
    return next(specifier, context);
  },
});
const { localInstruction, readInstructionReply, instructionMessages } =
  await import('../src/pages/smartEdit/components/LocalEditAssistant/lib/storyInstruction/index.ts');
hooks.deregister();
test('本机理解组合要求，画幅、总时长、节奏和标题不会混为一个数字', () => {
  assert.deepEqual(
    localInstruction(
      '按素材顺序剪成 60 秒竖屏高光，每镜 3 秒，标题「旅行日记」，电影感包装，暖色调，突出人声，平稳跟随'
    ),
    {
      mode: 'highlights',
      targetSeconds: 60,
      shotSeconds: 3,
      order: 'source',
      ratio: '9:16',
      title: '旅行日记',
      style: 'cinema',
      look: 'warm',
      audio: 'speech',
      pace: 'steady',
    }
  );
  assert.deepEqual(localInstruction('根据台词插入空镜，找「海边的日落」，每镜 2 秒'), {
    mode: 'broll',
    query: '海边的日落',
    shotSeconds: 2,
  });
  assert.deepEqual(localInstruction('自动包装，标题「城堡」，平衡混音'), {
    mode: 'finish',
    style: 'clean',
    title: '城堡',
    audio: 'balanced',
  });
  assert.deepEqual(localInstruction('将画面转换到 4:5，跟随前景物体'), {
    mode: 'finish',
    ratio: '4:5',
    detector: 'object',
  });
  assert.deepEqual(localInstruction('做 16:9 横版高光，按相关性排序'), {
    mode: 'highlights',
    ratio: '16:9',
    order: 'relevance',
  });
});
test('主体与跟踪只作用于明确的片段，否定和互斥要求不会自动变成编辑动作', () => {
  assert.deepEqual(localInstruction('把背景模糊，保留人物'), { mode: 'subject', effect: 'blur_background' });
  assert.deepEqual(localInstruction('给人物加跟踪标签「主角」'), {
    mode: 'subject',
    effect: 'track_label',
    text: '主角',
  });
  assert.deepEqual(localInstruction('抠出人物'), { mode: 'subject', effect: 'cutout' });
  assert.deepEqual(localInstruction('用模糊框跟随主体'), { mode: 'subject', effect: 'track_blur' });
  assert.throws(() => localInstruction('不要模糊背景'));
  assert.throws(() => localInstruction('做竖屏和横屏两版'));
  assert.throws(() => localInstruction('剪成 1234 秒高光'));
  assert.throws(() => localInstruction('删除原片'));
  assert.throws(() => localInstruction('转竖屏，再抠出人物'));
});
test('模型只接收用户主动发出的要求与本轮临时编号，不能写入未声明的动作或复用旧请求', () => {
  const contextId = crypto.randomUUID();
  const messages = instructionMessages(contextId, '  做电影风  ');
  assert.equal(messages[1].content, '做电影风');
  assert.ok(messages[0].content.includes(contextId));
  const read = (options, id = contextId) =>
    readInstructionReply({ content: JSON.stringify({ contextId: id, options }) }, contextId);
  assert.deepEqual(read({ mode: 'finish', style: 'cinema' }), { mode: 'finish', style: 'cinema' });
  for (const bad of [
    { mode: 'subject', effect: 'track_label' },
    { mode: 'subject', effect: 'track_label', text: '太'.repeat(33) },
    { mode: 'subject', effect: 'cutout', clipId: 'other' },
    { mode: 'finish', style: 'cinema', filePath: 'private' },
    { mode: 'broll', indexJobId: 'fake' },
  ])
    assert.throws(() => read(bad));
  assert.throws(() => read({ mode: 'finish', ratio: '9:16' }, 'old'));
  assert.throws(() => readInstructionReply({ content: '[]' }, contextId));
});

test('查找只归入只读检索，画幅转换只选择目标比例，不擅自生成编辑', () => {
  assert.deepEqual(localInstruction('帮我找一下海边日落的镜头'), { mode: 'search', query: '海边日落' });
  assert.deepEqual(localInstruction('查找「海边日落」的画面'), { mode: 'search', query: '海边日落' });
  assert.deepEqual(localInstruction('帮我找大桥的空镜'), { mode: 'search', query: '大桥' });
  assert.deepEqual(localInstruction('把横屏转成竖屏'), { mode: 'finish', ratio: '9:16' });
  assert.deepEqual(localInstruction('把 9:16 改为 16:9'), { mode: 'finish', ratio: '16:9' });
  assert.deepEqual(localInstruction('用「海面」配空镜，每镜 1 秒'), {
    mode: 'broll',
    query: '海面',
    shotSeconds: 1,
  });
  assert.throws(() =>
    readInstructionReply(
      {
        content: JSON.stringify({
          contextId: 'id',
          options: { mode: 'search', query: '海边', style: 'clean' },
        }),
      },
      'id'
    )
  );
});

test('降噪同义表达和常用画幅写法会保留用户指定的处理方式', () => {
  for (const request of ['降低噪音', '降低背景噪声', '减少环境噪音', '消除底噪'])
    assert.deepEqual(localInstruction(request), { mode: 'finish', audio: 'speech' });
  assert.deepEqual(localInstruction('把 16 : 9 转为 4 : 5，降低噪声'), {
    mode: 'finish',
    ratio: '4:5',
    audio: 'speech',
  });
  assert.throws(() => localInstruction('做成 16:9 和 9:16 两版'));
  assert.throws(() => localInstruction('剪成 1 分 30 秒高光，每镜 3 秒，做 2:1 画幅'));
  assert.deepEqual(localInstruction('剪成 1 分 30 秒高光，每镜 3 秒'), {
    mode: 'highlights',
    targetSeconds: 90,
    shotSeconds: 3,
  });
});

test('查找高光、精彩片段仅返回搜索参数，明确要求剪成高光才会组接主轨', () => {
  assert.deepEqual(localInstruction('帮我找一下高光镜头'), { mode: 'search', query: '高光' });
  assert.deepEqual(localInstruction('搜索「舞台」的高光片段'), { mode: 'search', query: '舞台' });
  assert.deepEqual(localInstruction('找出「舞台」剪成 15 秒高光'), {
    mode: 'highlights',
    query: '舞台',
    targetSeconds: 15,
  });
});
test('保留原样的标题和跟踪标签，不吞掉与标题同名的镜头描述', () => {
  assert.deepEqual(localInstruction('从「海岸」剪成 15 秒高光，标题「海岸」'), {
    mode: 'highlights',
    query: '海岸',
    title: '海岸',
    targetSeconds: 15,
  });
  assert.deepEqual(localInstruction('标题「Ａ班 ①：初见」'), { mode: 'finish', title: 'Ａ班 ①：初见' });
  assert.deepEqual(localInstruction('给人物加跟踪标签「选手①」'), {
    mode: 'subject',
    effect: 'track_label',
    text: '选手①',
  });
  assert.throws(() => localInstruction('标题「旅行日记，生成高光'));
});
test('画幅转换可以同时写方向和比例，矛盾方向、多个要求或否定不能变成编辑', () => {
  assert.deepEqual(localInstruction('把 16:9 横屏转成 9:16 竖屏，平稳跟随'), {
    mode: 'finish',
    ratio: '9:16',
    pace: 'steady',
  });
  assert.deepEqual(localInstruction('横版 16：9 改成竖版 4：5'), { mode: 'finish', ratio: '4:5' });
  for (const phrase of [
    '9:16 横屏',
    '做 16:9 竖屏版',
    '别转竖屏',
    '不加字幕',
    '别剪成高光',
    '不要加标题，暖色调',
    '剪成15秒高光，每镜2秒，每段4秒',
    '做成暖色和冷色两种版本',
  ])
    assert.throws(() => localInstruction(phrase), phrase);
});
