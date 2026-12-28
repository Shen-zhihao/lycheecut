import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const files = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root }).toString('utf8').split('\0').filter(Boolean);
const selected = [...new Set(files)].filter(name => /^(server\/|packages\/|contracts\/|deploy\/|package\.json$|pnpm-(lock|workspace)\.yaml$|\.dockerignore$)/.test(name));
if (!selected.length || selected.some(name => name.includes('\n') || name.startsWith('-') || /(^|\/)node_modules\//.test(name) || /^(runtime|dev|releases)\//.test(name) || /(^|\/)\.env(?!\.example$)/.test(name) || name === 'deploy/models.json')) throw new Error('Server source archive contains unexpected paths');
const out = path.join(root, 'runtime', 'deployment');
fs.mkdirSync(out, { recursive: true });
fs.writeFileSync(path.join(out, 'source-files.txt'), selected.join('\n') + '\n');
execFileSync('tar', ['-czf', path.join(out, 'server-source.tar.gz'), '-T', path.join(out, 'source-files.txt')], { cwd: root, stdio: 'inherit' });
console.log(`已整理 ${selected.length} 个服务端源码文件；真实配置通过独立步骤同步。`);
