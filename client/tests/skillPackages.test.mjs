// 验证公开剪辑 Skill 包的工具依赖、版本目录和原始 ZIP 摘要。
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { lstat, mkdir, mkdtemp, readFile, readlink, rm, symlink, unlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { copyEditingSkills } from '../scripts/prepare-resources.mjs';

const repositoryRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const packageScript = path.join(repositoryRoot, 'scripts/package-editing-skills.mjs');
const server = 'lycheecut-headless';
const reviewTools = [
  'inspect_item',
  'inspect_caption_settings',
  'read_word_timings',
  'find_transcript',
  'get_candidate_summary',
  'review_video',
  'detect_scene_cuts',
  'get_operation_receipt',
];
const toolSets = {
  'talking-fine-cut': [
    ...reviewTools,
    'preview_splits',
    'request_local_media_import',
    'request_project_action',
  ],
  'video-review': reviewTools,
  'drama-trailer-montage': [...reviewTools, 'request_project_action'],
};

test('Mac 随包资源复制三份 Skill 和短剧规则副本', async () => {
  const staging = await mkdtemp(path.join(os.tmpdir(), 'lycheecut-mac-skills-'));
  try {
    copyEditingSkills(repositoryRoot, staging);
    for (const name of ['talking-fine-cut', 'video-review', 'drama-trailer-montage']) {
      for (const file of [
        'SKILL.md',
        'package.json',
        'references/capabilities.json',
        'references/headless.json',
      ]) {
        assert.deepEqual(
          await readFile(path.join(staging, 'skills', name, file)),
          await readFile(path.join(repositoryRoot, 'skills', name, file))
        );
      }
    }
    assert.deepEqual(
      await readFile(path.join(staging, 'skills/drama-trailer-montage/references/rules.md')),
      await readFile(path.join(repositoryRoot, 'docs/智能剪辑/技能规则/drama-trailer-montage.md'))
    );
    assert.equal(
      await readFile(path.join(staging, 'scripts/editingIntegration.mjs'), 'utf8'),
      await readFile(path.join(repositoryRoot, 'scripts/editingIntegration.mjs'), 'utf8')
    );
  } finally {
    await rm(staging, { recursive: true, force: true });
  }
});

test('短剧混剪只注册一份，后台声明仅使用对应契约中的工具', async () => {
  const catalog = JSON.parse(await readFile(path.join(repositoryRoot, 'skills/packages.json'), 'utf8'));
  const name = 'drama-trailer-montage';
  const registered = catalog.packages.filter((item) => item.name === name);
  assert.equal(registered.length, 1);
  const source = path.join(repositoryRoot, 'skills', name);
  assert.deepEqual(JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8')), registered[0]);
  const profile = JSON.parse(await readFile(path.join(source, 'references/headless.json'), 'utf8'));
  const tools = JSON.parse(
    await readFile(path.join(repositoryRoot, 'contracts/mcp/headless/v1/tools.json'), 'utf8')
  );
  const declared = [...profile.required, ...profile.optional];
  assert.deepEqual(profile.required, ['get_connection_status', 'get_capabilities']);
  assert.equal(declared.length, new Set(declared).size);
  for (const action of declared)
    assert.ok(
      tools.some((tool) => tool.name === action),
      action
    );
  for (const action of [
    'render_preview',
    'read_preview',
    'review_edit',
    'request_import_media',
    'list_sources',
    'inspect_source',
    'read_evidence',
    'preview_montage',
    'read_montage',
    'review_montage',
    'request_apply_edits',
    'request_save_project',
    'request_export',
    'verify_export',
  ]) {
    assert.ok(profile.optional.includes(action), action);
  }
});

test('剪辑 Skill ZIP 自带许可证、版本和能力依赖，发布索引记录原始包 SHA-256', async () => {
  const outputDirectory = await mkdtemp(path.join(os.tmpdir(), 'lycheecut-editing-skills-'));
  try {
    execFileSync(process.execPath, [packageScript, '--output', outputDirectory], {
      cwd: repositoryRoot,
      stdio: 'pipe',
    });

    const catalog = JSON.parse(await readFile(path.join(repositoryRoot, 'skills/packages.json'), 'utf8'));
    const tools = JSON.parse(
      await readFile(path.join(repositoryRoot, 'contracts/mcp/headless/v1/tools.json'), 'utf8')
    );
    const index = JSON.parse(await readFile(path.join(outputDirectory, 'index.json'), 'utf8'));
    assert.equal(index.schemaVersion, 1);
    assert.equal(index.packages.length, catalog.packages.length);
    const license = await readFile(path.join(repositoryRoot, 'LICENSE'));

    for (const sourcePackage of catalog.packages) {
      const published = index.packages.find((item) => item.name === sourcePackage.name);
      const archiveName = `${sourcePackage.name}-${sourcePackage.version}.zip`;
      assert.equal(published.version, sourcePackage.version);
      assert.equal(published.file, archiveName);

      const archivePath = path.join(outputDirectory, archiveName);
      const archive = await readFile(archivePath);
      assert.equal(createHash('sha256').update(archive).digest('hex'), published.sha256);

      const paths = execFileSync('unzip', ['-Z1', archivePath], { encoding: 'utf8' }).trim().split('\n');
      assert.ok(paths.includes(`${sourcePackage.name}/SKILL.md`));
      const packagedLicense = execFileSync('unzip', ['-p', archivePath, `${sourcePackage.name}/LICENSE`]);
      assert.deepEqual(packagedLicense, license);
      assert.ok(paths.includes(`${sourcePackage.name}/package.json`));
      assert.ok(paths.includes(`${sourcePackage.name}/references/capabilities.json`));
      assert.ok(paths.includes(`${sourcePackage.name}/references/headless.json`));
      if (sourcePackage.name === 'drama-trailer-montage') {
        assert.ok(paths.includes(`${sourcePackage.name}/references/rules.md`));
        const rules = execFileSync('unzip', ['-p', archivePath, `${sourcePackage.name}/references/rules.md`]);
        const manifest = JSON.parse(
          await readFile(
            path.join(repositoryRoot, 'skills/rule-packages/drama-trailer-montage/manifest.json'),
            'utf8'
          )
        );
        assert.equal(createHash('sha256').update(rules).digest('hex'), manifest.sha256);
      }

      const guide = execFileSync('unzip', ['-p', archivePath, `${sourcePackage.name}/SKILL.md`], {
        encoding: 'utf8',
      });
      if (['talking-fine-cut', 'video-review'].includes(sourcePackage.name)) {
        for (const step of ['--stdio --pair', '等待连接', '一次性配置', 'unavailable', 'awaiting_approval'])
          assert.ok(guide.includes(step), step);
      }
      for (const step of [
        server,
        '`lycheecut`',
        '--stdio --headless',
        '--stdio --pair',
        'headless/v1',
        'open_in_desktop',
        'get_project_operation',
        '禁止自动授权',
        '官方签名',
        'Codex',
        'sessionReset',
      ]) {
        assert.ok(guide.includes(step), step);
      }
      assert.doesNotMatch(guide, /likeai-talk|创作者平台|无界面模式没有 review_video/);
      const headless = JSON.parse(
        execFileSync('unzip', ['-p', archivePath, `${sourcePackage.name}/references/headless.json`], {
          encoding: 'utf8',
        })
      );
      assert.equal(headless.contractVersion, 'headless/v1');
      assert.ok(headless.optional.includes('open_in_desktop'));
      assert.deepEqual(headless.required, ['get_connection_status', 'get_capabilities']);
      const entries = [...headless.required, ...headless.optional];
      assert.equal(new Set(entries).size, entries.length);
      for (const name of entries)
        assert.ok(
          tools.some((tool) => tool.name === name),
          name
        );
      const background = guide.split('## 桌面模式')[0];
      for (const action of ['list_edit_workflows', ...toolSets[sourcePackage.name]]) {
        assert.ok(headless.optional.includes(action), sourcePackage.name + ' 缺少 ' + action);
        assert.ok(background.includes('`' + action + '`'), sourcePackage.name + ' 未说明 ' + action);
      }
      if (sourcePackage.name !== 'talking-fine-cut') {
        assert.ok(!headless.optional.includes('preview_splits'));
        assert.ok(!headless.optional.includes('request_local_media_import'));
      }
      if (sourcePackage.name === 'video-review')
        assert.ok(!headless.optional.includes('request_project_action'));
      const packageMetadata = JSON.parse(
        execFileSync('unzip', ['-p', archivePath, `${sourcePackage.name}/package.json`], { encoding: 'utf8' })
      );
      assert.deepEqual(packageMetadata, { name: sourcePackage.name, version: sourcePackage.version });
    }
  } finally {
    await rm(outputDirectory, { recursive: true, force: true });
  }
});

async function isolatedIntegration(context) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'lycheecut-editing-integration-'));
  context.after(() => rm(home, { recursive: true, force: true }));
  const config = path.join(home, 'codex-home');
  const temp = path.join(home, 'tmp');
  await Promise.all([mkdir(config), mkdir(temp)]);
  const settings = {
    cwd: home,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, HOME: home, CODEX_HOME: config, TMPDIR: temp },
  };
  const installer = path.join(repositoryRoot, 'scripts/editingIntegration.mjs');
  const run = (action) =>
    JSON.parse(execFileSync(process.execPath, [installer, action, process.execPath], settings));
  const skills = path.join(home, '.agents', 'skills');
  const add = (name, ...args) =>
    execFileSync('codex', ['mcp', 'add', name, '--', process.execPath, ...args], settings);
  const list = () =>
    JSON.parse(execFileSync('codex', ['mcp', 'list', '--json'], settings)).sort((a, b) =>
      a.name.localeCompare(b.name)
    );
  return {
    home,
    config,
    temp,
    skills,
    run,
    add,
    list,
    receiptPath: path.join(config, server + '.install.json'),
  };
}

