import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { safeMessage } from '@/api';

type Page<T> = { items: T[]; page: number; pages: number };
type Load = 'refresh' | 'more';

export function useScrollPages<T>(options: {
  key: string;
  enabled?: boolean;
  readPage: (page: number) => Promise<Page<T>>;
  identify: (item: T) => string;
  refreshInterval?: number;
  refreshLoadedPages?: boolean;
}) {
  const { key, enabled = true, refreshInterval } = options;
  const source = useRef(options);
  const empty = { key, items: [] as T[], firstPage: '', page: 0, pages: 0, loading: enabled, error: '', failed: 'refresh' as Load };
  const [result, setResult] = useState(empty);
  const latest = useRef(result);
  const pending = useRef<{ background: boolean } | null>(null);
  const live = useRef(false);

  useLayoutEffect(() => { source.current = options; });

  const load = useCallback(async (mode: Load, background = false) => {
    const previous = latest.current;
    if (!live.current || key !== previous.key) return;
    // 后台刷新没有加载占位，滚动到末尾时允许续载优先完成。
    if (mode === 'more' && (pending.current?.background === false || previous.page >= previous.pages)) return;
    if (background && (pending.current || previous.error)) return;

    const operation = { background };
    pending.current = operation;
    const { readPage, identify, refreshLoadedPages } = source.current;
    const current = () => pending.current === operation;
    const update = (next: typeof previous) => {
      latest.current = next;
      setResult(next);
    };
    if (!background) update({ ...previous, loading: true, error: '' });

    try {
      const page = mode === 'more' ? previous.page + 1 : 1;
      let response = await readPage(page);
      if (!current()) return;
      let rows: T[];
      let firstPage = previous.firstPage;
      if (mode === 'more' && response.page === page) {
        rows = [...previous.items, ...response.items];
      } else {
        // A deletion or reorder changes offsets. Refresh the loaded range as one update.
        if (page !== 1) response = await readPage(1);
        if (!current()) return;
        firstPage = refreshInterval ? JSON.stringify(response) : '';
        if (background && firstPage === previous.firstPage && (!refreshLoadedPages || previous.page < 2)) return;
        const remaining = Math.max(0, Math.min(previous.page, response.pages) - 1);
        const rest = await Promise.all(Array.from({ length: remaining }, (_, index) => readPage(index + 2)));
        rows = [response, ...rest].flatMap(result => result.items);
        response = rest.at(-1) ?? response;
      }
      if (!current()) return;
      const items = [...new Map(rows.map(item => [identify(item), item])).values()];
      if (background && firstPage === previous.firstPage && response.page === previous.page &&
        JSON.stringify(items) === JSON.stringify(previous.items)) return;
      update({ ...previous, items, firstPage, page: response.page, pages: response.pages, loading: false, error: '' });
    } catch (error) {
      if (current()) update({ ...previous, loading: false, error: safeMessage(error), failed: mode });
    } finally {
      if (current()) pending.current = null;
    }
  }, [key, refreshInterval]);

  useLayoutEffect(() => {
    live.current = enabled;
    if (latest.current.key !== key) {
      latest.current = { key, items: [], firstPage: '', page: 0, pages: 0, loading: enabled, error: '', failed: 'refresh' };
      setResult(latest.current);
    }
    if (enabled) void load('refresh');
    return () => { live.current = false; pending.current = null; };
  }, [key, enabled, load]);

  useEffect(() => {
    if (!enabled || !refreshInterval) return;
    const timer = setInterval(() => { void load('refresh', true); }, refreshInterval);
    return () => clearInterval(timer);
  }, [enabled, load, refreshInterval]);

  const refresh = useCallback(() => load('refresh'), [load]);
  const loadMore = useCallback(() => {
    if (!latest.current.error) void load('more');
  }, [load]);
  const retry = useCallback(() => { void load(latest.current.failed); }, [load]);
  const updateItem = useCallback((id: string, update: (item: T) => T) => {
    const previous = latest.current;
    if (!live.current || key !== previous.key) return;
    const next = { ...previous, items: previous.items.map(item => source.current.identify(item) === id ? update(item) : item) };
    latest.current = next;
    setResult(next);
  }, [key]);
  const visible = result.key === key ? result : empty;
  return { items: visible.items, page: visible.page, loading: enabled && visible.loading, error: visible.error,
    hasMore: enabled && visible.page < visible.pages, loadMore, retry, refresh, updateItem };
}
