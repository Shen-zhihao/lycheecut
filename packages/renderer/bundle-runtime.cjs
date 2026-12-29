'use strict';

// The desktop release supplies this manifest. Development and server jobs retain
// their existing tool configuration when no manifest is supplied.
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
}

async function sha256(file) {
  const hash = crypto.createHash('sha256');
  for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
  return hash.digest('hex');
}

function canonicalPath(file, platform = process.platform) {
  const resolved = fs.realpathSync(file);
  if (platform !== 'win32') return resolved;
  return resolved.startsWith('\\\\?\\UNC\\')
    ? '\\\\' + resolved.slice(8)
    : resolved.startsWith('\\\\?\\')
      ? resolved.slice(4)
      : resolved;
}
function samePath(left, right) {
  const a = canonicalPath(left),
    b = canonicalPath(right);
  // NTFS may preserve caller casing and the extended namespace. File identity
  // keeps comparison strict even in directories with case sensitivity enabled.
  const sa = fs.statSync(a, { bigint: true }),
    sb = fs.statSync(b, { bigint: true });
  return sa.ino !== 0n && sb.ino !== 0n ? sa.dev === sb.dev && sa.ino === sb.ino : a === b;
}

function containedFile(root, relative, label) {
  if (typeof relative !== 'string' || !relative || path.isAbsolute(relative))
    throw new Error(`Invalid bundled ${label} path`);
  const file = canonicalPath(path.resolve(root, relative));
  const rel = path.relative(root, file);
  if (
    !rel ||
    rel === '..' ||
    rel.startsWith('..' + path.sep) ||
    path.isAbsolute(rel) ||
    !fs.statSync(file).isFile()
  )
    throw new Error(`Bundled ${label} is outside the resource directory`);
  return file;
}

async function checkedArtifact(root, files, relative, expectedHash, label) {
  if (typeof expectedHash !== 'string' || !/^[a-f0-9]{64}$/.test(expectedHash))
    throw new Error(`Missing bundled ${label} checksum`);
  const entry = files.find((item) => item.path === relative);
  if (!entry || entry.sha256 !== expectedHash) throw new Error(`Bundled ${label} manifest mismatch`);
  const file = containedFile(root, relative, label);
  if ((await sha256(file)) !== expectedHash)
    throw new Error(`Bundled ${label} checksum mismatch; reinstall the application`);
  return file;
}

async function loadBundledRuntime({ ffmpeg, ffprobe }) {
  const manifestFile = process.env.LIKEAI_RESOURCE_MANIFEST;
  if (!manifestFile) return null;
  const manifestPath = canonicalPath(manifestFile);
  const root = canonicalPath(path.dirname(manifestPath));
  const manifest = readJson(manifestPath);
  if (
    ![2, 3].includes(manifest.schema_version) ||
    !Array.isArray(manifest.files) ||
    !Array.isArray(manifest.browsers)
  )
    throw new Error('Unsupported desktop resource manifest; reinstall the application');
  if (
    manifest.platform !== process.platform ||
    manifest.arch !== process.arch ||
    manifest.node !== process.versions.node
  )
    throw new Error('Desktop runtime platform or Node version does not match the resource manifest');
  if (manifest.schema_version === 3) {
    const node = manifest.node_runtime;
    if (
      !node ||
      node.version !== manifest.node ||
      node.path !== `bin/node${process.platform === 'win32' ? '.exe' : ''}` ||
      !['installer', 'bundled'].includes(node.delivery) ||
      !/^[a-f0-9]{64}$/.test(node.sha256)
    )
      throw new Error('Desktop Node runtime identity is missing or invalid');
    const executable = containedFile(root, node.path, 'Node');
    if (
      !samePath(process.execPath, executable) ||
      fs.statSync(executable).size !== node.bytes ||
      (await sha256(executable)) !== node.sha256
    )
      throw new Error('视频运行组件校验失败，请使用最新安装包修复。');
  }
  if (!samePath(__dirname, path.join(root, 'packages/renderer')))
    throw new Error('Renderer and resource manifest belong to different installations');

  const playwright = require('playwright/package.json').version;
  const corePackage = require.resolve('playwright-core/package.json');
  if (
    manifest.playwright !== playwright ||
    readJson(corePackage).version !== playwright ||
    readJson(path.join(__dirname, 'package.json')).dependencies.playwright !== playwright
  )
    throw new Error('Bundled Playwright version does not match the resource manifest');
  const descriptor = readJson(path.join(path.dirname(corePackage), 'browsers.json')).browsers.find(
    (item) => item.name === 'chromium-headless-shell'
  );
  const engine = manifest.render_engine;
  const listed = manifest.browsers.find((item) => item.name === 'chromium-headless-shell');
  if (
    !descriptor ||
    !engine ||
    !listed ||
    engine.name !== descriptor.name ||
    String(engine.revision) !== String(descriptor.revision) ||
    engine.browserVersion !== descriptor.browserVersion ||
    String(listed.revision) !== String(engine.revision) ||
    listed.browserVersion !== engine.browserVersion
  )
    throw new Error('Bundled browser is not the Headless Shell paired with this Playwright version');
  const optional = engine.delivery === 'on-demand' && process.platform === 'darwin';
  if (
    typeof engine.executable !== 'string' ||
    (!optional && !engine.executable.startsWith(`browsers/chromium_headless_shell-${engine.revision}/`))
  )
    throw new Error('Bundled browser path does not match its revision');
  const executable = optional
    ? require('./components.cjs').browserExecutable(manifest)
    : await checkedArtifact(root, manifest.files, engine.executable, engine.sha256, 'Headless Shell');
  if (process.env.LIKEAI_CHROMIUM_EXECUTABLE && !samePath(process.env.LIKEAI_CHROMIUM_EXECUTABLE, executable))
    throw new Error('A desktop release cannot override its bundled rendering browser');
  if (
    typeof manifest.render_content_sha256 !== 'string' ||
    !/^[a-f0-9]{64}$/.test(manifest.render_content_sha256)
  )
    throw new Error('Missing rendering content identity in the resource manifest');

  const tools = {};
  for (const [name, actual] of Object.entries({ ffmpeg, ffprobe })) {
    const tool = manifest.tools?.[name];
    if (!tool || typeof tool.version !== 'string' || !tool.version.startsWith(`${name} version `))
      throw new Error(`Missing bundled ${name} version`);
    const file = await checkedArtifact(root, manifest.files, tool.path, tool.sha256, name);
    if (typeof actual !== 'string' || !path.isAbsolute(actual) || !samePath(actual, file))
      throw new Error(`A desktop release must use its bundled ${name}`);
    tools[name] = { ...tool, executable: file };
  }

  return {
    executable,
    browserVersion: engine.browserVersion,
    tools,
    summary: {
      playwright,
      browser: { ...engine, executable },
      tools,
      contentSha256: manifest.render_content_sha256,
      manifestSha256: await sha256(manifestPath),
    },
  };
}

module.exports = { loadBundledRuntime, canonicalPath, samePath };