test('隔离安装、重复安装和移除只影响独立版管理的 MCP 与技能', async (context) => {
  if (process.platform !== 'darwin') return context.skip('需要 Mac Codex CLI');
  const { skills, run, list, receiptPath } = await isolatedIntegration(context);
  const existing = path.join(skills, 'video-review');
  await mkdir(existing, { recursive: true });
  await writeFile(path.join(existing, 'SKILL.md'), 'user skill');
  assert.equal(run('status').server, 'absent');
  const installed = run('install');
  assert.deepEqual(installed, {
    server: 'managed',
    fineCut: 'managed',
    review: 'existing',
    drama: 'managed',
  });
  assert.deepEqual(run('install'), installed);
  assert.equal(
    await readlink(path.join(skills, 'talking-fine-cut')),
    path.join(repositoryRoot, 'skills', 'talking-fine-cut')
  );
  assert.equal(
    await readlink(path.join(skills, 'drama-trailer-montage')),
    path.join(repositoryRoot, 'skills', 'drama-trailer-montage')
  );
  const [entry] = list();
  assert.equal(entry.name, server);
  assert.equal(entry.transport.command, process.execPath);
  assert.deepEqual(entry.transport.args, ['--stdio', '--headless']);
  assert.equal(
    JSON.parse(await readFile(receiptPath, 'utf8')).server,
    createHash('sha256').update(JSON.stringify(entry)).digest('hex')
  );
  assert.deepEqual(run('uninstall'), {
    server: 'absent',
    fineCut: 'absent',
    review: 'existing',
    drama: 'absent',
  });
  assert.deepEqual(list(), []);
  await assert.rejects(lstat(receiptPath), { code: 'ENOENT' });
  assert.equal(await readFile(path.join(existing, 'SKILL.md'), 'utf8'), 'user skill');
  const userLink = path.join(skills, 'talking-fine-cut');
  const source = path.join(repositoryRoot, 'skills', 'talking-fine-cut');
  await symlink(source, userLink, 'dir');
  assert.equal(run('install').fineCut, 'existing');
  assert.equal(run('uninstall').fineCut, 'existing');
  assert.equal(await readlink(userLink), source);
  const existingDrama = path.join(skills, 'drama-trailer-montage');
  await mkdir(existingDrama, { recursive: true });
  await writeFile(path.join(existingDrama, 'SKILL.md'), '旧版短剧 Skill');
  assert.equal(run('install').drama, 'existing');
  assert.equal(run('uninstall').drama, 'existing');
  assert.equal(await readFile(path.join(existingDrama, 'SKILL.md'), 'utf8'), '旧版短剧 Skill');
});

