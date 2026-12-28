import type { ReactNode } from 'react';
import { Button, type ButtonProps } from '@/components/ui/primitives';
import './style.css';

export type ActionCardProps = Omit<ButtonProps, 'title' | 'children' | 'icon' | 'label' | 'variant'> & {
  title: string;
  description: string;
  icon: ReactNode;
};

export function ActionCard({ title, description, icon, className = '', ...props }: ActionCardProps) {
  return (
    <Button {...props} variant="bare" className={`action-card ${className}`}>
      <span className="action-card-icon" aria-hidden="true">{icon}</span>
      <span className="action-card-copy">
        <strong>{title}</strong>
        <span>{description}</span>
      </span>
    </Button>
  );
}

export function ActionCardGrid({ children }: { children: ReactNode; }) {
  return <div className="action-card-grid">{children}</div>;
}
