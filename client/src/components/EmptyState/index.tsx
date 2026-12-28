import './style.css';

export type EmptyStateProps = {
  message?: string;
};

export function EmptyState({ message = '暂无数据' }: EmptyStateProps) {
  return <p className="ui-empty-state" role="status">{message}</p>;
}
