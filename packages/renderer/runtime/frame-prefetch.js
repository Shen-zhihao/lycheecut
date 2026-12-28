/** 导出页面专用的有界图片预取；不参与普通预览，不缓存用户工程或上传数据。 */
export function createFramePrefetch({ maxBytes, load }) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1 || typeof load !== 'function') throw new Error('素材预取预算无效');
  const entries = new Map();
  let reserved = 0, disposed = false;
  const stats = { hits:0, misses:0, skipped:0, errors:0, cancelled:0, peakReservedBytes:0 };
  function remove(key, entry) {
    if (entries.get(key) !== entry) return;
    entries.delete(key); reserved -= entry.bytes;
    entry.dispose?.();
  }
  return {
    retain(keys) {
      const keep = new Set(keys);
      for (const [key, entry] of entries) if (!keep.has(key)) remove(key, entry);
    },
    get(key, bytes) {
      if (disposed) return null;
      const existing = entries.get(key);
      if (existing) { stats.hits++; return existing.promise; }
      if (!Number.isSafeInteger(bytes) || bytes <= 0 || reserved + bytes > maxBytes) { stats.skipped++; return null; }
      stats.misses++;
      const entry = { bytes };
      entries.set(key, entry); reserved += bytes;
      stats.peakReservedBytes = Math.max(stats.peakReservedBytes, reserved);
      try {
        const pending = load(key);
        entry.dispose = pending.dispose;
        entry.promise = Promise.resolve(pending.promise).catch(error => {
          if(entries.get(key)===entry)stats.errors++;else stats.cancelled++;
          remove(key, entry); throw error;
        });
      } catch (error) { remove(key, entry); entry.promise = Promise.reject(error); }
      // 未被本次画面使用的预取失败，不能变成未处理的Promise或直接终止任务。
      entry.promise.catch(() => {});
      return entry.promise;
    },
    stats() { return { ...stats, reservedBytes:reserved, entries:entries.size, maxBytes }; },
    dispose() { disposed = true; for (const [key, entry] of entries) remove(key, entry); },
  };
}

// 离屏图片已decode成功，目标元素只需确认同一资源加载完成；避免再等一次decode的刷新周期。
export function applyDecodedImage(target, image) {
  return new Promise((resolve,reject) => {
    const finish = error => { target.removeEventListener('load',onLoad);target.removeEventListener('error',onError);error?reject(error):resolve(); };
    const onLoad = () => finish(target.naturalWidth>0?null:new Error('素材图片尺寸无效'));
    const onError = () => finish(new Error('素材图片加载失败'));
    target.addEventListener('load',onLoad,{once:true});target.addEventListener('error',onError,{once:true});
    target.src=image.src;
    if(target.complete && target.currentSrc===image.src)onLoad();
  });
}
