import { useId, type ReactNode, type Ref } from 'react';
import './style.css';

export type RecentListPanelProps = {
  title: string;
  headerAction?: ReactNode;
  children: ReactNode;
  hasItems: boolean;
  emptyMessage: string;
  loading?: boolean;
  loadingContent?: ReactNode;
  error?: string;
  footer?: ReactNode;
  contentKey?: string | number;
  viewportRef?: Ref<HTMLDivElement>;
  beforeItems?: ReactNode;
  afterItems?: ReactNode;
};

export function RecentListPanel({ title, headerAction, children, hasItems, emptyMessage, loading = false, loadingContent, error, footer, contentKey, viewportRef, beforeItems, afterItems }: RecentListPanelProps) {
  const titleId = useId();
  return (
    <section className="recent-list-panel" aria-labelledby={titleId}>
      <header className="recent-list-heading"><h2 id={titleId}>{title}</h2>{headerAction}</header>
      <div className="recent-list-viewport" ref={viewportRef} key={contentKey} tabIndex={0} role="region" aria-label={`${title}列表`} aria-busy={loading}>
        {beforeItems}
        {error && <p className="notice err" role="alert">{error}</p>}
        {loading && !hasItems && (loadingContent ?? <p className="recent-list-empty" role="status">正在读取…</p>)}
        {hasItems && <ul className="recent-list-items">{children}</ul>}
        {!loading && !error && !hasItems && <p className="recent-list-empty">{emptyMessage}</p>}
        {afterItems}
      </div>
      {footer && <footer className="recent-list-footer">{footer}</footer>}
    </section>
  );
}