test('旧应用两项服务、安装回执及其技能链接与独立版桌面配置和其他服务并存', async (context) => {
  if (process.platform !== 'darwin') return context.skip('需要 Mac Codex CLI');
  const { config, skills, run, add, list } = await isolatedIntegration(context);
  add('likeai-talk', '--stdio', '--pair');
  add('likeai-talk-headless', '--stdio', '--headless');
  add('lycheecut', '--stdio', '--pair');
  add('unrelated-tool', '--custom');
  const before = list();
  const legacy = before.find((entry) => entry.name === 'likeai-talk-headless');
  const record = path.join(config, 'likeai-talk-headless.install.json');
  const target = path.join(skills, 'talking-fine-cut');
  const source = path.join(repositoryRoot, 'skills', 'talking-fine-cut');
  await mkdir(skills, { recursive: true });
  await symlink(source, target, 'dir');
  const file = await lstat(target, { bigint: true });
  const receipt = JSON.stringify({
    version: 1,
    server: createHash('sha256').update(JSON.stringify(legacy)).digest('hex'),
    links: { fineCut: [file.dev, file.ino, file.birthtimeNs].join('/') },
  });
  await writeFile(record, receipt);
  assert.equal(run('status').server, 'absent');
  assert.deepEqual(run('install'), {
    server: 'managed',
    fineCut: 'existing',
    review: 'managed',
    drama: 'managed',
  });
  assert.deepEqual(
    list().filter((entry) => entry.name !== server),
    before
  );
  assert.equal(await readFile(record, 'utf8'), receipt);
  assert.deepEqual(run('uninstall'), {
    server: 'absent',
    fineCut: 'existing',
    review: 'absent',
    drama: 'absent',
  });
  assert.deepEqual(list(), before);
  assert.equal(await readFile(record, 'utf8'), receipt);
  assert.equal(await readlink(target), source);
});

