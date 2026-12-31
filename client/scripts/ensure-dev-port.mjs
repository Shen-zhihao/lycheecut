import { execFileSync } from 'node:child_process';

const port = process.env.LYCHEECUT_DEV_PORT ?? '1420';
const workspace = process.cwd();

function processIdsOnPort() {
  try {
    return execFileSync('lsof', ['-t', '-nP', `-iTCP:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .split(/\s+/)
      .filter(Boolean)
      .map(Number)
      .filter(Number.isInteger);
  } catch {
    return [];
  }
}

function commandForProcess(processId) {
  try {
    return execFileSync('ps', ['-p', String(processId), '-o', 'command='], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '';
  }
}

const processIds = processIdsOnPort();
if (processIds.length === 0) process.exit(0);

const processes = processIds.map((processId) => ({ processId, command: commandForProcess(processId) }));
const unrelated = processes.filter(
  ({ command }) => !command.includes('vite') || (!command.includes(workspace) && !command.includes(`127.0.0.1:${port}`))
);

if (unrelated.length > 0) {
  const detail = unrelated.map(({ processId, command }) => `${processId} ${command || '未知进程'}`).join('\n');
  console.error(`端口 ${port} 已被其他进程占用，未自动结束：\n${detail}`);
  process.exit(1);
}

for (const { processId } of processes) {
  try {
    process.kill(processId, 'SIGTERM');
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
}

const deadline = Date.now() + 1500;
while (Date.now() < deadline && processIdsOnPort().length > 0) {
  await new Promise((resolve) => setTimeout(resolve, 100));
}

const remaining = processIdsOnPort();
for (const processId of remaining) {
  if (!processes.some((item) => item.processId === processId)) continue;
  try {
    process.kill(processId, 'SIGKILL');
  } catch (error) {
    if (error?.code !== 'ESRCH') throw error;
  }
}

console.log(`已释放项目开发端口 ${port}。`);
