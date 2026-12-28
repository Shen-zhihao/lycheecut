// 独立版只管理自己安装的无界面服务与技能链接，不迁移其他应用的配置和回执。
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import {
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  readlinkSync,
  renameSync,
  symlinkSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const [action, command, executable = 'codex'] = process.argv.slice(2);
const server = 'lycheecut-headless';
const args = ['--stdio', '--headless'];
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skills = path.join(os.homedir(), '.agents', 'skills');
const config = process.env.CODEX_HOME || path.join(os.homedir(), '.codex');
const record = path.join(config, server + '.install.json');
const managed = new Map([
  ['fineCut', 'talking-fine-cut'],
  ['review', 'video-review'],
  ['drama', 'drama-trailer-montage'],
]);
const commonSkillFiles = [
  'SKILL.md',
  'package.json',
  'references/capabilities.json',
  'references/headless.json',
];

function skillFiles(name) {
  return name === 'drama-trailer-montage' ? [...commonSkillFiles, 'references/rules.md'] : commonSkillFiles;
}

function cli(...parameters) {
  return execFileSync(executable, ['mcp', ...parameters], {
    cwd: os.homedir(),
    encoding: 'utf8',
    timeout: 10000,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function ownership() {
  const file = lstatSync(record, { throwIfNoEntry: false });
  if (!file) return { version: 1, server: null, links: {} };
  if (!file.isFile()) throw Error('请检查集成记录。');
  const value = JSON.parse(readFileSync(record, 'utf8'));
  if (
    value?.version !== 1 ||
    !value.links ||
    typeof value.links !== 'object' ||
    Array.isArray(value.links) ||
    (value.server !== null && typeof value.server !== 'string')
  )
    throw Error('请检查集成记录。');
  return value;
}

function saveOwnership(value) {
  if (!value.server && !Object.keys(value.links).length) {
    if (existsSync(record)) unlinkSync(record);
    return;
  }
  const temporary = record + '.' + randomUUID();
  writeFileSync(temporary, JSON.stringify(value), { mode: 0o600, flag: 'wx' });
  try {
    renameSync(temporary, record);
  } finally {
    if (existsSync(temporary)) unlinkSync(temporary);
  }
}

function serverStatus(receipt) {
  const entries = JSON.parse(cli('list', '--json'));
  if (!Array.isArray(entries)) throw Error('无法读取本机 MCP 配置。');
  const entry = entries.find((item) => item.name === server);
  if (!entry) return { state: 'absent' };
  const digest = createHash('sha256').update(JSON.stringify(entry)).digest('hex');
  const same =
    entry.transport?.type === 'stdio' &&
    entry.transport.command === command &&
    JSON.stringify(entry.transport.args) === JSON.stringify(args);
  const owned = same && receipt.server === digest;
  return { state: owned ? 'managed' : 'existing', digest, same };
}

function identity(file) {
  return [file.dev, file.ino, file.birthtimeNs].join('/');
}

function skillStatus({ key, target, source }, receipt) {
  const file = lstatSync(target, { throwIfNoEntry: false, bigint: true });
  if (!file) return 'absent';
  return file.isSymbolicLink() && receipt.links[key] === identity(file) && readlinkSync(target) === source
    ? 'managed'
    : 'existing';
}

function integrate() {
  if (
    process.platform !== 'darwin' ||
    !['status', 'install', 'uninstall'].includes(action) ||
    !command ||
    !path.isAbsolute(command)
  )
    throw Error('无效的集成请求。');
  const items = [...managed].map(([key, name]) => ({
    key,
    name,
    source: path.join(root, 'skills', name),
    target: path.join(skills, name),
  }));
  const receipt = ownership();
  const status = serverStatus(receipt);
  const states = () => Object.fromEntries(items.map((item) => [item.key, skillStatus(item, receipt)]));
  if (action === 'install') {
    if (
      !lstatSync(command).isFile() ||
      items.some((item) => skillFiles(item.name).some((file) => !existsSync(path.join(item.source, file))))
    ) {
      throw Error('本机剪辑组件不完整。');
    }
    if (status.state === 'existing' && !status.same) {
      return { server: 'existing', ...states() };
    }
    mkdirSync(skills, { recursive: true });
    if (status.state === 'absent') {
      cli('add', server, '--', command, ...args);
      const added = serverStatus(receipt);
      if (!added.same) throw Error('请核对 MCP 配置。');
      receipt.server = added.digest;
      saveOwnership(receipt);
    }
    for (const item of items) {
      if (skillStatus(item, receipt) !== 'absent') continue;
      symlinkSync(item.source, item.target, 'dir');
      receipt.links[item.key] = identity(lstatSync(item.target, { bigint: true }));
      saveOwnership(receipt);
    }
  }
  if (action === 'uninstall') {
    if (status.state === 'managed') {
      cli('remove', server);
      if (serverStatus(receipt).state !== 'absent') throw Error('请核对 MCP 配置。');
    }
    // 用户已替换或移除的配置同样解除登记，后续即使配置内容相同也不能据旧摘要接管。
    receipt.server = null;
    for (const item of items) {
      if (skillStatus(item, receipt) === 'managed') {
        unlinkSync(item.target);
      }
      delete receipt.links[item.key];
    }
    saveOwnership(receipt);
  }
  return {
    server: action === 'status' ? status.state : serverStatus(receipt).state,
    ...states(),
  };
}

try {
  process.stdout.write(JSON.stringify(integrate()));
} catch {
  process.stderr.write('剪辑集成未完成，请检查 Codex CLI、现有配置及目录权限。\n');
  process.exitCode = 1;
}