for (const args of [['--custom'], ['--stdio', '--headless']]) {
  test('同名非托管服务不被接管或删除，参数为 ' + args.join(' '), async (context) => {
    if (process.platform !== 'darwin') return context.skip('需要 Mac Codex CLI');
    const { run, add, list } = await isolatedIntegration(context);
    add(server, ...args);
    const before = list();
    for (const action of ['status', 'install', 'uninstall']) {
      assert.equal(run(action).server, 'existing');
      assert.deepEqual(list(), before);
    }
  });
}

test('用户修改已安装的服务后，卸载不移除修改后的配置', async (context) => {
  if (process.platform !== 'darwin') return context.skip('需要 Mac Codex CLI');
  const { run, add, list, receiptPath } = await isolatedIntegration(context);
  assert.equal(run('install').server, 'managed');
  add(server, '--external');
  const changed = list();
  assert.equal(run('status').server, 'existing');
  assert.equal(run('uninstall').server, 'existing');
  assert.deepEqual(list(), changed);
  await assert.rejects(lstat(receiptPath), { code: 'ENOENT' });
  add(server, '--stdio', '--headless');
  assert.equal(run('status').server, 'existing');
});

test('Codex 探测按独立服务名区分契约，空工作区拒绝访问且不连接正式服务', async (context) => {
  if (process.platform !== 'darwin') return context.skip('仅 macOS 支持独立无界面模式');
  const { home, config, temp } = await isolatedIntegration(context);
  const bin = path.join(home, 'tools');
  await mkdir(bin);
  const binary = path.join(bin, 'sample');
  await writeFile(binary, 'fixture only');
  // 只在独立 PATH 中提供 JSON-RPC 录制端。该进程不执行编辑器，也不连接本机 Codex。
  const catalogs = {};
  for (const [name, contract] of [
    ['lycheecut', 'v1'],
    [server, 'headless/v1'],
  ]) {
    const tools = JSON.parse(
      await readFile(path.join(repositoryRoot, 'contracts/mcp', contract, 'tools.json'), 'utf8')
    );
    catalogs[name] = Object.fromEntries(tools.map((tool) => [tool.name, {}]));
  }
  await writeFile(
    path.join(bin, 'codex'),
    `#!${process.execPath}
const assert = require('node:assert/strict');
const fs = require('node:fs');
const tools = ${JSON.stringify(catalogs)};
assert.equal(process.argv[2],'app-server');
const config = fs.readFileSync('config.toml','utf8');
assert.ok(!config.includes('likeai-talk'));
for (const [name,mode] of [['lycheecut','--pair'],['lycheecut-headless','--headless']]) {
  const section = config.split('[mcp_servers.' + name + ']')[1].split('[mcp_servers.')[0];
  assert.ok(section.includes('args = ' + JSON.stringify(['--stdio',mode])));
}
require('node:readline').createInterface({input:process.stdin}).on('line', line => {
  const {id,method,params} = JSON.parse(line);
  if (method === 'initialized') return;
  let result = {};
  if (method === 'thread/start') result = { thread:{id:'offline'} };
  else if (method === 'mcpServerStatus/list') result = {data:[{name:params.serverName,tools:tools[params.serverName]}]};
  else if (method === 'mcpServer/tool/call') {
    const headless=params.server==='lycheecut-headless';
    if(params.tool==='get_connection_status') result={structuredContent:{status:'unavailable',...(headless?{reason:'workspace_unavailable'}:{})}};
    else {
      assert.equal(params.tool,headless?'list_projects':'get_edit_context');
      result={isError:true,content:[{text:JSON.stringify({code:headless?'workspace_unavailable':'permission_denied'})}]};
    }
  } else assert.equal(method,'initialize');
  console.log(JSON.stringify({id,result}));
});
`,
    { mode: 0o700 }
  );
  const report = execFileSync(
    process.execPath,
    [path.join(repositoryRoot, 'scripts/smoke-codex-mcp.mjs'), binary, '--both'],
    {
      cwd: home,
      encoding: 'utf8',
      timeout: 12000,
      env: { PATH: bin, HOME: home, CODEX_HOME: config, TMPDIR: temp },
    }
  );
  for (const [name, tools] of Object.entries(catalogs))
    assert.ok(report.includes(name + ' 已发现 ' + Object.keys(tools).length + ' 项工具'));
});

