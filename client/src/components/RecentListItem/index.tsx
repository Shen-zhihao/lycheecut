import type { ReactNode } from 'react';
import { Button } from '@/components/ui/primitives';
import './style.css';

export type RecentListItemProps = {
  title: string;
  description: ReactNode;
  icon: ReactNode;
  onClick: () => void;
  trailing?: ReactNode;
  actions?: ReactNode;
};

export function RecentListItem({ title, description, icon, onClick, trailing, actions }: RecentListItemProps) {
  return (
    <li className="recent-list-item">
      <Button variant="bare" className="recent-list-open" onClick={onClick}>
        <span className="recent-list-icon" aria-hidden="true">{icon}</span>
        <span className="recent-list-copy">
          <strong title={title}>{title}</strong>
          <span>{description}</span>
        </span>
      </Button>
      {(actions || trailing) && <div className="recent-list-tail">
        {actions && <div className="recent-list-actions">{actions}</div>}
        {trailing && <span className="recent-list-trailing">{trailing}</span>}
      </div>}
    </li>
  );
}
