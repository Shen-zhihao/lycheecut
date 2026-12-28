/** 导出专用截图：模板按帧更新后由Chromium提交画面，不等待显示器刷新周期。 */

// 中间帧只为最终编码服务，90 已远高于成片码率；更高只会拖慢浏览器编码。
const DEFAULT_JPEG_QUALITY = 90;
function normalizeJpegQuality(value) {
  if (!Number.isInteger(value) || value < 60 || value > 100) throw new Error('jpegQuality must be an integer 60..100');
  return value;
}

async function bounded(promise, timeoutMs = 10000) {
  let timer;
  try {
    return await Promise.race([promise, new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('浏览器截图超时')), timeoutMs);
    })]);
  } finally { clearTimeout(timer); }
}

async function launchExportBrowser(chromium, options = {}, { platform = process.platform, legacy = false, signal } = {}) {
  signal?.throwIfAborted();
  const browser = await chromium.launch(options);
  let page;
  const forced = process.env.LIKEAI_CAPTURE_MODE === 'cdp' ? 'cdp' : process.env.LIKEAI_CAPTURE_MODE === 'playwright' ? 'playwright' : null;
  let reason = legacy || forced === 'playwright' ? 'requested-legacy' : forced === 'cdp' ? 'capture-override' : 'platform-compatibility';
  // macOS 默认仍走兼容路径；可用 LIKEAI_CAPTURE_MODE=cdp 实测后再切换默认值。
  if (!legacy && (forced === 'cdp' || (forced === null && platform !== 'darwin'))) {
    try {
      signal?.throwIfAborted();
      page = await browser.newPage({ viewport: { width: 32, height: 32 } });
      const session = await page.context().newCDPSession(page);
      const result = await bounded(session.send('Page.captureScreenshot', { format:'png', fromSurface:true, captureBeyondViewport:false }));
      if (!result.data) throw new Error('浏览器没有返回截图');
      signal?.throwIfAborted();
      return { browser, mode:'cdp-screenshot', reason:'initialized' };
    } catch (error) {
      reason = 'direct-capture-unavailable: ' + error.message;
    } finally { await page?.close().catch(() => {}); }
  }
  if (signal?.aborted) { await browser.close(); signal.throwIfAborted(); }
  return { browser, mode:'playwright', reason };
}

async function createFrameCapture(page, { mode, width, height, format, stride = 1, prefetchBytes = 0, jpegQuality = DEFAULT_JPEG_QUALITY }) {
  const session = mode === 'cdp-screenshot' ? await page.context().newCDPSession(page) : null;
  const quality = format === 'jpeg' ? normalizeJpegQuality(jpegQuality) : null;
  return async (n, { stride:step = stride } = {}) => {
    const start = performance.now();
    await page.evaluate(({ n, externalCommit, prefetchBytes, nextFrame }) => window.__lk.renderFrame(n, externalCommit, {prefetchBytes,nextFrame}), { n, externalCommit:!!session, prefetchBytes, nextFrame:n+step });
    const renderFrameMs = performance.now() - start;
    const captureStart = performance.now();
    let buffer;
    if (session) {
      // 截图负责提交当前DOM绘制；图片解码/字体就绪仍由运行时严格等待。
      const result = await bounded(session.send('Page.captureScreenshot', {
        format, ...(quality ? { quality, optimizeForSpeed: true } : {}),
        clip:{x:0,y:0,width,height,scale:1}, fromSurface:true, captureBeyondViewport:false,
      }));
      if (!result.data) throw new Error(`浏览器没有返回第 ${n} 帧，导出已停止`);
      buffer = Buffer.from(result.data, 'base64');
    } else {
      buffer = await page.screenshot({ type: format, ...(quality ? { quality } : {}), clip: { x: 0, y: 0, width, height }, animations: 'allow', caret: 'hide', timeout: 60000 });
    }
    return { buffer, renderFrameMs, screenshotMs: performance.now() - captureStart };
  };
}

module.exports = { launchExportBrowser, createFrameCapture, DEFAULT_JPEG_QUALITY, normalizeJpegQuality };
