/** Current-task-only loopback file server. No model APIs or generic filesystem mapping. */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.ttf': 'font/ttf',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif',
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.webm': 'video/webm',
  '.svg': 'image/svg+xml',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.aac': 'audio/aac',
  '.flac': 'audio/flac',
  '.ogg': 'audio/ogg',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.otf': 'font/otf',
};
function within(base, file) {
  const relative = path.relative(base, file);
  return (
    relative === '' ||
    (!relative.startsWith('..' + path.sep) && relative !== '..' && !path.isAbsolute(relative))
  );
}
async function startServer({
  jobDir = null,
  assets = {},
  params = null,
  templateId = 'pip-lineart',
  templateDirectory,
} = {}) {
  const token = crypto.randomBytes(24).toString('hex');
  const prefix = '/' + token + '/';
  const assetPaths = Object.fromEntries(
    Object.entries(assets).map(([id, asset]) => [
      id,
      fs.realpathSync(typeof asset === 'string' ? asset : asset.path),
    ])
  );
  const selected = require('./catalog.cjs').templateDirectory(templateId, templateDirectory);
  const fontRoute = 'templates/' + templateId + '/assets/fonts/';
  const sharedFonts = templateDirectory
    ? []
    : require('./template-install.cjs').sharedFonts.get(templateId) || [];
  const roots = {
    'runtime/': path.join(__dirname, 'runtime'),
    ['templates/' + templateId + '/']: selected,
    'templates/_shared/': path.resolve(__dirname, '../templates/_shared'),
  };
  if (jobDir) roots['frames/'] = fs.realpathSync(path.join(jobDir, 'frames'));
  const server = http.createServer(async (req, res) => {
    try {
      res.setHeader(
        'Content-Security-Policy',
        "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; media-src 'self' blob:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'"
      );
      if (!['GET', 'HEAD'].includes(req.method)) return res.writeHead(405).end();
      if (!/^127\.0\.0\.1(?::\d+)?$/.test(req.headers.host || '')) return res.writeHead(403).end();
      const address = new URL(req.url, 'http://127.0.0.1');
      const pathname = decodeURIComponent(address.pathname);
      if (!pathname.startsWith(prefix)) return res.writeHead(404).end();
      let name = pathname.slice(prefix.length);
      if (name.startsWith(fontRoute)) {
        const font = name.slice(fontRoute.length);
        if (sharedFonts.includes(font) && !fs.existsSync(path.join(selected, 'assets/fonts', font))) {
          name = 'templates/_shared/fonts/' + font;
        }
      }
      if (name.includes('\\') || name.split('/').some((part) => part === '..' || part.startsWith('.')))
        return res.writeHead(403).end();
      if (name === 'params.json' && params) return json(res, req, params);
      if (name === 'materials.json') {
        return json(res, req, {
          materials: Object.entries(assets)
            .filter(([id]) => id !== 'main')
            .map(([id, asset]) => ({
              slotId: id,
              kind: asset.kind || 'video',
              contentUrl: prefix + 'assets/' + id,
            })),
        });
      }
      let filename;
      let base;
      const fontName = name.startsWith('templates/_shared/fonts/')
        ? name.slice('templates/_shared/fonts/'.length)
        : templateId === 'talking-card' &&
            name.startsWith(fontRoute) &&
            !fs.existsSync(path.join(selected, name.slice(('templates/' + templateId + '/').length)))
          ? name.slice(fontRoute.length)
          : '';
      const optionalFont = require('./components.cjs').fontFile(fontName);
      if (optionalFont) {
        base = path.dirname(optionalFont);
        filename = optionalFont;
      } else if (name === 'preview.html') filename = path.join(__dirname, 'preview.html');
      else if (/^assets\/[a-z][a-z0-9_]{0,31}$/.test(name))
        filename = assetPaths[name.slice('assets/'.length)];
      else if (name === 'favicon.ico') return res.writeHead(204).end();
      else {
        const entry = Object.entries(roots).find(([route]) => name.startsWith(route));
        if (!entry) return res.writeHead(404).end();
        base = await fs.promises.realpath(entry[1]);
        filename = path.resolve(base, name.slice(entry[0].length));
        if (!within(base, filename)) return res.writeHead(403).end();
      }
      if (!filename) return res.writeHead(404).end();
      const real = await fs.promises.realpath(filename);
      if (base && !within(base, real)) return res.writeHead(403).end();
      const stat = await fs.promises.stat(real);
      if (!stat.isFile()) return res.writeHead(404).end();
      let start = 0;
      let end = stat.size - 1;
      const range = req.headers.range && /^bytes=(\d*)-(\d*)$/.exec(req.headers.range);
      if (req.headers.range && !range) return res.writeHead(416).end();
      if (range) {
        start = range[1] === '' ? Math.max(0, stat.size - Number(range[2])) : Number(range[1]);
        end = range[1] && range[2] ? Math.min(Number(range[2]), stat.size - 1) : stat.size - 1;
        if (
          !Number.isSafeInteger(start) ||
          !Number.isSafeInteger(end) ||
          !(start >= 0 && start <= end && end < stat.size)
        )
          return res.writeHead(416, { 'Content-Range': 'bytes */' + stat.size }).end();
      }
      const headers = {
        'Content-Type': MIME[path.extname(real).toLowerCase()] || 'application/octet-stream',
        'Content-Length': end - start + 1,
        'Accept-Ranges': 'bytes',
        'Cache-Control': 'no-store',
        'X-Content-Type-Options': 'nosniff',
        'Referrer-Policy': 'no-referrer',
      };
      if (range) headers['Content-Range'] = 'bytes ' + start + '-' + end + '/' + stat.size;
      res.writeHead(range ? 206 : 200, headers);
      if (req.method === 'HEAD') return res.end();
      const stream = fs.createReadStream(real, { start, end });
      stream.on('error', () => res.destroy());
      res.on('close', () => stream.destroy());
      stream.pipe(res);
    } catch (error) {
      if (!res.headersSent)
        res.writeHead(
          ['ENOENT', 'ENOTDIR'].includes(error.code) ? 404 : error instanceof URIError ? 400 : 500
        );
      res.end();
    }
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  const origin = 'http://127.0.0.1:' + server.address().port;
  return {
    origin,
    prefix,
    url: origin + prefix + 'preview.html',
    close: () =>
      new Promise((resolve) => {
        server.closeAllConnections();
        server.close(resolve);
      }),
  };
}
function json(res, req, value) {
  const body = JSON.stringify(value);
  res.writeHead(200, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}
module.exports = { startServer, within };