test('独立版只登记两份 Skill 的回执可以补装第三项并完整卸载', async (context) => {
  if (process.platform !== 'darwin') return context.skip('需要 Mac Codex CLI');
  const { skills, run, receiptPath } = await isolatedIntegration(context);
  assert.deepEqual(run('install'), {
    server: 'managed',
    fineCut: 'managed',
    review: 'managed',
    drama: 'managed',
  });
  const legacy = JSON.parse(await readFile(receiptPath, 'utf8'));
  delete legacy.links.drama;
  await writeFile(receiptPath, JSON.stringify(legacy));
  await unlink(path.join(skills, 'drama-trailer-montage'));
  assert.deepEqual(run('status'), {
    server: 'managed',
    fineCut: 'managed',
    review: 'managed',
    drama: 'absent',
  });
  assert.deepEqual(run('install'), {
    server: 'managed',
    fineCut: 'managed',
    review: 'managed',
    drama: 'managed',
  });
  assert.deepEqual(run('uninstall'), {
    server: 'absent',
    fineCut: 'absent',
    review: 'absent',
    drama: 'absent',
  });
});

test('剪辑 Skill 的能力依赖均引用 MCP 动作清单中的实际版本且 required 与 optional 不重叠', async () => {
  const catalog = JSON.parse(await readFile(path.join(repositoryRoot, 'skills/packages.json'), 'utf8'));
  const actions = JSON.parse(
    await readFile(path.join(repositoryRoot, 'contracts/mcp/v1/examples.json'), 'utf8')
  ).outputs.get_capabilities[0].actions;
  const availableVersions = new Set(actions.map((action) => `${action.name}@${action.version}`));

  for (const skillPackage of catalog.packages) {
    const dependencyPath = path.join(
      repositoryRoot,
      'skills',
      skillPackage.name,
      'references/capabilities.json'
    );
    const dependencies = JSON.parse(await readFile(dependencyPath, 'utf8'));
    assert.deepEqual(Object.keys(dependencies).sort(), ['fallback', 'optional', 'required', 'schemaVersion']);
    assert.equal(dependencies.schemaVersion, 1);
    assert.ok(dependencies.required.length > 0);
    assert.ok(dependencies.fallback.trim().length > 0);
    assert.equal(
      new Set([...dependencies.required, ...dependencies.optional]).size,
      dependencies.required.length + dependencies.optional.length
    );
    for (const dependency of [...dependencies.required, ...dependencies.optional]) {
      assert.ok(availableVersions.has(dependency), `${skillPackage.name}: ${dependency}`);
    }
  }
});
