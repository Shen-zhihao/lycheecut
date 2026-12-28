import type { ReactNode } from 'react';
import './style.css';

export type WorkbenchLayoutProps = {
  title: string;
  actions?: ReactNode;
  children: ReactNode;
};

export function WorkbenchLayout({ title, actions, children }: WorkbenchLayoutProps) {
  return (
    <main className="page workbench-layout">
      <header className="workbench-heading">
        <h1>{title}</h1>
        {actions && <div className="workbench-actions">{actions}</div>}
      </header>
      {children}
    </main>
  );
}
