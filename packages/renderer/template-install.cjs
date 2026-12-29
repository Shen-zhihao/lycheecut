const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { loadManifest } = require('./catalog.cjs');
const digest = (b) => crypto.createHash('sha256').update(b).digest('hex');
// 只为内置模板恢复原路径，保证已有工程的包摘要、同步包和缓存校验规则不变。
const sharedFonts = new Map([
  ['pip-lineart', ['NotoSansSC-Variable.ttf']],
  ['talking-card', ['NotoSansSC-Variable.ttf', 'NotoSansMonoCJKsc-Variable.ttf']],
]);

const { fontFile } = require('./components.cjs');
function withFonts(files, id) {
  if (id !== 'talking-card' || !process.env.LYCHEECUT_COMPONENT_DIR) return files;
  for (const name of ['NotoSansMonoCJKsc-Variable.ttf', 'NotoColorEmoji.ttf']) {
    const relative = 'assets/fonts/' + name;
    if (!files.some((file) => file.path === relative)) {
      const data = fs.readFileSync(fontFile(name));
      files.push({ path: relative, data, sha256: digest(data), external: true });
    }
  }
  return files;
}
function allowed(name) {
  if (
    typeof name !== 'string' ||
    /[\\:\0]/.test(name) ||
    name.split('/').some((p) => !p || p.startsWith('.'))
  )
    return false;
  return (
    ['manifest.json', 'params.schema.json', 'template.js', 'template.css', 'icons.js'].includes(name) ||
    /^assets\/.+\.(js|css|json|ttf|otf|woff2?|txt|svg|png|jpe?g|webp)$/i.test(name)
  );
}
function packageHash(files) {
  const hash = crypto.createHash('sha256');
  for (const f of [...files].sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0)))
    hash.update(f.path).update('\0').update(f.sha256);
  return hash.digest('hex');
}
function filesAt(dir, prefix = '') {
  return fs
    .readdirSync(path.join(dir, prefix), { withFileTypes: true })
    .flatMap((e) => {
      const name = prefix + e.name;
      if (e.isSymbolicLink()) throw Error('模板路径不能包含链接');
      if (e.isDirectory()) return filesAt(dir, name + '/');
      return allowed(name) ? [{ path: name, data: fs.readFileSync(path.join(dir, name)) }] : [];
    })
    .map((f) => ({ ...f, sha256: f.sha256 || digest(f.data) }));
}
function validateBundle(bundle) {
  if (
    !/^[a-z][a-z0-9-]{1,63}$/.test(bundle.id) ||
    !/^[a-f0-9]{64}$/.test(bundle.hash) ||
    !Array.isArray(bundle.files) ||
    bundle.files.length > 512
  )
    throw Error('模板包标识或数量无效');
  const names = new Set();
  let size = 0;
  const files = bundle.files.map((f) => {
    if (!allowed(f.path) || names.has(f.path) || typeof f.data !== 'string')
      throw Error('模板包包含不允许的文件');
    names.add(f.path);
    const data = Buffer.from(f.data, 'base64');
    size += data.length;
    if (size > 100 * 1024 * 1024 || digest(data) !== f.sha256) throw Error('模板文件摘要或大小无效');
    return { ...f, data };
  });
  if (packageHash(files) !== bundle.hash) throw Error('模板包版本校验失败');
  const manifest = JSON.parse(files.find((f) => f.path === 'manifest.json')?.data.toString('utf8') || 'null');
  if (
    manifest?.id !== bundle.id ||
    ['ai', 'ai_guide', 'system_prompt', 'private_guide'].some((k) => Object.hasOwn(manifest, k))
  )
    throw Error('模板公开清单无效');
  return files;
}
async function main() {
  const [mode, cache, id, wanted] = process.argv.slice(2);
  if (!path.isAbsolute(cache || '')) throw Error('模板缓存路径无效');
  let bundle;
  const external = new Set();
  if (mode === '--install') {
    const chunks = [];
    let size = 0;
    for await (const chunk of process.stdin) {
      size += chunk.length;
      if (size > 150 * 1024 * 1024) throw Error('模板包过大');
      chunks.push(chunk);
    }
    bundle = JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } else if (mode === '--resolve') {
    if (!/^[a-z][a-z0-9-]{1,63}$/.test(id) || (wanted && !/^[a-f0-9]{64}$/.test(wanted)))
      throw Error('模板版本无效');
    if (wanted) {
      const existing = path.join(cache, id, wanted);
      if (fs.existsSync(existing)) {
        if (packageHash(withFonts(filesAt(existing), id)) !== wanted)
          throw Error('本地模板资源损坏，请重新同步');
        return process.stdout.write(JSON.stringify({ directory: existing, hash: wanted }));
      }
    }
    const bundled = path.resolve(__dirname, '../templates');
    const archived = wanted && path.join(bundled, 'versions', id, wanted);
    const root = archived && fs.existsSync(archived) ? archived : path.join(bundled, id);
    const files = withFonts(filesAt(root), id);
    for (const item of files) if (item.external) external.add(item.path);
    if (root === path.join(bundled, id)) {
      for (const name of sharedFonts.get(id) || []) {
        const relative = 'assets/fonts/' + name;
        if (files.some((file) => file.path === relative)) continue;
        const data = fs.readFileSync(path.join(bundled, '_shared/fonts', name));
        files.push({ path: relative, data, sha256: digest(data) });
      }
    }
    const hash = packageHash(files);
    if (wanted && wanted !== hash) throw Error('本地缺少此模板版本，请登录后同步模板');
    bundle = { id, hash, files: files.map((f) => ({ ...f, data: f.data.toString('base64') })) };
  } else throw Error('模板命令无效');
  const files = validateBundle(bundle);
  const dest = path.join(cache, bundle.id, bundle.hash);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  if (!fs.existsSync(dest)) {
    const temp = fs.mkdtempSync(path.join(path.dirname(dest), 'staging-'));
    try {
      for (const f of files) {
        if (external.has(f.path)) continue;
        const file = path.join(temp, f.path);
        fs.mkdirSync(path.dirname(file), { recursive: true });
        fs.writeFileSync(file, f.data, { flag: 'wx' });
      }
      loadManifest(bundle.id, temp);
      fs.renameSync(temp, dest);
    } finally {
      fs.rmSync(temp, { recursive: true, force: true });
    }
  } else if (packageHash(mode === '--resolve' ? withFonts(filesAt(dest), id) : filesAt(dest)) !== bundle.hash)
    throw Error('已存在的模板资源损坏');
  process.stdout.write(JSON.stringify({ directory: dest, hash: bundle.hash }));
}
if (require.main === module)
  main().catch(() => {
    process.stderr.write('模板安装或版本校验失败，请检查模板包或重新同步。\n');
    process.exitCode = 1;
  });
module.exports = { sharedFonts, allowed, packageHash, filesAt, validateBundle };
