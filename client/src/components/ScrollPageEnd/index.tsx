import { useEffect, useRef } from 'react';
import { Button } from '@/components/ui/primitives';
import { Spinner } from '@/components/Loading';
import { useWorkspaceDocument } from '@/hooks/useWorkspaceDocument';
import './style.css';

export function ScrollPageEnd({ list, root, rootMargin = '0px 0px 48px' }: {
  list: { items?: readonly unknown[]; page: number; loading?: boolean; error?: string; hasMore: boolean; loadMore: () => void; retry?: () => void };
  root?: string;
  // 需要提前预载时传入更大的底部边距。
  rootMargin?: string;
}) {
  const end = useRef<HTMLDivElement>(null);
  const ownerDocument = useWorkspaceDocument();
  const { page, loading, error, hasMore, loadMore, retry } = list;
  useEffect(() => {
    const target = end.current;
    if (!target || loading || error || !hasMore) return;
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting)) loadMore();
    }, { root: root ? target.closest(root) : ownerDocument, rootMargin });
    observer.observe(target);
    return () => observer.disconnect();
  }, [page, loading, error, hasMore, loadMore, root, rootMargin, ownerDocument]);

  if (error) return <div className="scroll-page-status"><span role="alert">{error}</span>{retry && <Button label="重试" size="sm" onClick={retry} />}</div>;
  if (loading && list.items?.length) return <p className="scroll-page-status" role="status"><Spinner size={14} />正在加载…</p>;
  return hasMore ? <div ref={end} className="scroll-page-end" aria-hidden="true" /> : null;
}
