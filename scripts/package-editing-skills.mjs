// 校验并打包公开的剪辑 Skill，生成包含原始 ZIP 摘要的发布索引。
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { chmod, copyFile, mkdir, mkdtemp, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildEditingSkills } from './build-editing-skills.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const skillsDirectory = path.join(repositoryRoot, 'skills');
const packageCatalogPath = path.join(skillsDirectory, 'packages.json');
const capabilitiesPath = path.join(repositoryRoot, 'contracts/mcp/v1/examples.json');

function parseOutputDirectory(args) {
  const outputIndex = args.indexOf('--output');
  if (outputIndex === -1 || !args[outputIndex + 1] || args.length !== outputIndex + 2) {
    throw new Error('用法：node scripts/package-editing-skills.mjs --output <目录>');
  }
  return path.resolve(args[outputIndex + 1]);
}

function assertValidPackage(skillPackage, availableVersions, backgroundTools) {
  if (!/^[a-z][a-z0-9-]*$/.test(skillPackage.name)) throw new Error(`无效 Skill 名称：${skillPackage.name}`);
  if (!/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/.test(skillPackage.version)) {
    throw new Error(`无效 Skill 版本：${skillPackage.name}@${skillPackage.version}`);
  }

  const packageDirectory = path.join(skillsDirectory, skillPackage.name);
  const metadata = JSON.parse(readFileSync(path.join(packageDirectory, 'package.json'), 'utf8'));
  if (metadata.name !== skillPackage.name || metadata.version !== skillPackage.version) {
    throw new Error(`Skill 包元信息与目录清单不一致：${skillPackage.name}`);
  }

  const skillText = readFileSync(path.join(packageDirectory, 'SKILL.md'), 'utf8');
  if (!skillText.startsWith('---\n') || !skillText.includes(`name: ${skillPackage.name}\n`)) {
    throw new Error(`Skill 文件头与目录名称不一致：${skillPackage.name}`);
  }

  const dependencies = JSON.parse(
    readFileSync(path.join(packageDirectory, 'references/capabilities.json'), 'utf8')
  );
  if (
    dependencies.schemaVersion !== 1 ||
    !Array.isArray(dependencies.required) ||
    !Array.isArray(dependencies.optional)
  ) {
    throw new Error(`Skill 能力依赖格式无效：${skillPackage.name}`);
  }
  if (typeof dependencies.fallback !== 'string' || !dependencies.fallback.trim()) {
    throw new Error(`Skill 缺少能力降级说明：${skillPackage.name}`);
  }
  const allDependencies = [...dependencies.required, ...dependencies.optional];
  if (
    !dependencies.required.includes('get_capabilities@1') ||
    !dependencies.required.includes('get_edit_context@1')
  ) {
    throw new Error(`Skill 未声明连接与快照必需工具：${skillPackage.name}`);
  }
  if (new Set(allDependencies).size !== allDependencies.length) {
    throw new Error(`Skill 的 required 与 optional 有重复项：${skillPackage.name}`);
  }
  for (const dependency of allDependencies) {
    if (!availableVersions.has(dependency))
      throw new Error(`Skill 引用了未定义的 MCP 工具版本：${skillPackage.name} ${dependency}`);
  }
  const profile = JSON.parse(readFileSync(path.join(packageDirectory, 'references/headless.json'), 'utf8'));
  if (
    profile.contractVersion !== 'headless/v1' ||
    !Array.isArray(profile.required) ||
    !Array.isArray(profile.optional) ||
    !profile.required.includes('get_capabilities') ||
    !profile.required.includes('get_connection_status') ||
    !profile.optional.includes('open_in_desktop')
  )
    throw Error(`无界面能力声明不完整：${skillPackage.name}`);
  const actions = [...profile.required, ...profile.optional];
  if (new Set(actions).size !== actions.length || actions.some((name) => !backgroundTools.has(name))) {
    throw Error(`无界面工具名称重复或不存在：${skillPackage.name}`);
  }
}

async function main() {
  const outputDirectory = parseOutputDirectory(process.argv.slice(2));
  const packageCatalog = JSON.parse(await readFile(packageCatalogPath, 'utf8'));
  const mcpExamples = JSON.parse(await readFile(capabilitiesPath, 'utf8'));
  const backgroundTools = new Set(
    JSON.parse(await readFile(path.join(repositoryRoot, 'contracts/mcp/headless/v1/tools.json'), 'utf8')).map(
      (tool) => tool.name
    )
  );
  const availableVersions = new Set(
    mcpExamples.outputs.get_capabilities[0].actions.map((action) => `${action.name}@${action.version}`)
  );
  if (
    packageCatalog.schemaVersion !== 1 ||
    !Array.isArray(packageCatalog.packages) ||
    !packageCatalog.packages.length
  ) {
    throw new Error('剪辑 Skill 包目录格式无效');
  }
  await buildEditingSkills(repositoryRoot, { check: true });

  await mkdir(outputDirectory, { recursive: true });
  const publishedPackages = [];
  for (const skillPackage of packageCatalog.packages) {
    assertValidPackage(skillPackage, availableVersions, backgroundTools);
    const archiveName = `${skillPackage.name}-${skillPackage.version}.zip`;
    const archivePath = path.join(outputDirectory, archiveName);
    await rm(archivePath, { force: true });
    const licenseEntry = `${skillPackage.name}/LICENSE`;
    const archiveEntries = [
      licenseEntry,
      `${skillPackage.name}/SKILL.md`,
      `${skillPackage.name}/package.json`,
      `${skillPackage.name}/references/capabilities.json`,
      `${skillPackage.name}/references/headless.json`,
    ];
    if (existsSync(path.join(skillsDirectory, skillPackage.name, 'references/rules.md'))) {
      archiveEntries.push(`${skillPackage.name}/references/rules.md`);
    }
    const staging = await mkdtemp(path.join(tmpdir(), 'editing-skill-'));
    try {
      await mkdir(path.join(staging, skillPackage.name, 'references'), { recursive: true });
      for (const entry of archiveEntries) {
        const destination = path.join(staging, entry);
        const source =
          entry === licenseEntry ? path.join(repositoryRoot, 'LICENSE') : path.join(skillsDirectory, entry);
        await copyFile(source, destination);
        await chmod(destination, 0o644);
        await utimes(destination, 946684800, 946684800);
      }
      execFileSync('zip', ['-X', '-0', '-q', archivePath, ...archiveEntries], {
        cwd: staging,
        stdio: 'pipe',
        env: { PATH: process.env.PATH, TZ: 'UTC' },
      });
    } finally {
      await rm(staging, { recursive: true, force: true });
    }
    const archive = await readFile(archivePath);
    publishedPackages.push({
      name: skillPackage.name,
      version: skillPackage.version,
      file: archiveName,
      sha256: createHash('sha256').update(archive).digest('hex'),
    });
  }

  const index = { schemaVersion: 1, packages: publishedPackages };
  await writeFile(path.join(outputDirectory, 'index.json'), `${JSON.stringify(index, null, 2)}\n`);
  process.stdout.write(`已打包 ${publishedPackages.length} 份剪辑 Skill：${outputDirectory}\n`);
}

await main();
