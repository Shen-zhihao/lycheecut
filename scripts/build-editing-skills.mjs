// 从唯一公共规则主稿生成规则包和随 Skill 副本，--check 只校验不写文件。
import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const rulePackages = [
  {
    name: 'drama-trailer-montage-rules',
    skill: 'drama-trailer-montage',
    source: 'docs/智能剪辑/技能规则/drama-trailer-montage.md',
    directory: 'skills/rule-packages/drama-trailer-montage',
    copies: ['skills/drama-trailer-montage/references/rules.md'],
  },
];

function assertRuleBytes(bytes, source) {
  if (!bytes.length) throw new Error(`规则主稿为空：${source}`);
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) throw new Error(`规则主稿不能包含 BOM：${source}`);
  if (bytes.includes(0x0d)) throw new Error(`规则主稿必须使用 LF：${source}`);
  let text;
  try {
    text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    throw new Error(`规则主稿不是有效 UTF-8：${source}`);
  }
  if (!text.endsWith('\n') || text.endsWith('\n\n')) throw new Error(`规则主稿必须以单个换行结尾：${source}`);
  if (!text.trim()) throw new Error(`规则主稿不能只有空白：${source}`);
}

async function expectedArtifacts(root) {
  const artifacts = [];
  for (const definition of rulePackages) {
    const sourcePath = path.join(root, definition.source);
    const bytes = await readFile(sourcePath);
    assertRuleBytes(bytes, definition.source);
    const metadata = JSON.parse(await readFile(path.join(root, definition.directory, 'package.json'), 'utf8'));
    if (metadata.name !== definition.name) throw new Error(`规则包名称不一致：${definition.name}`);
    if (typeof metadata.version !== 'string' || !/^\d+\.\d+\.\d+$/.test(metadata.version)) {
      throw new Error(`规则包版本无效：${definition.name}`);
    }
    const manifest = {
      schemaVersion: 1,
      name: definition.name,
      skill: definition.skill,
      version: metadata.version,
      file: 'rules.md',
      mediaType: 'text/markdown; charset=utf-8',
      bytes: bytes.length,
      sha256: createHash('sha256').update(bytes).digest('hex'),
    };
    artifacts.push({ file: path.join(root, definition.directory, 'rules.md'), bytes, definition });
    artifacts.push({
      file: path.join(root, definition.directory, 'manifest.json'),
      bytes: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`),
      definition,
    });
    for (const copy of definition.copies) artifacts.push({ file: path.join(root, copy), bytes, definition });
  }
  return artifacts;
}

export async function buildEditingSkills(root = repositoryRoot, { check = false } = {}) {
  const artifacts = await expectedArtifacts(root);
  const changed = [];
  for (const artifact of artifacts) {
    let current;
    try {
      current = await readFile(artifact.file);
    } catch (error) {
      if (error?.code !== 'ENOENT') throw error;
    }
    if (current?.equals(artifact.bytes)) continue;
    changed.push(path.relative(root, artifact.file).split(path.sep).join('/'));
    if (check) continue;
    await mkdir(path.dirname(artifact.file), { recursive: true });
    await writeFile(artifact.file, artifact.bytes);
  }
  if (check && changed.length) throw new Error(`公共规则生成物与主稿不一致：${changed.join('、')}`);
  return { changed, artifacts: artifacts.map(artifact => path.relative(root, artifact.file).split(path.sep).join('/')) };
}

async function main() {
  const args = process.argv.slice(2);
  if (args.length > 1 || args.length === 1 && args[0] !== '--check') {
    throw new Error('用法：node scripts/build-editing-skills.mjs [--check]');
  }
  const check = args[0] === '--check';
  const result = await buildEditingSkills(repositoryRoot, { check });
  if (check) {
    process.stdout.write(`公共规则生成物一致：${result.artifacts.length} 个文件\n`);
  } else {
    process.stdout.write(result.changed.length
      ? `已生成 ${result.changed.length} 个公共规则文件\n`
      : '公共规则生成物已是最新\n');
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    await main();
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
