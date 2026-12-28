// 用可控的合成包络和内存任务验证重入、取消及关闭后的晚到结果。
import assert from 'node:assert/strict';
import test from 'node:test';
import { mixerRequests } from './requests.ts';

const envelope = {
  rate: 20,
  channels: [
    { id: null, peaks: [0.5, 0.8] },
    { id: 'a', peaks: [0, 0] },
  ],
};
const master = { id: null, label: '主输出', inactive: '' };

test('读取合成电平不会导出，重复点击只创建一次手动导出，返回 false 表示取消', async () => {
  const task = Promise.withResolvers();
  const saved = [];
  const states = [];
  const session = mixerRequests(
    async () => envelope,
    (id) => {
      saved.push(id);
      return task.promise;
    },
    (state) => states.push(state)
  );
  await session.run();
  assert.deepEqual(saved, []);
  await session.run({ ...master, id: 'a' });
  await session.run({ ...master, inactive: '已静音' });
  assert.deepEqual(saved, []);
  const pending = session.run(master);
  await session.run(master);
  await session.run();
  assert.deepEqual(saved, [null]);
  task.resolve(false);
  await pending;
  assert.match(states.at(-1).message, /取消/);
  assert.equal(states.at(-1).meters.get(null).signal, true);
});

test('工程变化中止旧测量，晚到的高峰值不能覆盖新工程的静音结果', async () => {
  const old = Promise.withResolvers();
  const states = [];
  let signal;
  const first = mixerRequests(
    (value) => {
      signal = value;
      return old.promise;
    },
    assert.fail,
    (state) => states.push(state)
  );
  const pending = first.run();
  first.dispose();
  assert.equal(signal.aborted, true);
  const second = mixerRequests(
    async () => ({ rate: 20, channels: [{ id: null, peaks: [0, 0] }] }),
    assert.fail,
    (state) => states.push(state)
  );
  await second.run();
  const count = states.length;
  old.resolve(envelope);
  await pending;
  assert.equal(states.length, count);
  assert.equal(states.at(-1).meters.get(null).signal, false);
});

test('取消发送中止信号，到旧任务结束前不允许重入，迟到的成功回执不报已导出', async () => {
  let calls = 0;
  let signal;
  const task = Promise.withResolvers();
  const states = [];
  const session = mixerRequests(
    async () => envelope,
    (_, request) => {
      calls++;
      signal = request;
      return task.promise;
    },
    (state) => states.push(state)
  );
  await session.run();
  const pending = session.run(master);
  session.cancel();
  assert.equal(signal.aborted, true);
  await session.run(master);
  assert.equal(calls, 1);
  task.resolve(true);
  await pending;
  assert.match(states.at(-1).message, /取消/);
  await session.run(master);
  assert.equal(calls, 2);
  assert.match(states.at(-1).message, /已导出/);
});
