// 仅向当前口播服务核对登录账号，原生端通过标准输入传入会话。
import { readFileSync } from 'node:fs';

const { base, token } = JSON.parse(readFileSync(0, 'utf8'));
const response = await fetch(base + '/api/v1/auth/me', {
  redirect: 'error',
  headers: { Authorization: 'Bearer ' + token },
  signal: AbortSignal.timeout(15000),
});
if (!response.ok) process.exit(1);
const id = (await response.json())?.user?.id;
if (typeof id !== 'string' || !id.trim() || id.length > 200) process.exit(1);
process.stdout.write(JSON.stringify(id));
